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

// Only a single unchanged, existing food may receive an in-place edit on a
// newer revision. Preserve every other row, day, profile and library field.
export function rebaseFoodEdit(base, next, latest) {
  if (!latest || base.entries.length !== next.entries.length ||
      !equalJson(base.profile, latest.profile) || !equalJson(base.profile, next.profile) ||
      !equalJson(base.dayRecords, next.dayRecords)) return null;
  for (const key of ['customRecipes', 'customRecipeDetails']) {
    if (!equalJson(base[key], next[key]) || !equalJson(base[key], latest[key])) return null;
  }
  let replacement, original;
  for (let i = 0; i < base.entries.length; i++) {
    const before = base.entries[i], after = next.entries[i];
    if (before === after || equalJson(before, after)) continue;
    if (original || !before.id || before.id !== after.id || before.date !== after.date ||
        before.sortOrder !== after.sortOrder || before.meal !== after.meal) return null;
    original = before;
    replacement = after;
  }
  if (!original || base.entries.filter(entry => entry.id === original.id).length !== 1) return null;
  const matches = latest.entries.filter(entry => entry.id === original.id);
  if (matches.length !== 1) return null;
  if (equalJson(matches[0], replacement)) return latest;
  if (!equalJson(matches[0], original)) return null;
  const linked = record => (record.dayRecords[original.date]?.fluids || []).filter(drink => drink.entryId === original.id);
  if (!equalJson(linked(base), linked(latest))) return null;
  return { ...latest, entries: latest.entries.map(entry => entry === matches[0] ? replacement : entry) };
}
