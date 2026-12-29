// Fault injection against the local production bundle and synthetic accounts.
import assert from 'node:assert/strict';
import { browser, button, setup, today } from './journal-fixture.mjs';
import { daySignature } from '../src/utils/recording.js';

const origin = 'http://127.0.0.1:' + (process.env.TEST_PORT || '4317');
const chunk = name => new RegExp('/assets/' + name + '-[^/]*\\.js$');
const block = route => route.abort('failed');
const dashboard = page => page.getByRole('navigation', { name: 'Primary navigation' });
const alert = page => page.locator('.section-error');
const selected = page => page.locator('.history-calendar-day[aria-pressed=true]');
const errors = [];
async function direct(state) {
  const page = await state.context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.name));
  return page;
}

try {
  for (const [label, module, target] of [
    ['History', 'HistoryView', '#history-title'],
    ['Recipes', 'RecipeLibrary', '.library-page'],
    ['Profile', 'ProfileDrawer', '#profile-title'],
    ['Food submissions', 'FoodReviewWorkspace', '.food-review-workspace'],
  ]) {
    const state = await setup();
    const downloads = [];
    state.context.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/brand/')) downloads.push(path);
    });
    const page = await state.open();
    await page.locator('.topbar .brand img').first().evaluate(img => img.decode());
    assert.ok(downloads.includes('/brand/nepholio-mark.png'));
    assert.ok(!downloads.includes('/brand/nepholio-previous-concept.png'));
    const file = chunk(module);
    const before = structuredClone(state.data);
    const firstDocument = await page.evaluateHandle(() => document);
    await page.route(file, block);
    await button(page, '150 mL').click();
    const amount = page.getByRole('spinbutton', { name: 'Amount' });
    await amount.fill('175');
    await button(page, label).click();
    await alert(page).waitFor();
    await dashboard(page).waitFor();
    assert.equal(await amount.inputValue(), '175');
    await button(alert(page), 'Go back').click();
    assert.equal(await amount.inputValue(), '175');
    await button(page, label).click();
    await alert(page).waitFor();
    await page.unroute(file);
    if (label !== 'Profile') {
      page.once('dialog', dialog => dialog.dismiss());
      await button(alert(page), 'Try again').click();
      await alert(page).waitFor({ state: 'hidden' });
      assert.equal(await amount.inputValue(), '175');
      await button(page.locator('.fluid-tracker'), 'Cancel').click();
      await button(page, label).click();
    } else {
      await button(alert(page), 'Try again').click();
    }
    await page.locator(target).waitFor();
    assert.ok(await firstDocument.evaluate(doc => doc === document));
    assert.deepEqual(state.data, before);
    await state.close();
    console.log('PASS module failure, preserve draft, cancel and retry', label);
  }

  // A pending, unsynced meal must survive loss of another section and replay once.
  {
    const state = await setup();
    const page = await state.open();
    const file = chunk('HistoryView');
    await page.route(file, block);
    state.offline.add(page);
    await button(page, 'Edit Sample soup').click();
    const editor = page.locator('.edit-food-dialog');
    await editor.getByRole('spinbutton', { name: 'Amount' }).fill('1.5');
    await button(editor, 'Save changes').click();
    await button(page, 'Retry unsynced save').waitFor();
    page.once('dialog', dialog => {
      assert.match(dialog.message(), /Discard your changes to this food/);
      return dialog.accept();
    });
    await editor.getByRole('button', { name: /Cancel|Close/ }).first().click();
    await button(page, 'Retry unsynced save').waitFor();
    await button(page, 'History').click();
    await alert(page).waitFor();
    assert.equal(state.data.entries[0].servings, 1);
    await page.unroute(file);
    await button(alert(page), 'Try again').click();
    await page.locator('#history-title').waitFor();
    state.offline.clear();
    await button(page, 'Retry unsynced save').click();
    await page.locator('.pending-save').waitFor({ state: 'hidden' });
    await page.reload();
    await page.locator('#history-title').waitFor();
    assert.equal(state.data.entries[0].servings, 1.5);
    assert.equal(state.data.entries.length, 2);
    assert.equal(await page.locator('.pending-save').count(), 0);
    await state.close();
    console.log('PASS meal edit survives offline navigation failure and replays once');
  }

  for (const [name, route] of [['HistoryView', 'history'], ['TodayView', 'today']]) {
    const state = await setup();
    const page = await direct(state);
    const file = chunk(name);
    await page.route(file, block);
    await page.goto(origin + '/#patient/' + route);
    await alert(page).waitFor();
    await dashboard(page).waitFor();
    await page.unroute(file);
    await button(alert(page), 'Try again').click();
    await page.locator(route === 'history' ? '#history-title' : '.record-entry').waitFor();
    await state.close();
    console.log('PASS direct route boundary retries', name);
  }

  for (const [module, screen] of [['recipeLibrary', 'history'], ['recipeDetails', 'history'], ['recipeDetails', 'today'], ['seed', 'history']]) {
    const state = await setup();
    const page = await direct(state);
    state.data.entries[0].customFood.potassium = 200;
    state.data.entries.push({ id: 'dish', date: today, source: 'recipe', recipeId: 'mango-salsa-wontons',
      meal: 'Lunch', servings: 1, sortOrder: 1 });
    state.data.dayRecords[today].signature = daySignature(state.data.entries, today);
    state.data.dayRecords[today].fluids = [{ id: 'water', amountMl: 250, name: 'Water', time: '12:30' }];
    const file = chunk(module);
    await page.route(file, block);
    await page.goto(origin + '/#patient/' + screen);
    const retry = button(page, 'Retry loading the cookbook');
    await retry.waitFor();
    const main = page.locator('main');
    await main.getByText('Recipe unavailable', { exact: true }).first().waitFor();
    await main.getByText('Sample soup', { exact: true }).first().waitFor();
    assert.match(await page.locator('.fluid-tracker').innerText(), /250 mL/);
    if (screen === 'history') {
      assert.equal(await selected(page).getAttribute('data-status'), 'review');
      assert.match(await selected(page).getAttribute('aria-label'), /incomplete|Unknown/i);
      assert.equal(await button(page, 'Edit food').isDisabled(), true);
      await button(page, 'Edit Sample soup').click();
      await page.locator('#edit-food-title').waitFor();
      await button(page, 'Close food editor').click();
    } else {
      assert.equal(await button(main, 'Record food').first().isDisabled(), true);
      await button(main, 'Enter a food label').click();
      await page.locator('#outside-food-title').waitFor();
      await page.keyboard.press('Escape');
    }
    await page.unroute(file);
    if (module === 'recipeLibrary') await retry.click();
    else await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await main.getByText('Mango Salsa Wontons', { exact: true }).first().waitFor();
    assert.equal(await retry.count(), 0);
    if (screen === 'history') {
      assert.equal(await selected(page).getAttribute('data-status'), 'within');
      assert.match(await selected(page).getAttribute('aria-label'), /Sodium 206 mg/);
    }
    await state.close();
    console.log('PASS recipe dependency failure, incomplete coverage and recovery', module, screen);
  }

  {
    const state = await setup({ daily: true });
    const page = await direct(state);
    const earlier = new Date(today);
    earlier.setUTCMonth(earlier.getUTCMonth() - 2, 12);
    const date = earlier.toISOString().slice(0, 10);
    const old = { ...state.data.entries[0], id: 'old', date,
      customFood: { ...state.data.entries[0].customFood, name: 'Earlier lunch' } };
    state.data.entries.splice(1, 0, old);
    let cookbook = 0;
    page.on('request', request => { if (chunk('recipeLibrary').test(request.url())) cookbook++; });
    await page.goto(origin + '/#patient/history');
    await page.locator('#history-title').waitFor();
    assert.equal(cookbook, 0);
    assert.ok(!state.pages.flat().includes(date));
    await button(page, 'Previous month').click();
    const previous = await selected(page).getAttribute('aria-label');
    state.rejectPage = true;
    await button(page, 'Previous month').click();
    await page.locator('.storage-alert').waitFor();
    assert.equal(await selected(page).getAttribute('aria-label'), previous);
    assert.equal(state.changes.length, 0);
    state.rejectPage = false;
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    state.pausePage = () => gate;
    try {
      const request = page.waitForRequest(req => req.url().endsWith('/journal_action') && req.method() === 'POST'
        && req.postDataJSON().action === 'days');
      await button(page, 'Previous month').click();
      assert.deepEqual((await request).postDataJSON().payload.dates, [date]);
      await page.locator('.history-report-panel[inert]').waitFor();
      assert.equal(await selected(page).getAttribute('aria-label'), previous);
    } finally { resume(); }
    state.pausePage = null;
    const earlierButton = page.locator('.history-calendar-day[data-status=review]').filter({ hasText: /^12$/ });
    await earlierButton.click();
    await page.getByText('Earlier lunch', { exact: true }).first().waitFor();
    assert.deepEqual(state.pages.at(-1), [date]);
    await page.reload();
    await page.locator('#history-title').waitFor();
    assert.ok(!state.pages.at(-1).includes(date));
    await button(page, 'Edit Sample soup').click();
    const editor = page.locator('.edit-food-dialog');
    await editor.getByLabel('Date eaten').fill(date);
    await button(editor, 'Save changes').click();
    await editor.waitFor({ state: 'hidden' });
    assert.deepEqual(state.pages.at(-1), [date]);
    assert.deepEqual(state.changes.map(dates => dates.toSorted()), [[date, today].sort()]);
    assert.deepEqual(state.data.entries.map(row => row.id), ['s', 'old', 'p']);
    assert.equal(state.data.entries[0].date, date);
    assert.deepEqual(state.data.entries[1], old);
    await page.reload();
    await page.locator('#history-title').waitFor();
    await button(page.locator('.history-month-controls'), 'Today').click();
    await button(page, 'Previous month').click();
    await button(page, 'Previous month').click();
    await page.locator('.history-calendar-day[data-status=review]').filter({ hasText: /^12$/ }).click();
    await page.getByText('Earlier lunch', { exact: true }).first().waitFor();
    await page.getByText('Sample soup', { exact: true }).first().waitFor();
    await state.close();
    console.log('PASS partial journal, month failure and retry, backdated edit, both meals on reload');
  }

  {
    const state = await setup();
    const calls = {};
    let counting = false;
    state.context.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (!counting || request.method() === 'OPTIONS' || !/^\/(rest|auth|api)\//.test(path)) return;
      const key = path.split('/').pop();
      calls[key] = (calls[key] || 0) + 1;
    });
    await state.context.clock.install({ time: new Date() });
    const page = await state.open();
    await button(page, 'History').click();
    await page.locator('#history-title').waitFor();
    await page.waitForLoadState('networkidle');
    counting = true;
    for (let i = 0; i < 4; i++) {
      const done = page.waitForResponse(response => response.url().includes('/care_grants') && response.request().method() === 'GET');
      await state.context.clock.runFor(15000);
      await done;
    }
    await page.waitForLoadState('networkidle');
    counting = false;
    assert.deepEqual(calls, { care_grants: 4, care_invitation_action: 1, food_review_action: 1 });
    await state.close();
    console.log('PASS visible idle minute, four access checks and two notification requests');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
