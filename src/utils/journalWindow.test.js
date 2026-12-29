import test from 'node:test';
import assert from 'node:assert/strict';
import { createJournalClient } from './journalClient.js';
import { validateCareRecord } from './careCloud.js';
import { applyJournalPatch, splitJournal, unpackJournalPatch } from './journalStore.js';
import { createDraftQueue, resolveDraft } from './draftQueue.js';
import { immutableJournal, planJournal, recentWeek } from './journalWindow.js';
import { createFoodGuide } from './foodGuide.js';

const today = '2026-12-28', earlier = '2025-02-10', older = '2024-10-24';
const food = (id, date) => ({ id, date, source: 'custom', meal: 'Lunch', servings: 1,
  customFood: { name: 'Food ' + id, method: 'packaged', sodium: 23, protein: 21, calories: 325 } });
const source = () => [food('a', today), food('b', earlier), food('c', today), food('d', older), food('e', today)];

function fixture(entries = source()) {
  const state = { owner: 'owner', revision: 1, calls: [], data: {
    profile: { name: 'Sample' }, entries, dayRecords: {}, customRecipes: [], customRecipeDetails: {},
  } };
  const request = async (path, { body: { action, payload } }) => {
    assert.equal(path, '/rest/v1/rpc/journal_action');
    state.calls.push({ action, payload });
    const { profile, days, order, library } = splitJournal(state.data);
    const header = { updated_at: String(state.revision), owner_id: 'owner', storageVersion: 2 };
    if (action === 'own' || action === 'read') {
      const sizes = Object.fromEntries(Object.entries(days).map(([date, day]) => [date, JSON.stringify(day).length]));
      return structuredClone({ ...header, order, profile, sizes, library });
    }
    if (header.updated_at !== payload.version) return { conflict: true };
    if (action === 'days') {
      if (state.onPage) await state.onPage();
      return structuredClone({ ...header, days: Object.fromEntries(payload.dates.map(d => [d, days[d]])) });
    }
    assert.equal(action, 'save');
    state.data = applyJournalPatch(state.data, unpackJournalPatch(payload.patch));
    return { ...header, updated_at: String(++state.revision) };
  };
  state.client = createJournalClient({ request, account: () => ({ id: state.owner }), validate: validateCareRecord });
  return state;
}

test('one, three and ten years of meals each need only a header and current month on entry', async () => {
  for (const count of [365, 1095, 3650]) {
    const entries = Array.from({ length: count }, (_, i) => {
      const date = new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10);
      return [0, 1, 2].map(n => food(i + '-' + n, date));
    }).flat();
    const { client, calls } = fixture(entries);
    const row = await client.own({ recent: today });
    assert.deepEqual(calls.map(c => c.action), ['own', 'days']);
    assert.equal(calls.at(-1).payload.dates.length, 28);
    assert.deepEqual(row.record.entries, entries.slice(0, 28 * 3));
    assert.equal(Object.keys(row.scope.remaining).length, count - 28);
  }
});

test('month and week wrap, last meal, latest drink, leap days and malformed headers', () => {
  assert.deepEqual(recentWeek('2024-03-01'), { start: '2024-02-24', end: '2024-03-01' });
  const sizes = { [earlier]: 200, [older]: 124, '2025-07-12': 80, '2025-12-26': 91, '2026-01-01': 90 };
  const { selected, remaining } = planJournal(sizes, [[older, 1], [earlier, 1]], { recent: '2026-01-01' });
  assert.deepEqual(remaining, { [older]: 124, '2025-07-12': 80 });
  assert.equal(selected[earlier], 200);
  assert.equal(selected['2025-12-26'], 91);
  assert.equal(planJournal({ [earlier]: 123, [older]: 17 }, [[older, 1]], { recent: today }).selected[earlier], 123);
  assert.throws(() => planJournal({ '2025-02-29': 80 }, []));
  assert.throws(() => planJournal({}, [[today, 1]]));
  assert.throws(() => planJournal(sizes, [[earlier, -1]]));
  assert.throws(() => planJournal(sizes, [], { start: today, end: older }));
});

