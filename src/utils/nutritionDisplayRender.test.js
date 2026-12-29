import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { localDateKey, nutrientCoverage } from './nutrition.js';
import { daySignature } from './recording.js';

let server;
before(async () => {
  // A local transform server only: no listener, env files or remote services.
  server = await createServer({ configFile: false, envFile: false, envDir: false, server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, logLevel: 'error' });
});
after(async () => { await server?.close(); });

const rows = [
  { id: 'synthetic-known', source: 'custom', meal: 'Lunch', date: localDateKey(), servings: 1, customFood: { name: 'Synthetic known food', calories: 100, sodium: 120, protein: 60, fiber: 2.5 } },
  { id: 'synthetic-missing', source: 'custom', meal: 'Lunch', date: localDateKey(), servings: 1, customFood: { name: 'Synthetic missing food', calories: null, sodium: null, protein: null, fiber: null } },
];

async function render(component, props) {
  const module = await server.ssrLoadModule(`/src/components/${component}.jsx`);
  return renderToStaticMarkup(createElement(module.default, props));
}

test('progress renders the known subtotal but never a success state for incomplete nutrients', async () => {
  const html = await render('NutrientProgress', { type: 'sodium', coverage: nutrientCoverage(rows).sodium, target: 2000, complete: true });
  assert.match(html, /nutrient-band neutral/);
  assert.match(html, /120/);
  assert.match(html, /known subtotal/);
  assert.match(html, /Incomplete nutrient data/);
  assert.match(html, /1\/2 items have data/);
  assert.doesNotMatch(html, /Below saved limit|Within saved/);
});

test('unknown nutrients render Unknown without a zero progress bar', async () => {
  const html = await render('NutrientProgress', { type: 'sodium', coverage: nutrientCoverage([rows[1]]).sodium, target: 2000, complete: true });
  assert.match(html, /Unknown/);
  assert.doesNotMatch(html, /role="progressbar"|aria-valuenow="0"|Below saved limit/);
});

test('meal summaries show incomplete subtotals while individual missing foods stay Unknown', async () => {
  const html = await render('TodayMeals', { entries: rows, recipesById: {} });
  assert.match(html, /120 mg subtotal · incomplete/);
  assert.match(html, /60 g subtotal · incomplete/);
  assert.match(html, /Unknown/);
});

test('History uses the same subtotal display, historical nutrient selection and conservative day status', async () => {
  const date = rows[0].date;
  const savedProfile = { sodiumTargetMg: 2000, proteinMinG: 56, proteinMaxG: 70, trackedNutrients: ['sodium', 'protein', 'fiber'], nutrientTargets: { fiber: { min: 20 } } };
  const html = await render('HistoryView', { entries: rows, recipesById: {}, profile: { ...savedProfile, trackedNutrients: ['sodium'] }, dayRecords: { [date]: { completedAt: 'synthetic-confirmation', signature: daySignature(rows, date), profile: savedProfile } } });
  assert.match(html, /Dietary fiber/);
  assert.match(html, /2\.5 g subtotal · incomplete/);
  assert.ok((html.match(/120 mg subtotal · incomplete/g) || []).length >= 3);
  assert.match(html, /Review recorded nutrition/);
  const selectedDay = html.match(/<button class="history-calendar-day selected"[\s\S]*?<\/button>/)?.[0];
  assert.ok(selectedDay);
  assert.match(selectedDay, /data-status="review"/);
  assert.match(selectedDay, /calendar-review/);
  assert.doesNotMatch(selectedDay, /calendar-check/);
  assert.match(html, /Fluid intake/);
});

test('History distinguishes confirmed food, standalone drinks, and empty dates without counting orphan links', async () => {
  const date = '2024-02-27';
  const entries = [{ ...rows[0], date }];
  const profile = { trackedNutrients: ['sodium', 'protein'], sodiumTargetMg: 2000, proteinMinG: 56, proteinMaxG: 70 };
  const drink = { id: 'water', name: 'Water', time: '10:00', amountMl: 250 };
  const dayRecords = {
    [date]: { completedAt: 'confirmed', signature: daySignature(entries, date), profile },
    '2024-02-28': { fluids: [drink] },
    '2024-02-29': { fluids: [{ ...drink, entryId: 'missing' }] },
  };
  const html = await render('HistoryView', { entries, recipesById: {}, profile, dayRecords });
  const buttons = html.match(/<button class="history-calendar-day[^"]*"[\s\S]*?<\/button>/g);
  assert.equal(buttons.length, 29);
  assert.match(buttons[26], /data-status="within"[^>]*Within recorded limits[\s\S]*calendar-check/);
  assert.match(buttons[27], /data-status="drinks"[^>]*Drinks only[^>]*aria-pressed="true"/);
  assert.match(buttons[28], /data-status="empty"[^>]*No foods logged/);
  assert.doesNotMatch(buttons[28], /calendar-(check|review|drop)|—/);
  assert.match(html, /2 days logged/);
  assert.doesNotMatch(html, /history-nutrition-card/);
  assert.match(html, /250 mL/);
});

test('History keeps saved nutrient bounds and marks even a confirmed estimate for review', async () => {
  const date = '2026-01-18';
  const entries = [{ ...rows[0], date, customFood: { ...rows[0].customFood, method: 'usda-estimate' } }];
  const profile = { trackedNutrients: ['calories', 'fiber'], sodiumTargetMg: 2000, proteinMinG: 56, proteinMaxG: 70,
    nutrientTargets: { calories: { min: 90, max: 200 }, fiber: { min: 2 } } };
  const confirmed = { completedAt: 'confirmed', signature: daySignature(entries, date), profile };
  const html = await render('HistoryView', { entries, recipesById: {}, profile, dayRecords: { [date]: confirmed } });
  assert.match(html, /data-status="review"/);
  assert.match(html, /Saved range: 90–200 kcal\/day/);
  assert.match(html, /Saved minimum: 2 g\/day/);
  assert.doesNotMatch(html, /calendar-check/);
});
