import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeDeviceReport, checkReportSize, REPORT_BYTE_LIMIT, validateDeviceReport } from './rdReport.js';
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

test('long multiday reports share duplicate conversations, preserve every word and reject invalid references', () => {
  const turns = Array.from({ length: 120 }, () => ({ role: 'user', source: 'typed', at: '2026-12-28T12:00:00Z', content: '午餐'.repeat(500) }));
  const dates = ['2026-12-28', '2026-12-29'];
  const rows = Array.from({ length: 24 }, (_, i) => ({
    date: dates[i % 2], name: 'Food ' + i, servings: 1, nutrients: { protein: 2 }, conversation: turns,
  }));
  const report = { schema: 'renalsync-device-report', version: 1, rows,
    mealReviews: Object.fromEntries(dates.map(date => [date, { Lunch: { status: 'reviewed', conversation: turns } }])) };
  const small = JSON.parse(encodeDeviceReport({ ...report, rows: rows.slice(0, 2) }));
  assert.equal(small.version, 1);
  assert.deepEqual(validateDeviceReport(small).rows[0].conversation, turns);
  const encoded = encodeDeviceReport(report);
  assert.ok(Buffer.byteLength(encoded) < REPORT_BYTE_LIMIT);
  const compact = JSON.parse(encoded);
  assert.equal(compact.version, 2);
  assert.equal(compact.conversations.length, 1);
  assert.equal(compact.mealReviews[dates[0]].Lunch.conversationIndex, 0);
  assert.equal(validateDeviceReport(compact).rows.length, 24);
  assert.deepEqual(validateDeviceReport(compact).rows.at(-1).conversation, turns);
  for (const index of [-1, 1, 0.5, '0', null]) {
    compact.rows[0].conversationIndex = index;
    assert.throws(() => validateDeviceReport(compact), /invalid conversation reference/);
  }
  compact.rows[0].conversationIndex = 0;
  compact.conversations[0][0].source = 'unexpected';
  assert.throws(() => validateDeviceReport(compact), /invalid conversation/);
});

test('report byte and row limits are identical before download and in preview', () => {
  const report = { schema: 'renalsync-device-report', version: 1, rows: [], padding: '测试' };
  report.padding += 'a'.repeat(REPORT_BYTE_LIMIT - Buffer.byteLength(JSON.stringify(report)));
  assert.doesNotThrow(() => checkReportSize(REPORT_BYTE_LIMIT));
  assert.equal(Buffer.byteLength(encodeDeviceReport(report)), REPORT_BYTE_LIMIT);
  report.padding += 'a';
  assert.throws(() => checkReportSize(REPORT_BYTE_LIMIT + 1), /5 MiB/);
  assert.throws(() => encodeDeviceReport(report), /5 MiB/);
  delete report.padding;
  const row = { date: '2026-12-28', name: 'Sample', servings: 1, nutrients: {} };
  report.rows = Array(10000).fill(row);
  assert.equal(JSON.parse(encodeDeviceReport(report)).rows.length, 10000);
  report.rows.push(row);
  assert.throws(() => encodeDeviceReport(report), /10,000/);
  assert.throws(() => validateDeviceReport(report), /10,000/);
});
