import test from 'node:test';
import assert from 'node:assert/strict';
import { recipeRecordingBase, applyCookingSalt } from './recipeRecording.js';
import { appendVoiceMeal } from './liveMealTools.js';
import { createFoodGuide } from './foodGuide.js';
import { editFoodEntry } from './entryEditing.js';
import { mealTotals } from './nutrition.js';
import { historyDayStatus } from './history.js';
import { daySignature, isDayComplete } from './recording.js';
import { reviewDays } from './rdReview.js';
import { createPatientReview } from './rdWorkspace.js';
import { normalizeFoodSubmission } from './foodSubmission.js';

const date = '2026-10-01';
const profile = { sodiumTargetMg: 2000, proteinMinG: 10, proteinMaxG: 50, nutrientTargets: { potassium: { max: 500 } } };
const soup = { id: 'soup', name: 'Soup', calories: 245, sodium: 125, protein: 24, potassium: 650 };
const base = recipeRecordingBase(soup, { servings: 4, servingSize: '1 cup' });
const salt = { teaspoons: .5, scope: 'batch', batchServings: 4, eatenServings: .5 };
async function reuse(entry) {
  const guide = createFoodGuide({ getContext: () => ({ entries: [entry] }) });
  const list = await guide.run('usual_foods', {});
  const matchedFood = guide.resolve(list.foods[0].source_ref);
  return appendVoiceMeal([], { id: 's', meal: 'Lunch', time: null, conversation: [],
    foods: [{ name: 'Soup', portion: 'half', matchedFood }] }, date)[0];
}
const changeMeal = entry => editFoodEntry(entry, { date, unit: 'servings', time: '18:00', amount: entry.servings,
  recipeId: '', meal: 'Dinner', customFood: entry.customFood }, {}, date);
for (const scope of ['batch', 'portion', 'none']) {
  test('reusing an editable recipe preserves the source serving during later edits · ' + scope, async () => {
    const customFood = scope === 'none' ? base : applyCookingSalt(base, { ...salt, scope });
    const first = { date, source: 'custom', recipeId: soup.id, customFood, servings: .5, meal: 'Lunch' };
    const saved = await reuse(first);
    const edited = changeMeal(saved);
    assert.deepEqual(mealTotals([edited], {}), mealTotals([first], {}));
    assert.equal(edited.servings, .5);
    assert.equal(edited.recipeId, soup.id);
    assert.equal(edited.customFood.servingDescription, '1 cup');
    assert.deepEqual(edited.customFood.recipeCustomization, first.customFood.recipeCustomization);
    assert.deepEqual(mealTotals([await reuse(edited)], {}), mealTotals([first], {}));
  });
}
test('legacy scaled voice recipes keep their measured totals on metadata edits', () => {
  const customFood = { ...applyCookingSalt(base, salt), protein: 12, sodium: 206.25, servingDescription: 'Previously: 0.5 × 1 cup' };
  const entry = { date, source: 'custom', inputMethod: 'voice-conversation', servings: 1, customFood };
  assert.equal(changeMeal(entry).customFood.sodium, 206.25);
});
test('history and review use all saved limits including non-core nutrients and invalid ranges', () => {
  const items = [{ date, source: 'custom', customFood: soup, servings: 1 }];
  const records = { [date]: { profile, completedAt: date, signature: daySignature(items, date) } };
  assert.equal(reviewDays(items, {}, {}, records, date, date)[0].nutrients.potassium.status, 'Above saved limit');
  assert.equal(historyDayStatus(soup, 1, profile), 'review');
  assert.equal(historyDayStatus({ ...soup, potassium: 500 }, 1, profile), 'within');
  for (const iron of [{ min: 5 }, { min: 10, max: 2 }, { max: 2 }]) {
    assert.equal(historyDayStatus(soup, 1, { ...profile, nutrientTargets: { iron } }), 'review');
  }
});
test('voice lookup uses protein ceiling and the high end of the logged range', async () => {
  const entries = [{ date, source: 'custom', servings: 1, customFood: { ...soup, method: 'unpackaged', protein: 25, estimateRangePercent: 25 } }];
  const guide = createFoodGuide({ recipes: [soup], getContext: () => ({ entries, date, profile }) });
  const result = await guide.run('find_recipes', { query: 'soup' });
  const protein = result.recipes[0].targetChecks.find(c => c.nutrient === 'protein');
  assert.equal(protein?.max, 50);
  assert.equal(protein.exceedsKnownBudget, true);
});
test('legacy full JSON confirmations survive reordered object keys only', () => {
  const items = [{ id: 'one', date, customFood: { sodium: 125, name: 'Soup' } }, { id: 'two', date }];
  const reordered = [{ date, customFood: { name: 'Soup', sodium: 125 }, id: 'one' }, items[1]];
  const records = { [date]: { completedAt: date, signature: JSON.stringify(items) } };
  assert.equal(isDayComplete(records, reordered, date), true);
  assert.equal(isDayComplete(records, reordered.toReversed(), date), false);
  reordered[0].customFood.sodium++;
  assert.equal(isDayComplete(records, reordered, date), false);
});
test('refresh rechecks access but reads a file again only when the revision changes or is missing', async () => {
  let revision = 'a', reads = 0, checks = 0, state;
  const review = createPatientReview({
    shared: async () => { checks++; return revision === false ? [] : [{ owner_id: 'id', updated_at: revision }]; },
    invitations: async () => [],
    read: async () => { reads++; return { owner_id: 'id', record: {}, updated_at: revision }; },
  }, value => { state = value; });
  await review.refresh();
  await review.open('id');
  await review.refresh();
  assert.equal(reads, 1);
  revision = 'b';
  await review.refresh();
  assert.equal(reads, 2);
  revision = null;
  await review.refresh();
  await review.refresh();
  assert.equal(reads, 4);
  revision = false;
  await review.refresh();
  assert.equal(checks, 6);
  assert.equal(state.record, null);
});
test('optional submitted barcodes use the same check digit as a scan', () => {
  const label = { name: 'A', servingDescription: '100 g' };
  assert.throws(() => normalizeFoodSubmission({ ...label, barcode: '012345678901' }), /check digit/);
  assert.equal(normalizeFoodSubmission({ ...label, barcode: '012345678905' }).barcode, '012345678905');
  assert.equal(normalizeFoodSubmission(label).barcode, '');
});

