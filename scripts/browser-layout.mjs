// Exercise the real rendered hit target on both sides of both CSS breakpoints.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { browser, button, setup } from './journal-fixture.mjs';
const source = name => JSON.parse(readFileSync('src/data/' + name + '.json', 'utf8'));
const details = source('recipeDetails');
const recipes = source('recipes').filter(r => details[r.id]?.steps?.length);
const widths = [320, 390, 720, 721, 768, 1024, 1152, 1250, 1251, 1280];
const blocked = [];
let stepChecks = 0;
function checkSteps() {
  const steps = Array.from(document.querySelectorAll('.cooking-steps li p'));
  const obstruction = steps.findIndex(step => {
    step.scrollIntoView({block:'center', behavior:'instant'});
    const rect = step.getBoundingClientRect();
    return !step.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  return { count:steps.length, obstruction };
}
const state = await setup();
const checkTarget = el => {
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  const rect = el.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  return el.contains(hit) ? '' : hit?.tagName + '.' + hit?.className;
};
const rightScroll = () => {
  const root = document.scrollingElement;
  const left = root.scrollLeft;
  root.scrollLeft = root.scrollWidth;
  const delta = root.scrollLeft;
  root.scrollLeft = left;
  return Math.max(0, delta, root.scrollWidth - innerWidth);
};
try {
  const page = await state.open();
  await button(page, 'Food submissions').click();
  const file = page.locator('.food-review-workspace input[type=file]');
  await file.waitFor();
  await file.setInputFiles({ name: 'very-long-name-'.repeat(15) + '.png', mimeType:'image/png',
    buffer:await page.locator('.food-review-workspace h1').screenshot() });
  await page.locator('.label-photo-preview').waitFor();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(rightScroll);
    assert.equal(overflow, 0, 'Food submissions at ' + width + 'px overflow by ' + overflow);
  }
  // A real positive overflow must still fail the measurement.
  await page.evaluate(() => {
    const control = document.createElement('div');
    control.style.cssText = 'position:absolute;left:0;top:0;width:200vw;height:1px';
    control.id = 'overflow-control';
    document.body.append(control);
  });
  assert.ok(await page.evaluate(rightScroll) > 0);
  await page.locator('#overflow-control').evaluate(el => el.remove());
  console.log('PASS submission layout, 320–1280 px and positive overflow control');
  await button(page, 'Back to Today').click();
  await page.locator('.record-entry').waitFor();
  await button(page, 'Recipes').click();
  await page.locator('.recipe-card-open').first().waitFor();
  for (const [i, recipe] of recipes.entries()) {
    await button(page, 'View ' + recipe.name + ' recipe').first().evaluate(el => el.click());
    const record = button(page, 'Record what I ate');
    await record.waitFor();
    for (const width of widths) {
      await page.setViewportSize({ width, height: width <= 390 ? 667 : 854 });
      const steps = await page.evaluate(checkSteps);
      stepChecks += steps.count;
      if (steps.count !== details[recipe.id].steps.length || steps.obstruction >= 0) blocked.push({id:recipe.id,width,steps});
      const hit = await record.evaluate(checkTarget);
      const overflow = await page.evaluate(rightScroll);
      if (hit || overflow) blocked.push({ id: recipe.id, width, hit, overflow });
      if (i === 0 && width === 768) {
        await page.evaluate(() => {
          const cover = document.createElement('div');
          cover.id = 'hit-control';
          cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:white';
          document.body.append(cover);
        });
        assert.ok(await record.evaluate(checkTarget));
        assert.ok((await page.evaluate(checkSteps)).obstruction >= 0);
        await page.locator('#hit-control').evaluate(el => el.remove());
      }
      if (i === 0 && [390, 768, 1024, 1250, 1251].includes(width)) {
        await record.click();
        await page.getByLabel('Extra table salt').waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
      }
    }
    await page.locator('.recipe-back-button').evaluate(el => el.click());
    await page.locator('.recipe-card-open').first().waitFor();
    if ((i + 1) % 15 === 0) console.log('Checked', i + 1, 'recipes');
  }
  console.log('Recipe layouts', recipes.length * widths.length, 'steps', stepChecks, 'issues', blocked.length, blocked.slice(0, 5));
  assert.ok(recipes.length > 0);
  assert.deepEqual(blocked, []);
  await page.setViewportSize({ width: 768, height: 900 });
  await button(page, 'Add Turkey Vegetable Soup').click();
  await page.getByRole('dialog').waitFor();
  const servings = page.getByLabel('Servings of Turkey Vegetable Soup');
  await servings.fill('0.5');
  await page.locator('.recording-ingredients summary').first().click();
  const ingredient = page.locator('.recording-ingredient-row input').first();
  await ingredient.fill('51000');
  await page.getByRole('alert').filter({ hasText: /50,000/ }).waitFor();
  assert.equal(await ingredient.evaluate(el => el.checkValidity()), false);
  await ingredient.fill('50');
  assert.equal(await ingredient.evaluate(el => el.checkValidity()), true);
  assert.equal(await page.getByRole('dialog').count(), 1);
  await state.close();
  console.log('PASS fractional serving input prevents an invalid override and recovers');
} finally { await browser.close(); }
