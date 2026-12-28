import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDeviceReport } from './rdReport.js';
test('device report validation rejects unsupported schemas and negative nutrients', () => {
  assert.throws(() => validateDeviceReport({ schema: 'other', version: 1, rows: [] }));
  assert.throws(() => validateDeviceReport({ schema: 'clearplate-device-report', version: 1, rows: [{ date: '2026-10-04', name: 'Food', servings: 1, nutrients: { iron: -1 } }] }));
});
test('device report preserves null and plain text without accepting external totals', () => {
  const result = validateDeviceReport({ schema: 'clearplate-device-report', version: 1, totals: { iron: 999 }, rows: [{ date: '2026-10-04', name: '<script>text</script>', servings: 1, nutrients: { iron: 0 } }] });
  assert.equal(result.rows[0].nutrients.iron, 0);
  assert.equal(result.rows[0].nutrients.vitaminD, null);
  assert.equal(result.totals, undefined);
});

test('device report rejects impossible dates and incompatible declared units', () => {
  const row = { date: '2026-02-30', name: 'Food', servings: 1, nutrients: {} };
  assert.throws(() => validateDeviceReport({ schema: 'clearplate-device-report', version: 1, rows: [row] }));
  assert.throws(() => validateDeviceReport({ schema: 'clearplate-device-report', version: 1, rows: [], nutrientUnits: { vitaminA: 'IU' } }));
});

test('Nepholio imports new and legacy reports after rebranding', () => {
  const row = { date: '2026-10-07', name: 'Meal', servings: 1, nutrients: { protein: 12 } };
  for (const schema of ['renalsync-device-report', 'clearplate-device-report']) {
    assert.equal(validateDeviceReport({ schema, version: 1, rows: [row] }).rows[0].nutrients.protein, 12);
  }
});

test('both export formats honor the selected nutrients and omit conversations by default', async () => {
  const { createDeviceReport, reportCsv } = await import('./rdReport.js');
  const conversation = [{ role: 'user', content: 'Personal message' }];
  const options = { start: '2026-10-04', end: '2026-10-04', selected: ['calories'],
    rows: [{ date: '2026-10-04', name: 'Food', servings: 1, conversation, sodiumFromAddedSalt: 102,
      nutrients: { calories: 210, sodium: 401, iron: 9 } }],
    coverage: { calories: { total: 210 }, sodium: { total: 401 } },
    daily: [{ date: '2026-10-04', confirmedComplete: true, reviews: { Lunch: { status: 'reviewed', conversation } } }],
  };
  const report = createDeviceReport(options);
  assert.deepEqual(report.rows[0].nutrients, { calories: 210 });
  assert.deepEqual(Object.keys(report.nutrientUnits), ['calories']);
  assert.deepEqual(Object.keys(report.totals), ['calories']);
  assert.equal(validateDeviceReport(report).rows[0].nutrients.sodium, null);
  assert.doesNotMatch(JSON.stringify(report) + reportCsv(report), /sodium|iron|Personal message|Patient original words/i);
  assert.throws(() => validateDeviceReport({ ...report, nutrientUnits: { calories: 'g' } }));
  assert.throws(() => validateDeviceReport({ ...report, selectedNutrients: ['sodium'] }));
  const words = createDeviceReport({ ...options, includeWords: true });
  assert.match(reportCsv(words), /Personal message/);
  assert.equal(words.mealReviews['2026-10-04'].Lunch.conversation[0].content, 'Personal message');
  assert.deepEqual(createDeviceReport({ ...options, selected: [] }).rows[0].nutrients, {});
});