test('only genuine legacy day confirmations survive derived display order', async () => {
  const { normalizeConfirmedDays } = await import('./recording.js');
  const { normalizeEntryOrder } = await import('./meals.js');
  const items = [{ date, id: 'one', meal: 'Lunch', servings: 1 }];
  const records = { [date]: { completedAt: date, signature: JSON.stringify(items) } };
  const ordered = normalizeEntryOrder(items);
  assert.equal(isDayComplete(normalizeConfirmedDays(items, ordered, records), ordered, date), true);
  const changed = [{ ...items[0], servings: 2 }];
  const next = normalizeEntryOrder(changed);
  assert.equal(isDayComplete(normalizeConfirmedDays(changed, next, records), next, date), false);
});
test('ingredient field checks the unscaled amount before publishing', async () => {
  const { scaledIngredientEdit } = await import('./recipeRecording.js');
  assert.equal(scaledIngredientEdit('51000', .5), null);
  assert.equal(scaledIngredientEdit('', .5), null);
  assert.equal(scaledIngredientEdit('50000', .5), 100000);
  assert.equal(scaledIngredientEdit('0', .5), 0);
  assert.equal(scaledIngredientEdit('1', 0), null);
});
test('drink dates and food removal never silently lose linked volume', async () => {
  const { updateFluids, removeFoodWithDrink, toggleDay } = await import('./journalActions.js');
  const fluid = { id: 'water', name: 'Water', amountMl: 150, time: '11:00', entryId: 'one' };
  const items = [{ id: 'one', date, meal: 'Lunch' }];
  const days = { [date]: { completedAt: date, signature: 'old', fluids: [fluid], profile } };
  assert.throws(() => updateFluids(days, '2026-10-02', [], date));
  assert.throws(() => removeFoodWithDrink(days, items[0]));
  const kept = removeFoodWithDrink(days, items[0], 'keep');
  assert.equal(kept[date].fluids[0].amountMl, 150);
  assert.equal(kept[date].fluids[0].entryId, undefined);
  assert.equal(kept[date].completedAt, null);
  assert.deepEqual(removeFoodWithDrink(days, items[0], 'remove')[date].fluids, []);
  assert.equal(days[date].fluids[0].entryId, 'one');
  const confirmed = toggleDay(kept, items, date, {}, '2026-10-02');
  assert.equal(isDayComplete(confirmed, items, date), true);
  assert.deepEqual(confirmed[date].profile, profile);
  assert.equal(toggleDay({}, items, date, profile, '2026-10-02')[date].profile, undefined);
  assert.equal(toggleDay(confirmed, items, date, {}, '2026-10-02')[date].completedAt, null);
});

test('a batch of new foods preserves original portions, dates, recipe source and per-meal order', async () => {
  const { appendFoods } = await import('./journalActions.js');
  const library = { recipesById: { soup, imported: {id:'imported', name:'Stew', imported:true} },
    recipeDetails: { soup: {servingSize:'1 bowl'} } };
  const base = [{ id:'earlier', date, meal:'Lunch', sortOrder:2 }];
  const customFood = { name:'Sample food', sodium:9 };
  const input = [
    { recipeId:'soup', servings:0.5, meal:'Lunch', time:'12:45' },
    { recipeId:'imported', servings:2, meal:'Lunch' },
    { customFood, servings:1, meal:'Dinner', date:'2026-09-30' },
  ];
  const added = appendFoods(base,input,library,date,'2026-10-01T19:00:00.000Z').slice(1);
  assert.deepEqual(added.map(r=>r.sortOrder), [3,4,0]);
  assert.equal(added[0].servings,.5);
  assert.equal(added[0].customFood.servingDescription,'1 bowl');
  assert.equal(added[0].timeSource,'user-recorded');
  assert.equal(added[1].customFood.method,'imported');
  assert.equal(added[1].timeSource,'recording-time');
  assert.equal(added[2].date,'2026-09-30');
  assert.deepEqual(added[2].customFood,customFood);
  assert.equal(base.length,1);
  assert.throws(() => appendFoods(base,[{...input[0],date:'2027-01-01'}],library,date), /date/);
});
