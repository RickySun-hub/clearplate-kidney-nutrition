import { activeFluids } from './fluids.js';
import { profileForDate } from './historicalProfile.js';
import { localDateKey, nutrientCoverage } from './nutrition.js';
import { compareSavedTarget, savedTargets } from './savedTargets.js';
import { isDayComplete } from './recording.js';

export function reviewDateRange(start, end) {
  const valid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!valid(start) || !valid(end) || start > end) return { dates: [], error: 'Choose a valid start and end date.' };
  const count = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  if (count > 366) return { dates: [], error: 'Choose a range of up to 366 days.' };
  return { dates: Array.from({ length: count }, (_, i) => new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10)), error: '' };
}

export function reviewDays(entries, recipes, profile, records, start, end) {
  const byDate = new Map();
  for (const entry of entries) {
    if (entry.date < start || entry.date > end) continue;
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date).push(entry);
  }
  return reviewDateRange(start, end).dates.map(date => {
    const items = byDate.get(date) || [];
    const confirmedComplete = isDayComplete(records, items, date);
    const snapshot = records[date]?.profile;
    const saved = profileForDate(profile, records, date);
    const { targets, invalidTargets } = savedTargets(saved);
    const nutrients = Object.fromEntries(Object.entries(nutrientCoverage(items, recipes)).map(([key, c]) => {
      const target = targets[key] || {};
      const comparison = compareSavedTarget(c.total, target);
      const status = !items.length ? 'No food records' : !c.knownCount ? 'Unknown'
        : !confirmedComplete || !c.complete ? 'Known subtotal only'
        : invalidTargets.has(key) ? 'Targets need review'
        : comparison === 'above' ? 'Above saved limit'
        : comparison === 'below' ? 'Below saved minimum (recorded foods)'
        : comparison === 'within' ? 'Within saved range (recorded foods)' : 'No saved target';
      return [key, { ...c, target, targetNeedsReview: invalidTargets.has(key), status }];
    }));
    const drinks = activeFluids(records[date]?.fluids, items);
    const fluidMl = drinks.length ? drinks.reduce((total, drink) => total + drink.amountMl, 0) : null;
    return { date, items, nutrients, drinks, fluidMl, confirmedComplete, targetSource: snapshot ? (confirmedComplete ? 'Confirmed-day snapshot' : 'Saved day snapshot · log edited or reopened') : date === localDateKey() ? 'Current saved targets · today' : 'No historical target snapshot', reviews: records[date]?.mealReviews || {} };
  });
}

export function reviewQuality(days, recipes) {
  const items = days.flatMap(day => day.items);
  return {
    missingDays: days.filter(day => !day.items.length).length,
    unconfirmedDays: days.filter(day => day.items.length && !day.confirmedComplete).length,
    estimatedItems: items.filter(entry => isEstimatedFoodEntry(entry, recipes)).length,
    unknownMealTimes: items.filter(entry => !entry.time || entry.timeSource !== 'user-recorded').length,
  };
}

export function isEstimatedFoodEntry(entry, recipes = {}) {
  const food = entry.source === 'custom' ? entry.customFood : recipes[entry.recipeId];
  return Boolean(food?.fdcId || ['unpackaged', 'usda-estimate', 'recipe-estimate'].includes(food?.method));
}

export function rankNutrientSources(rows, metric) {
  const meals = new Map();
  for (const row of rows) {
    const name = row.meal || 'Unspecified';
    if (!meals.has(name)) meals.set(name, { name, foods: [], subtotal: null, knownCount: 0 });
    const meal = meals.get(name);
    const amount = row.nutrients[metric] ?? null;
    meal.foods.push({ name: row.name, servings: row.servings, amount, sodiumFromAddedSalt: metric === 'sodium' ? row.sodiumFromAddedSalt : null });
    if (amount != null) {
      meal.subtotal = (meal.subtotal ?? 0) + amount;
      meal.knownCount += 1;
    }
  }
  // A measured zero ranks ahead of entries with no estimate.
  for (const meal of meals.values()) {
    meal.foods.sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1));
  }
  return [...meals.values()].sort((a, b) => (b.subtotal ?? -1) - (a.subtotal ?? -1));
}
