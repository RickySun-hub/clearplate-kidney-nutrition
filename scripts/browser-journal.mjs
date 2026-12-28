import assert from 'node:assert/strict';
import { browser, button, setup, session, storageKey, today, yesterday } from './journal-fixture.mjs';
async function addDrink(page, amount) {
  await button(page, amount + ' mL').click();
  await button(page, 'Save fluid').click();
}
const savedVolumes = state => state.data.dayRecords[today].fluids.map(f => f.amountMl).sort();
const draftKeys = page => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('renalsync-pending:')));
try {
  {
    const state = await setup();
    const a = await state.open(), b = await state.open();
    state.offline.add(a);
    await addDrink(a, 150);
    await button(a, 'Retry unsynced save').waitFor();
    await addDrink(b, 250);
    await button(b, 'Save fluid').waitFor({ state: 'hidden' });
    assert.deepEqual(savedVolumes(state), [250]);
    await b.waitForFunction(() => Object.keys(localStorage).filter(k => k.startsWith('renalsync-pending:')).length === 1);
    assert.equal((await draftKeys(b)).length, 1);
    state.offline.clear();
    await a.reload();
    await button(a, 'Retry unsynced save').click();
    await a.locator('.pending-save').waitFor({ state: 'hidden' });
    assert.deepEqual(savedVolumes(state), [150, 250]);
    assert.deepEqual(await draftKeys(a), []);
    await a.reload();
    await a.locator('.record-entry').waitFor();
    assert.equal(await a.locator('.pending-save').count(), 0);
    await state.close();
    console.log('PASS two-tab save failure, retry and reload');
  }
  {
    const state = await setup(), page = await state.open();
    state.offline.add(page);
    await page.evaluate(() => { window.rejectDrafts = true; });
    await addDrink(page, 150);
    await page.locator('.pending-save strong').filter({hasText:/only in this tab/}).waitFor();
    assert.deepEqual(await draftKeys(page), []);
    const download = page.waitForEvent('download');
    await button(page, 'Download retained draft').click();
    const file = await download;
    const bytes = await (await import('node:fs/promises')).readFile(await file.path(), 'utf8');
    assert.equal(JSON.parse(bytes).patch.days[today].day.fluids[0].amountMl, 150);
    state.offline.clear();
    await button(page, 'Retry unsynced save').click();
    await page.locator('.pending-save').waitFor({ state: 'hidden' });
    assert.deepEqual(savedVolumes(state), [150]);
    await state.close();
    console.log('PASS memory-only warning and private draft download');
  }
  {
    const state = await setup(), a = await state.open(), b = await state.open();
    const previousReads = state.reads;
    await button(a, 'Enter a food label').click();
    const input = a.getByRole('dialog').getByLabel('Food name');
    await input.fill('Unsaved portion');
    const store = token => b.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, session(token)]);
    const renewed = a.waitForResponse(r => r.url().endsWith('/user') && r.request().headers().authorization === 'Bearer fixture-2');
    await store('fixture-2');
    await renewed;
    await a.evaluate(() => dispatchEvent(new Event('focus')));
    await a.waitForTimeout(240);
    assert.equal(await input.inputValue(), 'Unsaved portion');
    assert.equal(state.reads, previousReads);
    state.pauseVerification = true;
    const checking = a.waitForRequest(r => r.url().endsWith('/user') && r.headers().authorization === 'Bearer fixture-other');
    await store('fixture-other');
    await checking;
    await a.evaluate(() => dispatchEvent(new Event('focus')));
    await input.waitFor({state:'hidden', timeout:1000});
    assert.equal(await button(a, 'Remove Sample soup').isVisible(), false);
    state.pauseVerification = false;
    state.resumeVerification();
    await a.getByRole('heading', { name: /Other/ }).waitFor();
    assert.equal(await a.getByRole('dialog').count(), 0);
    assert.equal(await button(a, 'Remove Sample soup').count(), 0);
    await state.close();
    console.log('PASS renewal keeps editors, switching accounts conceals and clears them');
  }
  {
    const state = await setup(), a = await state.open(), b = await state.open();
    await b.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, session('fixture-unverified')]);
    await a.locator('.auth-shell').waitFor();
    assert.equal(await button(a, 'Remove Sample soup').count(), 0);
    await state.close();
    console.log('PASS unverified replacement session leaves no previous journal on screen');
  }
  {
    const state = await setup(), page = await state.open();
    const openSearch = async query => {
      await button(page, 'Search USDA foods').click();
      await page.getByLabel('Food name').fill(query);
      await button(page, 'Search').click();
    };
    const first = page.waitForRequest(r => r.url().includes('q=banana'));
    await openSearch('banana'); await first;
    await page.keyboard.press('Escape');
    await openSearch('rice');
    await page.getByText('rice result').waitFor();
    state.completeBanana();
    await page.waitForTimeout(150);
    assert.equal(await page.getByText('banana result').count(), 0);
    await page.getByText('rice result').waitFor();
    await page.keyboard.press('Escape');
    await button(page, 'History').click();
    await page.locator('[role=gridcell][aria-pressed=true][aria-label*="Review recorded nutrition"]').waitFor();
    await button(page, 'Next month').click();
    await page.getByRole('gridcell').first().click();
    assert.equal(await page.locator('.fluid-tracker button').count(), 0);
    await button(page, 'Previous month').click();
    if (yesterday.slice(0, 7) !== today.slice(0, 7)) await button(page, 'Previous month').click();
    const label = new Date(yesterday + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    await page.locator('[role=gridcell]').filter({ visible: true }).and(page.getByLabel(new RegExp(label))).click();
    await button(page, 'Confirm food and drinks for this day').click();
    await button(page, 'Reopen this day').waitFor();
    assert.equal(state.data.dayRecords[yesterday].profile, undefined);
    await button(page.getByRole('navigation', { name: 'Primary navigation' }), 'Today').click();
    await button(page, '150 mL').click();
    await page.locator('.fluid-food-link select').selectOption('s');
    await button(page, 'Save fluid').click();
    await button(page, 'Save fluid').waitFor({ state: 'hidden' });
    await button(page, 'Remove Sample soup').click();
    await button(page, 'Cancel').click();
    assert.equal(state.data.entries.length, 2);
    await button(page, 'Remove Sample soup').click();
    await button(page, 'Remove food and keep drink').click();
    await button(page, 'Remove Sample soup').waitFor({ state: 'hidden' });
    assert.equal(state.data.entries.length, 1);
    assert.deepEqual(savedVolumes(state), [150]);
    assert.equal(state.data.dayRecords[today].fluids[0].entryId, undefined);
    await state.close();
    console.log('PASS late USDA results, limits, future dates, past confirmation, linked drinks');
  }
  {
    const state = await setup(), page = await state.open();
    await button(page, 'Speak').click();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.micRequests), 0);
    await page.getByLabel('Message', { exact: true }).fill('Sample typed lunch');
    await button(page, /Confirm & save description/).click();
    await page.getByText('Description saved after your confirmation.').waitFor();
    assert.equal(state.data.entries.at(-1).customFood.name, 'Sample typed lunch');
    await state.close();
    console.log('PASS voice unavailable, microphone untouched, typed food saved');
  }
} finally { await browser.close(); }