test('both loaded and saved subtrees refuse in-place mutations, an immutable change writes one day', async () => {
  const { client, calls } = fixture();
  const row = await client.own({ recent: today });
  assert.throws(() => { row.record.entries[0].servings = 2; }, TypeError);
  const entries = row.record.entries.map((entry, i) => i ? entry : { ...entry, servings: 2 });
  const after = { ...row.record, entries };
  const saved = await client.save(after, row.updated_at, row.scope);
  assert.deepEqual(Object.keys(calls.at(-1).payload.patch.days), [today]);
  assert.throws(() => { after.entries[0].servings = 3; }, TypeError);
  assert.throws(() => { saved.record.entries[0].customFood.name = 'Lost'; }, TypeError);
  assert.throws(() => { saved.scope.order[0][1]++; }, TypeError);
  const parent = immutableJournal(Object.freeze({ child: { n: 1 } }));
  assert.throws(() => { parent.child.n++; }, TypeError);
  assert.equal((await client.own()).record.entries[0].servings, 2);
});

test('partial edits preserve hidden interleaved rows and draft recovery uses the full order', async () => {
  const state = fixture();
  const { client } = state;
  const row = await client.own({ recent: today });
  const updated = { ...row.record, entries: [row.record.entries[0],
    { ...row.record.entries[2], date: '2026-12-27' }, food('f', today)] };
  const draft = createDraftQueue('owner', null).stage(row.record, updated, row.updated_at, undefined, row.scope);
  const restored = resolveDraft(draft, state.data, row.updated_at);
  assert.deepEqual(restored.entries.map(e => e.id), ['a', 'b', 'd', 'e', 'f']);
  const saved = await client.save(updated, row.updated_at, row.scope);
  assert.deepEqual(state.data, restored);
  assert.equal(resolveDraft(draft, state.data, saved.updated_at), state.data);
  const more = await client.expand(new Set(['2025-02']), saved.updated_at, saved.scope);
  assert.deepEqual(more.record.entries.map(e => e.id), ['a', 'b', 'e', 'f']);
  assert.deepEqual(state.calls.at(-1).payload.dates, [earlier]);
  const all = await client.expand(new Set(['2024-10']), more.updated_at, more.scope);
  assert.equal(all.scope, undefined);
  assert.deepEqual(all.record, restored);
});

test('a missing scope, stale editor or unloaded destination cannot replace hidden meals or drinks', async () => {
  const { client, calls } = fixture();
  const row = await client.own({ recent: today });
  await assert.rejects(client.save(row.record, row.updated_at), { code: 'record_conflict' });
  await assert.rejects(client.save({ ...row.record, entries: [...row.record.entries, food('f', earlier)] },
    row.updated_at, row.scope), /destination date/);
  await assert.rejects(client.save({ ...row.record, dayRecords: { [older]: null } },
    row.updated_at, row.scope), /destination date/);
  await client.expand(new Set(['2025-02']), row.updated_at, row.scope);
  await assert.rejects(client.save(row.record, row.updated_at, row.scope), { code: 'record_conflict' });
  assert.ok(!calls.some(c => c.action === 'save'));
});

test('version conflicts, sign-out and account changes invalidate a partial expansion', async () => {
  for (const action of ['revision', 'switch', 'logout']) {
    const state = fixture();
    const { client } = state;
    const row = await client.own({ recent: today });
    if (action === 'revision') state.revision++;
    else state.onPage = () => { if (action === 'switch') state.owner = 'other'; else client.clear(); };
    await assert.rejects(client.expand(new Set(['2025-02']), row.updated_at, row.scope),
      action === 'revision' ? { code: 'record_conflict' } : /Account changed/);
  }
});

test('usual foods use full history only on request without replacing a partial editor', async () => {
  const { client, calls } = fixture();
  const row = await client.own({ recent: today });
  const guide = createFoodGuide({ getContext: () => ({ entries: row.record.entries,
    usualEntries: async () => (await client.read('owner')).record.entries }) });
  assert.ok(!calls.some(c => c.action === 'read'));
  const result = await guide.run('usual_foods', {});
  assert.equal(result.foods.length, 4);
  assert.ok(calls.some(c => c.action === 'read'));
  await client.save(row.record, row.updated_at, row.scope);
  assert.deepEqual(calls.at(-1).payload.patch, { days: {} });
});

test('a newer preview retains the expanded month and cannot replace an intervening save or another account', async () => {
  const state = fixture(), { client } = state;
  const current = await client.own({ recent: today });
  const preview = await client.own({ recent: today, months: [earlier.slice(0, 7)] }, true);
  assert.equal(preview.record.entries.length, 4);
  assert.deepEqual(Object.keys(preview.scope.remaining), [older]);
  await client.save(current.record, current.updated_at, current.scope);
  assert.throws(() => preview.accept(), /Another device/);
  const other = await client.own({ recent: today }, true);
  state.owner = 'other';
  assert.throws(() => other.accept(), /Account changed/);
  state.owner = 'owner';
  client.clear();
  assert.throws(() => other.accept(), /Another device/);
});
