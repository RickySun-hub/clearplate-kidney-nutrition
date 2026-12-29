import { mergeEntryOrder } from './journalWindow.js';

// Dates are partition keys. Interleaved backdated additions must round-trip
// in insertion order, including days with no foods and explicit null records.
export function splitJournal(record) {
  const days = Object.fromEntries(Object.entries(record.dayRecords).map(([date, day]) => [date, { entries: [], day }]));
  const order = [];
  for (const entry of record.entries) {
    if (!Object.hasOwn(days, entry.date)) days[entry.date] = { entries: [] };
    days[entry.date].entries.push(entry);
    if (order.at(-1)?.[0] === entry.date) order.at(-1)[1]++;
    else order.push([entry.date, 1]);
  }
  return { profile: record.profile, order, days, library: {
    customRecipes: record.customRecipes || [], customRecipeDetails: record.customRecipeDetails || {},
  } };
}

const validDay = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0, 10) === date;
const invalid = () => { throw Error('Incomplete journal. Reload the saved record before making changes.'); };

export function joinJournal({ profile, order, days, library }) {
  if (!Array.isArray(order) || !days || typeof days !== 'object' || Array.isArray(days) || !profile) invalid();
  const entries = [], dayRecords = {}, offsets = new Map();
  for (const part of order) {
    if (!Array.isArray(part) || part.length !== 2) invalid();
    const [date, count] = part;
    const rows = days[date]?.entries;
    const index = offsets.get(date) || 0;
    if (!validDay(date) || !Array.isArray(rows) || !Number.isSafeInteger(count) || count < 1 || index + count > rows.length) invalid();
    for (let i = index; i < index + count; i++) entries.push(rows[i]);
    offsets.set(date, index + count);
  }
  for (const [date, value] of Object.entries(days)) {
    if (!validDay(date) || !Array.isArray(value?.entries) || value.entries.length !== (offsets.get(date) || 0)
      || value.entries.some(row => row?.date !== date)) invalid();
    if (Object.hasOwn(value, 'day')) dayRecords[date] = value.day;
  }
  return { profile, entries, dayRecords, ...(library && {
    customRecipes: library.customRecipes || [], customRecipeDetails: library.customRecipeDetails || {},
  }) };
}

// Short-circuit shared subtrees of immutable React records. The wire format
// treats missing and undefined object fields as the same, but keeps nulls.
function equal(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((v, i) => equal(v, right[i]));
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left).filter(k => left[k] !== undefined);
  return keys.length === Object.keys(right).filter(k => right[k] !== undefined).length
    && keys.every(k => Object.hasOwn(right, k) && equal(left[k], right[k]));
}

export function journalPatch(base, record, scope) {
  const next = splitJournal(record);
  if (!base) return next;
  const before = splitJournal(base);
  const patch = { days: {} };
  for (const key of ['profile', 'library', 'order']) {
    if (!equal(next[key], before[key])) patch[key] = next[key];
  }
  for (const date of new Set([...Object.keys(next.days), ...Object.keys(before.days)])) {
    if (!equal(next.days[date], before.days[date])) patch.days[date] = next.days[date] ?? null;
  }
  if (scope) {
    for (const date of Object.keys(patch.days)) {
      if (Object.hasOwn(scope.remaining, date)) throw Error('Load the destination date before editing it.');
    }
    if (patch.order) patch.order = mergeEntryOrder(scope, base.entries, record.entries);
  }
  return patch;
}

export function applyJournalPatch(base, patch) {
  const prior = base ? splitJournal(base) : { days: {} };
  const days = { ...prior.days, ...patch.days };
  for (const date of Object.keys(days)) if (days[date] === null) delete days[date];
  return joinJournal({ ...prior, ...patch, days });
}

// Postgres jsonb::text inserts a space after separators outside strings and
// expands scientific notation. The legacy CHECK measures UTF-8 bytes of that
// representation, not the length of the compact HTTP request.
export function jsonbBytes(serialized) {
  let bytes = new TextEncoder().encode(serialized).length;
  for (const match of serialized.matchAll(/"(?:[^"\\]|\\.)*"|[,:]|-?\d+(?:\.\d+)?e[+-]?\d+/g)) {
    const token = match[0];
    if (token.startsWith('"')) continue;
    if (token.length === 1) { bytes++; continue; }
    const mantissa = token.replace(/^-/, '').split('e')[0];
    const length = mantissa.replace('.', '').length;
    const exponent = Number(token.split('e')[1]);
    const expanded = exponent < 0 ? 2 + (-exponent - 1) + length : Math.max(length, exponent + 1);
    bytes += expanded + Number(token.startsWith('-')) - token.length;
  }
  return bytes;
}

// A voice confirmation can add up to 12 foods. Keep the full source text
// once in that day's document. Uncompressed days and drafts remain readable.
function packDay(day) {
  if (!day || day.entries.length < 2) return day;
  const groups = new Map(), sharedConversations = [];
  day.entries.forEach(({ conversation }, index) => {
    if (!Array.isArray(conversation) || !conversation.length) return;
    const key = JSON.stringify(conversation);
    if (key.length < 100) return;
    let group = groups.get(key);
    if (!group || group.indexes.length === 12) {
      group = { indexes: [], turns: conversation };
      groups.set(key, group);
    }
    group.indexes.push(index);
    if (group.indexes.length === 2) sharedConversations.push(group);
  });
  if (!sharedConversations.length) return day;
  const entries = day.entries.slice();
  for (const { indexes } of sharedConversations) {
    for (const index of indexes) {
      const { conversation, ...entry } = entries[index];
      entries[index] = entry;
    }
  }
  return { ...day, entries, sharedConversations };
}

function unpackDay(day) {
  if (!day || !Object.hasOwn(day, 'sharedConversations')) return day;
  const { sharedConversations, ...rest } = day;
  if (!Array.isArray(day.entries) || !Array.isArray(sharedConversations)
    || sharedConversations.length > day.entries.length / 2) invalid();
  const entries = day.entries.slice();
  for (const group of sharedConversations) {
    if (!Array.isArray(group?.indexes) || group.indexes.length < 2 || group.indexes.length > 12
      || !Array.isArray(group.turns) || group.turns.length > 160) invalid();
    for (const index of group.indexes) {
      if (!Number.isInteger(index) || !entries[index] || Object.hasOwn(entries[index], 'conversation')) invalid();
      entries[index] = { ...entries[index], conversation: structuredClone(group.turns) };
    }
  }
  return { ...rest, entries };
}

function mapDays(patch, transform) {
  if (!patch?.days || typeof patch.days !== 'object' || Array.isArray(patch.days)) invalid();
  return { ...patch, days: Object.fromEntries(Object.entries(patch.days).map(([date, day]) => [date, transform(day)])) };
}
export const packJournalPatch = patch => mapDays(patch, packDay);
export const unpackJournalPatch = patch => mapDays(patch, unpackDay);
