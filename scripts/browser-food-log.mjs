import assert from 'node:assert/strict';
import { browser, button, setup, today, yesterday } from './journal-fixture.mjs';
import { applyCookingSalt, recipeRecordingBase } from '../src/utils/recipeRecording.js';
import { createFoodGuide } from '../src/utils/foodGuide.js';
import { appendVoiceMeal } from '../src/utils/liveMealTools.js';
import { mealTotals } from '../src/utils/nutrition.js';

async function reusedSoup() {
  const recipe = { id:'fixture', name:'Salted soup', sodium:125, protein:24, calories:245 };
  const source = recipeRecordingBase(recipe, { servings:4, servingSize:'1 cup' });
  const salted = applyCookingSalt(source, { teaspoons:0.5, scope:'batch', batchServings:4, eatenServings:0.5 });
  const original = { date:yesterday, meal:'Lunch', source:'custom', recipeId:recipe.id, customFood:salted, servings:0.5 };
  const guide = createFoodGuide({ getContext:() => ({ entries:[original] }) });
  const list = await guide.run('usual_foods', {});
  const matchedFood = guide.resolve(list.foods[0].source_ref);
  return appendVoiceMeal([], {id:'sample', meal:'Lunch',time:null,conversation:[],
    foods:[{name:'Salted soup',portion:'half cup',matchedFood}]}, today)[0];
}
try {
  for (const older of [false, true]) {
    const state = await setup(), entry = await reusedSoup();
    if (older) {
      entry.customFood = { ...entry.customFood, protein:12, sodium:206.25, servingDescription:'Previously: 0.5 × 1 cup' };
      entry.servings = 1;
    }
    state.data.entries = [entry];
    state.data.dayRecords = {};
    const page = await state.open();
    await button(page,'Edit Salted soup').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Meal', {exact:true}).selectOption('Dinner');
    await dialog.getByLabel('Time eaten (optional)').fill('18:00');
    await button(dialog, 'Save changes').click();
    await dialog.waitFor({state:'hidden'});
    const [saved] = state.data.entries;
    assert.equal(saved.meal, 'Dinner');
    assert.equal(saved.time, '18:00');
    assert.equal(saved.servings, entry.servings);
    const totals = mealTotals([saved], {});
    assert.equal(totals.sodium, 206.25);
    assert.equal(totals.protein, 12);
    const salt = saved.customFood.recipeCustomization.cookingSalt;
    assert.equal(salt.sodiumMgPerServing * salt.eatenServings, 143.75);
    await page.reload();
    await button(page,'Edit Salted soup').waitFor();
    await state.close();
    console.log('PASS', older ? 'legacy' : 'current', 'half serving → Dinner 18:00, sodium 206.25 mg, added 143.75 mg, protein 12 g');
  }
  {
    const state = await setup(), page = await state.open();
    await button(page, 'Recipes').click();
    await button(page, 'Import a recipe').click();
    const form = page.locator('.recipe-import');
    await form.getByText(/saved with your account record/).waitFor();
    await form.getByLabel('Recipe source URL').fill('https://example.invalid/fixture');
    await form.getByLabel('Recipe name').fill('Offline sample soup');
    await form.getByLabel('Original recipe servings').fill('4');
    await form.getByLabel(/Ingredients ·/).fill('2 cups water');
    await form.getByLabel(/Instructions ·/).fill('Heat the water.');
    await form.getByRole('checkbox').check();
    await button(form, 'Save recipe to my account').click();
    await form.getByRole('status').filter({hasText:/public HTTPS/}).waitFor();
    await form.getByLabel('Recipe source URL').fill('https://example.org/fixture');
    await form.getByRole('checkbox').check();
    await button(form, 'Save recipe to my account').click();
    await form.waitFor({state:'hidden'});
    assert.equal(state.data.customRecipes.length,1);
    const [recipe] = state.data.customRecipes;
    assert.equal(recipe.name,'Offline sample soup');
    assert.equal(recipe.sodium,null);
    assert.equal(state.data.customRecipeDetails[recipe.id].steps[0], 'Heat the water.');
    await state.close();
    console.log('PASS legacy import describes actual cloud fields and keeps unavailable nutrition unknown');
  }
  for (const status of [503,200]) {
    const state = await setup();
    state.voiceStatus = status;
    const page = await state.open();
    await button(page,'Speak').click();
    if (status === 200) {
      await page.waitForFunction(() => window.micRequests > 0);
      await button(page,'Type instead').click();
    }
    await page.getByLabel('Message',{exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.micRequests), status === 200 ? 1 : 0);
    await state.close();
    console.log('PASS typed fallback on',status === 503 ? 'service error' : 'denied microphone');
  }
  {
    const state = await setup(), page = await state.open();
    state.offline.add(page);
    await button(page,'150 mL').click();
    await button(page,'Save fluid').click();
    await button(page, 'Retry unsynced save').waitFor();
    await button(page,'Profile').click();
    let notice;
    page.once('dialog', async dialog => { notice=dialog.message(); await dialog.dismiss(); });
    await button(page,'Log out').click();
    assert.match(notice,/stay in this browser/);
    await button(page, 'Retry unsynced save').waitFor({state:'attached'});
    await state.close();
    console.log('PASS cancel sign out with pending device copy');
  }
  {
    const state = await setup();
    state.data.entries[1].customFood = { ...state.data.entries[1].customFood, name:'Prior day soup' };
    const page = await state.open();
    for (const [date,hour,name] of [[yesterday,'23:59','Prior day soup'], [today,'00:01','Sample soup']]) {
      await page.clock.setFixedTime(new Date(date + 'T' + hour + ':00'));
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await button(page,'Edit ' + name).waitFor();
    }
    assert.equal(await button(page,'Edit Prior day soup').count(),0);
    await state.close();
    console.log('PASS midnight focus switches daily content and keeps previous records');
  }
} finally { await browser.close(); }
