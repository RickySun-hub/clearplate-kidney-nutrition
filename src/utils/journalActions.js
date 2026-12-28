import { recipeSnapshot } from './entryEditing.js';
import { nextSortOrder, validateMealMoment } from './meals.js';
import { validateFluidRecords } from './fluids.js';
import { localDateKey } from './nutrition.js';
import { daySignature, isDayComplete } from './recording.js';

function assertRecordDate(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date || date > today) {
    throw Error('Choose a valid date on or before today.');
  }
}

export function updateFluids(days, date, fluids, today = localDateKey()) {
  assertRecordDate(date, today);
  if (!Array.isArray(fluids) || !validateFluidRecords(fluids)) throw Error('Invalid drink record.');
  return { ...days, [date]: { ...days[date], fluids, completedAt: null, signature: null } };
}

export function removeFoodWithDrink(days, entry, choice) {
  const day = days[entry.date];
  if (!day) return days;
  const fluids = (day.fluids || []).flatMap(drink => {
    if (drink.entryId !== entry.id) return [drink];
    if (choice === 'remove') return [];
    if (choice !== 'keep') throw Error('Choose whether to keep the linked drink.');
    const { entryId, ...separate } = drink;
    return [separate];
  });
  return { ...days, [entry.date]: { ...day, fluids, completedAt: null, signature: null } };
}

export function toggleDay(days, entries, date, profile, today = localDateKey()) {
  assertRecordDate(date, today);
  const items = entries.filter(item => item.date === date);
  if (!items.length) throw Error('Record food before confirming this day.');
  const changes = isDayComplete(days, items, date)
    ? { completedAt: null, signature: null }
    : { completedAt: new Date().toISOString(), signature: daySignature(items, date),
        ...(date === today ? { profile: { ...profile } } : {}) };
  return { ...days, [date]: { ...days[date], ...changes } };
}

export function appendFoods(entries, items, library, today = localDateKey(), recordedAt = new Date().toISOString()) {
  const nextByMeal = new Map();
  const batchId = crypto.randomUUID();
  const defaultTime = new Date(recordedAt).toTimeString().slice(0, 5);
  const added = items.map((item, index) => {
    const { recipeId, servings, meal, time, date = today, conversation, inputMethod } = item;
    validateMealMoment({ date, time: time || defaultTime, meal }, today);
    const recipe = library.recipesById[recipeId];
    if (!item.customFood && !recipe) throw Error('Choose an available recipe or food.');
    const customFood = item.customFood || (recipe.imported
      ? { ...recipe, method: 'imported', methodLabel: 'Imported recipe · nutrients unknown' }
      : recipeSnapshot(recipe, library.recipeDetails[recipeId]?.servingSize));
    const key = date + '|' + meal;
    const sortOrder = nextByMeal.get(key) ?? nextSortOrder(entries, date, meal);
    nextByMeal.set(key, sortOrder + 1);
    return {
      id: recipeId ? 'recipe-' + batchId + '-' + index : 'outside-' + batchId + '-' + index,
      recordedAt, date, meal, source: 'custom', customFood, servings, sortOrder,
      ...(recipeId ? { recipeId } : {}),
      time: time || defaultTime, timeSource: time ? 'user-recorded' : 'recording-time',
      ...(conversation ? {conversation, inputMethod, confirmedAt: recordedAt} : {}),
    };
  });
  return [...entries, ...added];
}
