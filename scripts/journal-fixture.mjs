// Run with a loopback Vite server. No real credentials, accounts, microphones
// or external requests. The same script runs against a local production build.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { localDateKey } from '../src/utils/nutrition.js';
import { applyJournalPatch, splitJournal, packJournalPatch, unpackJournalPatch } from '../src/utils/journalStore.js';
import { daySignature } from '../src/utils/recording.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const url = 'http://127.0.0.1:' + (process.env.TEST_PORT || '4317');
const fake = 'https://journal-test.supabase.co';
const storageKey = 'nepholio-auth:journal-test.supabase.co';
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const session = token => JSON.stringify({ token, expiresAt: Date.now() + 3500000 });
const today = localDateKey(), yesterday = localDateKey(new Date(Date.now() - 86400000));
const profile = { name: 'Sample', accountRole: 'patient', allergiesStatus: 'none', intolerancesStatus: 'none',
  onboarding: { completedAt: new Date().toISOString() }, sodiumTargetMg: 2000, proteinMinG: 10, proteinMaxG: 60,
  trackedNutrients: ['sodium', 'protein', 'potassium'], nutrientTargets: { potassium: { max: 500 } } };
const entry = { id: 's', date: today, meal: 'Lunch', sortOrder: 0, time: '12:00', source: 'custom', servings: 1,
  customFood: { name: 'Sample soup', method: 'packaged', sodium: 200, protein: 24, potassium: 650 } };
const base = { profile, entries: [entry, { ...entry, id: 'p', date: yesterday }], dayRecords: {
  [today]: { profile, signature: daySignature([entry], today), completedAt: new Date().toISOString() },
} };
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
const errors = [];
async function setup({ daily = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 880 }, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  const state = { context, offline: new Set(), revision: '2026-10-01T12:00:00Z', data: structuredClone(base),
    pages: [], changes: [], reads: 0, settings: 0, verified: [], searches: [], unexpected: [] };
  await context.addInitScript(({ storageKey, value }) => {
    if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, value);
    window.micRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => { window.micRequests++; throw Error('Permission denied by test'); };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.rejectDrafts && key.startsWith('renalsync-pending:')) throw new DOMException('Full', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  }, { storageKey, value: session('fixture-1') });
  await context.route('**/*', async route => {
    const request = route.request(), u = new URL(request.url()), path = u.pathname;
    const page = request.frame().page();
    const ok = json => route.fulfill({ json });
    if (u.origin === url) {
      if (path === '/api/care-config') return ok({ configured: true, url: fake, journalV2: daily, publishableKey: 'sb_publishable_synthetic' });
      if (path === '/api/fdc-search') {
        const q = u.searchParams.get('q'); state.searches.push(q);
        if (q === 'banana') await new Promise(resolve => { state.completeBanana = resolve; });
        return ok({ foods: [{ fdcId: q === 'banana' ? 1 : 2, description: q + ' result' }] }).catch(() => {});
      }
      if (path === '/api/voice-status' && state.voiceStatus) {
        return route.fulfill({status:state.voiceStatus, json: {available:state.voiceStatus === 200}});
      }
      if (path.startsWith('/api/')) return ok({ available: false });
      return route.continue();
    }
    if (u.origin !== fake) { state.unexpected.push(u.hostname); return route.abort(); }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE' } });
    const auth = request.headers().authorization;
    const id = auth === 'Bearer fixture-other' ? other : owner;
    if (path.endsWith('/settings')) { state.settings++; return ok({ external: {} }); }
    if (path.endsWith('/user')) {
      state.verified.push(auth);
      if (state.pauseVerification) await new Promise(resolve => { state.resumeVerification = resolve; });
      if (auth === 'Bearer fixture-unverified') return route.fulfill({status: 503, json: {}});
      return ok({ id, email: 'fixture@example.invalid' });
    }
    if (daily && path.endsWith('/journal_action')) {
      assert.equal(id, owner);
      const { action, payload } = request.postDataJSON();
      const header = { owner_id: id, updated_at: state.revision, storageVersion: 2 };
      const { profile, order, library, days } = packJournalPatch(splitJournal(state.data));
      if (action === 'own' || action === 'read') {
        const sizes = Object.fromEntries(Object.entries(days).map(([date, doc]) => [date, JSON.stringify(doc).length]));
        return ok({ ...header, profile, order, library, sizes });
      }
      if (payload.version !== state.revision) return ok({ conflict: true });
      if (action === 'days') {
        state.pages.push(payload.dates);
        if (state.pausePage) await state.pausePage();
        if (state.rejectPage) return route.fulfill({ status: 503, json: {} });
        return ok({ ...header, days: Object.fromEntries(payload.dates.map(date => [date, days[date]])) });
      }
      assert.equal(action, 'save');
      if (state.offline.has(page)) return route.fulfill({ status: 503, json: {} });
      state.changes.push(Object.keys(payload.patch.days));
      state.data = applyJournalPatch(state.data, unpackJournalPatch(payload.patch));
      state.revision = new Date(Date.parse(state.revision) + 1000).toISOString();
      return ok({ ...header, updated_at: state.revision });
    }
    if (path.endsWith('/care_records')) {
      if (request.method() === 'GET') {
        state.reads++;
        const record = id === owner ? state.data : { profile: { ...profile, name: 'Other' }, entries: [], dayRecords: {} };
        return ok([{ owner_id: id, record, updated_at: state.revision }]);
      }
      if (state.offline.has(page)) return route.fulfill({ status: 503, json: {} });
      assert.equal(id, owner);
      if (u.searchParams.get('updated_at') !== 'eq.' + state.revision) return ok([]);
      const body = request.postDataJSON();
      state.data = body.record;
      state.revision = body.updated_at;
      return ok([{ ...body, owner_id: owner }]);
    }
    if (path.endsWith('/food_review_action')) return ok(request.postDataJSON().action === 'status' ? { reviewer: false } : []);
    if (path.endsWith('/care_invitation_action') || path.endsWith('/care_grants')) return ok([]);
    state.unexpected.push(path);
    return route.abort();
  });
  state.open = async () => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && /same key|React error/i.test(m.text())) errors.push(m.text()); });
    page.setDefaultTimeout(6000);
    await page.goto(url + '/#patient/today');
    await page.locator('.record-entry').waitFor();
    return page;
  };
  state.close = async () => { await context.close(); assert.deepEqual(state.unexpected, []); assert.deepEqual(errors, []); };
  return state;
}

export { browser, button, setup, session, storageKey, today, yesterday };
