import { validConversation, conversationText } from './mealConversation.js';
import { NUTRIENTS, NUTRIENT_KEYS, validNutrientValue } from './nutrientCatalog.js';
export const REPORT_BYTE_LIMIT = 5 * 1024 * 1024;
export const REPORT_ROW_LIMIT = 10000;
const sizeError = 'JSON reports can contain up to 5 MiB. Choose a shorter date range or exclude conversations.';
const rowError = 'JSON reports can contain up to 10,000 items. Choose a shorter date range.';
const encoder = new TextEncoder();
export function checkReportSize(bytes) {
  if (bytes > REPORT_BYTE_LIMIT) throw new Error(sizeError);
}

// Ordinary reports stay v1. Avoid expanding a shared conversation once per
// food and meal review in a long report, while preserving the original text.
export function encodeDeviceReport(report) {
  if (report.rows.length > REPORT_ROW_LIMIT) throw new Error(rowError);
  const conversations = [], indices = new Map();
  let expanded = 0, unique = 0;
  function reference(record) {
    if (record.conversation === undefined) return record;
    const { conversation, ...fields } = record;
    const key = JSON.stringify(conversation);
    const bytes = encoder.encode(key).length;
    expanded += bytes;
    if (!indices.has(key)) {
      unique += bytes;
      checkReportSize(unique);
      indices.set(key, conversations.length);
      conversations.push(conversation);
    }
    return { ...fields, conversationIndex: indices.get(key) };
  }
  const rows = report.rows.map(reference);
  const mealReviews = Object.fromEntries(Object.entries(report.mealReviews ?? {}).map(([date, meals]) =>
    [date, Object.fromEntries(Object.entries(meals).map(([meal, review]) => [meal, reference(review)]))]));
  if (expanded <= REPORT_BYTE_LIMIT) {
    const json = JSON.stringify(report);
    if (encoder.encode(json).length <= REPORT_BYTE_LIMIT) {
      validateDeviceReport(report);
      return json;
    }
  }
  const compact = { ...report, version: 2, rows, mealReviews, conversations };
  const json = JSON.stringify(compact);
  checkReportSize(encoder.encode(json).length);
  validateDeviceReport(compact);
  return json;
}

export function validateDeviceReport(value) {
  if (!['renalsync-device-report', 'clearplate-device-report'].includes(value?.schema) || ![1, 2].includes(value.version) || !Array.isArray(value.rows))
    throw new Error('Choose a Nepholio version 1 or 2 device report.');
  if (value.rows.length > REPORT_ROW_LIMIT) throw new Error(rowError);
  if (value.version === 2 && (!Array.isArray(value.conversations) || !value.conversations.every(validConversation)))
    throw new Error('Report contains an invalid conversation.');
  function readConversation(record) {
    if (value.version === 1) {
      if (record.conversation !== undefined && !validConversation(record.conversation)) throw new Error('Report contains an invalid conversation.');
      return record.conversation || [];
    }
    const index = record?.conversationIndex;
    if (record?.conversation !== undefined || (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= value.conversations.length)))
      throw new Error('Report contains an invalid conversation reference.');
    return index === undefined ? [] : value.conversations[index];
  }
  if (value.version === 2) {
    for (const reviews of Object.values(value.mealReviews ?? {})) {
      for (const review of Object.values(reviews ?? {})) readConversation(review);
    }
  }
  if (value.nutrientUnits) {
    // Older reports listed the full unit table even for a partial selection.
    const columns = Object.keys(value.nutrientUnits);
    const selected = value.selectedNutrients;
    const exactSelection = Array.isArray(selected) && columns.length === selected.length
      && columns.every(key => selected.includes(key));
    if ((!exactSelection && columns.length !== NUTRIENTS.length)
      || columns.some(key => !NUTRIENT_KEYS.includes(key) || value.nutrientUnits[key] !== NUTRIENTS.find(n => n.key === key).unit))
      throw new Error('Report nutrient units do not match this report format.');
  }
  const rows = value.rows.map((row) => {
    if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !validNutrientValue(row.servings) || Number(row.servings) <= 0 || typeof row.name !== 'string' || row.name.length > 500 || !row.nutrients || typeof row.nutrients !== 'object') throw new Error('Report contains an invalid food record.');
    const parsedDate = new Date(`${row.date}T12:00:00Z`);
    if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== row.date) throw new Error('Report contains an invalid calendar date.');
    const nutrients = {};
    for (const key of NUTRIENT_KEYS) {
      const amount = row.nutrients[key];
      if (amount !== null && amount !== undefined && !validNutrientValue(amount)) throw new Error('Report contains an invalid nutrient amount.');
      nutrients[key] = amount === null || amount === undefined ? null : Number(amount);
    }
    const text = (key) => typeof row[key] === 'string' ? row[key].slice(0, 500) : null;
    return { date: row.date, time: text('time'), name: row.name, servings: Number(row.servings), meal: text('meal'), source: text('source'), recordedAt: text('recordedAt'), confirmedAt:text('confirmedAt'), inputMethod:text('inputMethod'), conversation: readConversation(row), nutrients };
  });
  return { rows };
}

export function createDeviceReport({ start, end, selected, rows, coverage, daily, includeWords = false }) {
  const columns = NUTRIENTS.filter(n => selected.includes(n.key));
  const project = source => Object.fromEntries(columns.map(({ key }) => [key, source[key] ?? null]));
  return {
    schema: 'renalsync-device-report', version: 1, exportedAt: new Date().toISOString(), range: { start, end },
    nutrientUnits: Object.fromEntries(columns.map(n => [n.key, n.unit])),
    selectedNutrients: columns.map(n => n.key),
    rows: rows.map(row => {
      const { date, time, meal, name, servings, source, grams, sourceBasis, fdcId, sourceUrl, recordedAt, inputMethod, confirmedAt } = row;
      return { date, time, meal, name, servings, source, grams, sourceBasis, fdcId, sourceUrl, recordedAt, inputMethod, confirmedAt,
        nutrients: project(row.nutrients), ...(includeWords ? { conversation: row.conversation || [] } : {}) };
    }),
    totals: project(coverage),
    mealReviews: Object.fromEntries(daily.map(day => [day.date, Object.fromEntries(
      Object.entries(day.reviews || {}).map(([meal, review]) => [meal, {
        status: review.status, reviewedAt: review.reviewedAt, ...(includeWords ? { conversation: review.conversation || [] } : {}),
      }])
    )])),
    days: daily.map(({ date, confirmedComplete, targetSource }) => ({ date, confirmedComplete, targetSource })),
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  const prefix = /^[=+@\-\t\r]/.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

export function reportCsv(report) {
  const columns = NUTRIENTS.filter(n => report.selectedNutrients.includes(n.key));
  const words = report.rows.some(row => row.conversation);
  const header = ['Date', 'Meal time', 'Meal', 'Food', 'Servings', 'Source', 'Entry timestamp', 'Recorded grams', 'Source basis',
    ...(words ? ['Patient original words'] : []), 'Input method', 'Confirmed at', ...columns.map(n => n.label + ' (' + n.unit + ')')];
  const rows = report.rows.map(r => [r.date, r.time || 'Unknown', r.meal, r.name, r.servings, r.source, r.recordedAt || 'Not recorded',
    r.grams ?? 'Unknown', r.sourceBasis || 'Unknown', ...(words ? [conversationText(r.conversation || [])] : []),
    r.inputMethod, r.confirmedAt || '', ...columns.map(n => r.nutrients[n.key] ?? 'Unknown')]);
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
}
