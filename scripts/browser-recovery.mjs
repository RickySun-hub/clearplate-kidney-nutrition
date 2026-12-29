// Same-account tabs, offline recovery and concurrent edits, with synthetic data.
import assert from 'node:assert/strict';
import { browser, button, setup, today, yesterday } from './journal-fixture.mjs';

const draftCount = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('renalsync-pending:')).length);
const editor = page => page.locator('.edit-food-dialog');
const change = async (page, number) => {
  await button(page, 'Edit Sample soup').click();
  await editor(page).getByLabel('Amount', { exact: true }).fill(String(number));
};
const save = page => button(editor(page), 'Save changes').click();
const closed = page => editor(page).waitFor({ state: 'hidden' });
const fluid = page => page.locator('.fluid-tracker header p').filter({ hasText: '150 mL' }).first();
async function drink(page) {
  await button(page, '150 mL').click();
  await button(page, 'Save fluid').click();
  await fluid(page).waitFor();
}
function oldHistory(state) {
  const end = Date.parse(today + 'T12:00:00Z');
  for (let i = 2; i < 1825; i++) {
    state.data.entries.push({ ...state.data.entries[0], id: 'old-' + i, date: new Date(end - i * 86400000).toISOString().slice(0, 10) });
  }
}

try {
  for (const reload of [false, true]) {
    const state = await setup({ daily: true });
    oldHistory(state);
    const page = await state.open();
    assert.ok(state.pages.flat().length < 40);
    const requested = [];
    await page.route(/\/usda(RecipeAudit|Foods)-[^/]+\.js$/, route => { requested.push(route.request().url()); return route.abort(); });
    await change(page, 1.5);
    assert.deepEqual(requested, []);
    state.offline.add(page);
    await save(page);
    await editor(page).getByRole('alert').waitFor();
    assert.equal(await draftCount(page), 1);
    state.offline.clear();
    state.pages.length = 0;
    if (reload) {
      page.once('dialog', dialog => dialog.accept());
      await page.reload();
      await button(page, 'Retry unsynced save').click();
      await page.locator('.pending-save').waitFor({ state: 'hidden' });
      assert.ok(state.pages.flat().length <= 76, 'recovery fetched the entire journal');
    } else {
      await save(page);
      await closed(page);
      assert.equal(state.pages.length, 0);
    }
    assert.deepEqual(state.changes, [[today]]);
    assert.equal(await draftCount(page), 0);
    assert.equal(state.data.entries.length, 1825);
    assert.equal(state.data.entries[0].servings, 1.5);
    assert.ok(state.data.entries.slice(1).every(row => row.servings === 1));
    assert.deepEqual(requested, []);
    await state.close();
    console.log('PASS 1825 days, isolated portion edit without recipe data, retry ' + (reload ? 'after reload' : 'in place'));
  }

  {
    const state = await setup({ daily: true });
    const page = await state.open();
    const recipe = /\/usdaRecipeAudit-[^/]+\.js$/;
    const block = route => route.abort();
    await page.route(recipe, block);
    await change(page, 1.75);
    const food = editor(page).getByLabel('Food', { exact: true });
    await page.waitForFunction(() => document.querySelector('.edit-food-dialog select[aria-label=Food]')?.options.length > 1);
    await food.selectOption({ index: 1 });
    await button(page, 'Retry replacement').waitFor();
    assert.equal(await food.inputValue(), '');
    assert.equal(await editor(page).getByLabel('Amount', { exact: true }).inputValue(), '1.75');
    await page.unroute(recipe, block);
    await button(page, 'Retry replacement').click();
    await page.waitForFunction(() => document.querySelector('.edit-food-dialog select[aria-label=Food]')?.selectedIndex === 1);
    await food.selectOption({ index: 0 });
    await editor(page).getByLabel('Amount', { exact: true }).fill('1.25');
    await save(page);
    await closed(page);
    assert.equal(state.data.entries[0].servings, 1.25);
    assert.equal(state.data.entries[0].customFood.name, 'Sample soup');
    await state.close();
    console.log('PASS recipe replacement outage, retry and original source restoration');
  }

  {
    const state = await setup({ daily: true });
    oldHistory(state);
    const page = await state.open();
    await change(page, 1.5);
    state.dropSaveResponse = true;
    await save(page);
    await editor(page).getByRole('alert').waitFor();
    assert.equal(state.data.entries[0].servings, 1.5);
    await save(page);
    await closed(page);
    assert.equal(state.changes.length, 1);
    assert.equal(await draftCount(page), 0);
    assert.equal(state.data.entries.length, 1825);
    await state.close();
    console.log('PASS lost acknowledgement never duplicates an edit');
  }

  {
    const state = await setup({ daily: true });
    const a = await state.open(), b = await state.open();
    let release, reached;
    const response = new Promise(resolve => { reached = resolve; });
    const waiting = new Promise(resolve => { release = resolve; });
    state.pausePage = () => { reached(); return waiting; };
    await drink(a);
    await response;
    await change(b, 1.25);
    release();
    state.pausePage = null;
    await editor(b).locator('.journal-changed').waitFor();
    assert.equal(await editor(b).getByLabel('Amount', { exact: true }).inputValue(), '1.25');
    await save(b);
    await closed(b);
    assert.equal(state.data.entries[0].servings, 1.25);
    assert.equal(state.data.dayRecords[today].fluids[0].amountMl, 150);
    await state.close();
    console.log('PASS an editor opened during a slow peer refresh keeps its draft');
  }

  for (const daily of [true, false]) {
    const state = await setup({ daily });
    const a = await state.open(), b = await state.open();
    await drink(a);
    await fluid(b).waitFor();
    await change(b, 1.5);
    await save(b);
    await closed(b);
    await a.locator('.meal-recipe').filter({ hasText: '1.5 servings' }).first().waitFor();
    assert.equal(state.data.entries[0].servings, 1.5);
    assert.equal(state.data.dayRecords[today].fluids[0].amountMl, 150);
    assert.equal(await draftCount(b), 0);
    await state.close();
    console.log('PASS idle peer refresh, ' + (daily ? 'daily' : 'legacy'));
  }

  for (const conflict of [false, true]) {
    const state = await setup({ daily: true });
    oldHistory(state);
    const a = await state.open(), b = await state.open();
    await change(b, 1.5);
    if (conflict) {
      await change(a, 2);
      await save(a);
      await closed(a);
    } else await drink(a);
    await editor(b).locator('.journal-changed').waitFor();
    const journalCalls = [];
    b.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/rpc/journal_action')) journalCalls.push(request.postDataJSON().action);
    });
    const message = await editor(b).locator('.journal-changed').innerText();
    assert.ok(message.includes(conflict ? '2 servings' : '1 serving'));
    assert.equal(await editor(b).getByLabel('Amount', { exact: true }).inputValue(), '1.5');
    await save(b);
    if (conflict) {
      await editor(b).getByRole('alert').waitFor();
      assert.equal(await draftCount(b), 1);
      assert.equal(state.data.entries[0].servings, 2);
      assert.equal(state.changes.length, 1);
      assert.deepEqual(journalCalls, [], 'known conflict should not be submitted');
      b.once('dialog', dialog => dialog.accept());
      await button(editor(b), 'Close food editor').click();
      b.once('dialog', dialog => dialog.accept());
      await button(b, 'Use cloud version').click();
      await b.locator('.pending-save').waitFor({ state: 'hidden' });
      assert.equal(state.data.entries[0].servings, 2);
    } else {
      await closed(b);
      assert.equal(state.data.entries[0].servings, 1.5);
      assert.equal(state.data.dayRecords[today].fluids[0].amountMl, 150);
      assert.equal(state.data.entries.find(row => row.date === yesterday).servings, 1);
      assert.equal(state.changes.length, 2);
      assert.deepEqual(journalCalls, ['save'], 'discarded the verified peer window');
    }
    assert.equal(await draftCount(b), 0);
    assert.equal(state.data.entries.length, 1825);
    await state.close();
    console.log('PASS concurrent edits, ' + (conflict ? 'explicit conflict and recovery' : 'independent changes preserved'));
  }
} finally { await browser.close(); }
