// Rendered navigation and draft safety against the local production bundle.
import assert from 'node:assert/strict';
import { browser, button, setup, storageKey, today, yesterday } from './journal-fixture.mjs';

const url = 'http://127.0.0.1:' + (process.env.TEST_PORT || '4317');
const nav = (page, name) => button(page.getByRole('navigation', { name: 'Primary navigation' }), name).click();
const amount = page => page.getByRole('spinbutton', { name: 'Amount' });
async function cancelReturn(page, direction, hash) {
  const dialog = page.waitForEvent('dialog');
  const going = page[direction]();
  const prompt = await dialog;
  assert.equal(prompt.type(), 'confirm');
  await prompt.dismiss();
  await going;
  await page.waitForURL(url + '/#patient/' + hash);
}
async function openBeforeMidnight(state) {
  const beforeMidnight = new Date(today + 'T23:59:40');
  await state.context.clock.install({ time: beforeMidnight });
  await state.context.addInitScript(({ origin, key, expiresAt }) => {
    if (location.origin !== origin) return;
    localStorage.setItem(key, JSON.stringify({ token: 'fixture-1', expiresAt }));
  }, { origin: url, key: storageKey, expiresAt: beforeMidnight.getTime() + 3600000 });
  return state.open();
}
async function checkConnection(mode) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  let ready = false, calls = 0;
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin === url && u.pathname === '/api/care-config') {
      calls++;
      return ready ? route.fulfill({ json: { configured: true, url: 'https://fixture.invalid',
        publishableKey: 'sb_publishable_fixture' } }) : route.fulfill({ status: 503, json: {} });
    }
    if (u.origin === url && !u.pathname.startsWith('/api/')) return route.continue();
    if (u.origin === 'https://fixture.invalid' && u.pathname.endsWith('/settings')) return route.fulfill({ json: { external: {} } });
    return route.abort();
  });
  const paths = { navigate: '/', rd: '/#rd-signin', invite: '/#care-invite/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' };
  await page.goto(url + (paths[mode] || '/#signin'));
  await page.locator('.care-status').filter({ hasText: 'unavailable' }).waitFor({ state: 'attached' });
  assert.equal(calls, 1);
  ready = true;
  if (mode === 'navigate') await page.locator('.public-account').getByText('Sign in').click();
  else if (mode === 'online') await page.evaluate(() => {
    dispatchEvent(new Event('online'));
    dispatchEvent(new Event('online'));
    dispatchEvent(new Event('focus'));
  });
  else await button(page, 'Retry connection').click();
  await page.locator('input[type=email]').waitFor();
  if (mode === 'invite') await page.getByRole('heading', { name: 'Review your care invitation' }).waitFor();
  if (mode === 'rd') await page.getByRole('heading', { name: /dietitian/i }).first().waitFor();
  await page.evaluate(() => { dispatchEvent(new Event('online')); dispatchEvent(new Event('focus')); });
  assert.equal(calls, 2);
  await context.close();
}
try {
  for (const mode of ['navigate', 'manual', 'online', 'rd', 'invite']) await checkConnection(mode);
  console.log('PASS connection failure and recovery on entry, retry and reconnect');
  {
    const state = await setup({ daily: true });
    const page = await state.open();
    await nav(page, 'History');
    await page.locator('#history-title').waitFor();
    await button(page, '150 mL').click();
    await amount(page).fill('175');
    await cancelReturn(page, 'goBack', 'history');
    assert.equal(await amount(page).inputValue(), '175');
    await button(page.locator('.fluid-tracker'), 'Cancel').click();
    await page.goBack();
    await button(page, 'Enter a food label').click();
    const name = page.getByRole('dialog').getByLabel('Food name');
    await name.fill('Synthetic unsaved label');
    await cancelReturn(page, 'goForward', 'today');
    assert.equal(await name.inputValue(), 'Synthetic unsaved label');
    page.once('dialog', prompt => prompt.dismiss());
    await page.keyboard.press('Escape');
    assert.equal(await name.inputValue(), 'Synthetic unsaved label');
    page.once('dialog', prompt => prompt.accept());
    await page.goForward();
    await page.locator('#history-title').waitFor();
    assert.equal(await name.count(), 0);
    await nav(page, 'Profile');
    const displayName = page.getByRole('dialog').getByLabel(/Display name/);
    await displayName.fill('Unsaved synthetic name');
    await cancelReturn(page, 'goBack', 'history');
    assert.equal(await displayName.inputValue(), 'Unsaved synthetic name');
    await page.keyboard.press('Escape');
    await button(page, 'Keep editing').click();
    assert.equal(await displayName.inputValue(), 'Unsaved synthetic name');
    await page.keyboard.press('Escape');
    await button(page, 'Discard changes').click();
    await displayName.waitFor({ state: 'hidden' });
    assert.equal(state.changes.length, 0);
    await state.close();
    console.log('PASS browser back, forward, escape, cancellation and deliberate discard');
  }

  {
    const state = await setup({ daily: true });
    const page = await openBeforeMidnight(state);
    await button(page, '150 mL').click();
    await amount(page).fill('175');
    await state.context.clock.fastForward(27000);
    await page.getByText('Save this drink for ' + today, { exact: false }).waitFor();
    assert.equal(await amount(page).inputValue(), '175');
    assert.equal(state.changes.length, 0);
    await button(page, 'Save fluid').click();
    await amount(page).waitFor({ state: 'hidden' });
    assert.deepEqual(state.changes, [[today]]);
    assert.equal(state.data.dayRecords[today].fluids[0].amountMl, 175);
    await state.close();
    console.log('PASS open drink crosses midnight and saves only to the original date');
  }
  {
    const state = await setup({ daily: true });
    const page = await openBeforeMidnight(state);
    await button(page, 'Speak').click();
    const words = page.locator('.voice-text-entry textarea');
    await words.fill('Sample typed meal');
    page.once('dialog', prompt => prompt.dismiss());
    await button(page, 'Close voice logging').click();
    assert.equal(await words.inputValue(), 'Sample typed meal');
    await state.context.clock.fastForward(27000);
    await page.getByText('This conversation still records food for ' + today, { exact: false }).waitFor();
    assert.equal(await words.inputValue(), 'Sample typed meal');
    await button(page, /Confirm & save description/).click();
    await page.getByText('Description saved after your confirmation.').waitFor();
    assert.equal(state.data.entries.at(-1).date, today);
    assert.equal(state.data.entries.at(-1).customFood.name, 'Sample typed meal');
    await state.close();
    console.log('PASS typed food survives a close cancellation and midnight change');
  }

  {
    const state = await setup({ daily: true });
    const page = await state.open();
    await nav(page, 'History');
    await page.locator('#history-title').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await nav(page, 'Recipes');
    const first = page.locator('.recipe-card-open').first();
    await first.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const search = page.getByLabel('Search recipe names and ingredients');
    for (const [width, height] of [[320, 640], [375, 667], [390, 844]]) {
      await page.setViewportSize({ width, height });
      assert.ok((await search.boundingBox()).y < height);
      assert.ok((await first.boundingBox()).y < height - 70);
      assert.ok((await first.locator('h2').boundingBox()).y < height);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.locator('.library-options > summary').click();
      await page.getByLabel('Sort by').selectOption('sodium');
      await page.locator('.advanced-filters > summary').click();
      await page.getByLabel('Sodium ceiling (mg)').fill('1000');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await button(page, 'Clear filters').click();
      await page.locator('.advanced-filters > summary').click();
      await page.locator('.library-options > summary').click();
    }
    await search.fill('No-matches-for-this-synthetic-query');
    await page.locator('.library-page .workspace-empty').waitFor();
    await button(page.locator('.library-filter-summary'), 'Clear filters').click();
    assert.equal(await search.inputValue(), '');
    await search.fill('soup');
    const choice = page.locator('.recipe-card-open').last();
    const label = await choice.getAttribute('aria-label');
    await choice.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const y = await page.evaluate(() => scrollY);
    assert.ok(y > 0);
    await choice.click();
    await page.locator('#recipe-detail-title').waitFor();
    assert.equal(new URL(page.url()).hash, '#patient/recipes');
    assert.deepEqual(await page.evaluate(() => Object.keys(history.state)), ['recipeView']);
    await page.goBack();
    await choice.waitFor();
    assert.equal(await search.inputValue(), 'soup');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), label);
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) <= 3);
    await page.goForward();
    await page.locator('#recipe-detail-title').waitFor();
    await page.locator('.recipe-back-button').click();
    await choice.waitFor();
    assert.equal(await search.inputValue(), 'soup');
    await button(page, 'Table view').click();
    await page.locator('.table-recipe-button').first().click();
    await page.locator('#recipe-detail-title').waitFor();
    await page.goBack();
    await page.locator('.table-recipe-button').first().waitFor();
    assert.equal(await search.inputValue(), 'soup');
    await page.goBack();
    await page.locator('#history-title').waitFor();
    await state.close();
    console.log('PASS mobile discovery, filtering, card and table history, focus and scroll restoration');
  }
  {
    const state = await setup({ daily: true });
    const page = await state.open();
    const counts = { reply: 1, mine: 1, pending: 52, waiting: 0, reviewed: 0 };
    let available = true;
    const row = (i, status = 'pending') => ({ id: 'row-' + i, status, version: 1,
      food: { name: 'Sample ' + i, servingDescription: '1 cup', brand: '', barcode: '', nutrients: { protein: 2 } } });
    const cursor = { updated_at: '2026-12-29T00:00:00.123456Z', id: 'row-49' };
    await page.route('**/rpc/food_review_page', route => {
      if (!available) return route.fulfill({ status: 404, json: { code: 'PGRST202' } });
      const { payload } = route.request().postDataJSON();
      if (payload.after) assert.deepEqual(payload.after, cursor);
      const mine = payload.queue === 'auto' || payload.queue === 'reply';
      const rows = mine ? [row(100, 'needs-info')] : payload.after ? [row(50), row(51)] :
        Array.from({ length: 50 }, (_, i) => row(i));
      return route.fulfill({ json: { reviewer: true, queue: mine ? 'reply' : 'pending',
        counts, rows, next: !mine && !payload.after ? cursor : null } });
    });
    await button(page, 'Food submissions').click();
    await button(page, 'Needs my reply (1)').waitFor();
    await button(page, 'Open submission').click();
    await page.getByText('Update my submission', { exact: true }).waitFor();
    assert.equal(await button(page, 'Approve for library').count(), 0);
    await button(page, 'Cancel selection').click();
    await button(page, 'To review (52)').click();
    await button(page, 'Next page').click();
    await page.getByText('Sample 51', { exact: true }).waitFor();
    assert.equal(await button(page, 'Open submission').count(), 2);
    await button(page, 'Previous page').click();
    await page.getByText('Sample 49', { exact: true }).waitFor();
    await button(page, 'Open submission').last().click();
    await button(page, 'Approve for library').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review food submission');
    await button(page, 'Cancel selection').click();
    available = false;
    await button(page, 'Refresh').click();
    await page.getByText(/Limited list available/).waitFor();
    assert.equal(await button(page, 'Approve for library').count(), 0);
    available = true;
    await button(page, 'Refresh').click();
    await button(page, 'Needs my reply (1)').waitFor();
    await state.close();
    console.log('PASS dual-role food review, cursor navigation and rolling deployment fallback');
  }
  {
    const state = await setup({ daily: true });
    for (const [index, date] of [today, yesterday].entries()) {
      state.data.entries.push({ id: 'synthetic-dish-' + index, date, source: 'recipe',
        recipeId: 'mango-salsa-wontons', meal: 'Lunch', servings: 1, sortOrder: 1 });
    }
    const page = await state.open();
    for (const origin of ['Today', 'History']) {
      if (origin === 'History') {
        await nav(page, 'History');
        const selected = page.locator('.history-calendar-day.selected');
        await selected.press('ArrowLeft');
        await page.locator('.history-view-recipe').waitFor();
      }
      const button = page.locator(origin === 'Today' ? '.meal-row-open' : '.history-view-recipe').first();
      const sourceTitle = await page.title();
      const sourceURL = page.url();
      await button.click();
      const title = page.locator('#recipe-detail-title');
      await title.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'recipe-detail-title');
      assert.equal(await page.title(), 'Recipe details · Nepholio');
      assert.equal(page.url(), sourceURL);
      assert.ok(!JSON.stringify(await page.evaluate(() => history.state)).includes('synthetic-dish'));
      await page.goBack();
      await button.waitFor();
      assert.equal(await page.title(), sourceTitle);
      assert.ok(await button.evaluate(node => document.activeElement === node));
      if (origin === 'History') {
        const label = new Date(yesterday + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        assert.ok((await page.locator('.history-calendar-day.selected').getAttribute('aria-label')).includes(label));
      }
      await page.goForward();
      await title.waitFor();
      await page.locator('.recipe-back-button').click();
      await button.waitFor();
      assert.ok(await button.evaluate(node => document.activeElement === node));
    }
    await state.close();
    console.log('PASS Today and History recipe returns preserve the source date, title and keyboard focus');
  }
} finally { await browser.close(); }
