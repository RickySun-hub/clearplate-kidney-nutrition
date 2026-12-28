import { nextSortOrder } from './meals.js';
import { validateFluidRecords } from './fluids.js';
import { profileForStorage } from './profile.js';

// Compare persisted JSON, not React object identity. Legacy drafts may omit
// collections added later, and profile drafts use empty strings for nulls.
export function samePendingRecord(left, right) {
  const normalize = record => ({profile:profileForStorage(record.profile),entries:record.entries || [],dayRecords:record.dayRecords || {},customRecipes:record.customRecipes || [],customRecipeDetails:record.customRecipeDetails || {}});
  return equalJson(normalize(left), normalize(right));
}

function equalJson(left, right) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

// Only new, unlinked rows may be replayed onto a newer snapshot. Never infer
// additions from a diff against the latest cloud data (it may contain deletions).
export function appendIntent(entries, days, record) {
  if (record.entries !== entries && record.dayRecords === days &&
      record.entries.length > entries.length && entries.every((row, i) => record.entries[i] === row)) {
    const ids = record.entries.slice(entries.length).map(row => row.id);
    if (ids.every(id => id && !entries.some(row => row.id === id)) && new Set(ids).size === ids.length)
      return { kind: 'food', ids };
  }
  if (record.entries !== entries || record.dayRecords === days) return;
  const changed = Object.keys(record.dayRecords).filter(date => record.dayRecords[date] !== days[date]);
  if (changed.length !== 1) return;
  const date = changed[0];
  const before = days[date]?.fluids || [];
  const after = record.dayRecords[date]?.fluids || [];
  const drink = after.at(-1);
  if (drink?.id && !drink.entryId && after.length === before.length + 1 &&
      before.every((row, i) => row === after[i] && row.id !== drink.id))
    return { kind: 'drink', date, id: drink.id };
}

export function replayAdditions(draft, latest) {
  const intent = draft.intent;
  if (!latest || !intent || latest.profile.accountRole !== draft.record.profile.accountRole) return null;
  if (intent.kind === 'food') {
    const entries = [...latest.entries];
    for (const id of intent.ids) {
      const row = draft.record.entries.find(item => item.id === id);
      if (!row || row.source !== 'custom' || !row.customFood) return null;
      const existing = entries.find(item => item.id === id);
      if (existing) {
        if (!equalJson(existing, { ...row, sortOrder: existing.sortOrder })) return null;
      } else {
        entries.push({ ...row, sortOrder: nextSortOrder(entries, row.date, row.meal) });
      }
    }
    return entries.length === latest.entries.length ? latest : { ...latest, entries };
  }
  if (intent.kind === 'drink') {
    const { date, id } = intent;
    const drink = draft.record.dayRecords[date]?.fluids?.find(row => row.id === id);
    if (!drink || drink.entryId) return null;
    const day = latest.dayRecords[date] || {};
    const existing = day.fluids?.find(row => row.id === id);
    if (existing) return equalJson(existing, drink) ? latest : null;
    const fluids = [...(day.fluids || []), drink];
    if (!validateFluidRecords(fluids)) return null;
    return { ...latest, dayRecords: { ...latest.dayRecords,
      [date]: { ...day, fluids, completedAt: null, signature: null } } };
  }
  return null;
}
