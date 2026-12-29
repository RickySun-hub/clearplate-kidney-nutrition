// Only the sizes and insertion order cover the whole journal. A date outside
// the loaded window is unknown, never an empty document or a deletion.
const dateKey = key => typeof key === 'string' && /^\d{4}-\d\d-\d\d$/.test(key)
  && Number.isFinite(Date.parse(key)) && new Date(key).toISOString().slice(0, 10) === key;
const invalid = () => { throw Error('Incomplete journal index. Reload before making changes.'); };
const frozen = new WeakSet();

// Never let an in-place edit change both versions of a comparison. Reused
// branches cost a WeakSet lookup, including for subsequent single-day edits.
export function immutableJournal(value) {
  if (value && typeof value === 'object' && !frozen.has(value)) {
    frozen.add(value);
    for (const child of Object.values(value)) immutableJournal(child);
    Object.freeze(value);
  }
  return value;
}

export function recentWeek(today) {
  if (!dateKey(today)) invalid();
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 6);
  return { start: start.toISOString().slice(0, 10), end: today };
}

export function planJournal(sizes, order, selection) {
  if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes) || !Array.isArray(order)) invalid();
  const dates = Object.keys(sizes);
  if (dates.length > 36525) invalid();
  let lastDay = '', lastFood = '', count = 0;
  for (const date of dates) {
    const size = sizes[date];
    if (!dateKey(date) || !Number.isSafeInteger(size) || size < 1 || size > 2000000) invalid();
    if (date > lastDay) lastDay = date;
  }
  for (const run of order) {
    if (!Array.isArray(run) || run.length !== 2 || typeof run[0] !== 'string' || !Object.hasOwn(sizes, run[0])
      || !Number.isSafeInteger(run[1]) || run[1] < 1 || (count += run[1]) > 100000) invalid();
    if (run[0] > lastFood) lastFood = run[0];
  }
  if (!selection) return { selected: sizes, remaining: {} };
  let include;
  if (selection.recent) {
    const { start } = recentWeek(selection.recent);
    const months = new Set([selection.recent, lastDay, lastFood].map(key => key.slice(0, 7)));
    for (const month of selection.months || []) months.add(month);
    include = date => months.has(date.slice(0, 7)) || (date >= start && date <= selection.recent);
  } else {
    const { start, end } = selection;
    if (!dateKey(start) || !dateKey(end) || end < start || Date.parse(end) - Date.parse(start) > 365 * 86400000) invalid();
    include = date => date >= start && date <= end;
  }
  const selected = {}, remaining = {};
  for (const date of dates) (include(date) ? selected : remaining)[date] = sizes[date];
  return { selected, remaining };
}

export const visibleOrder = (order, remaining) => order.filter(([date]) => !Object.hasOwn(remaining, date));

// Preserve the positions of unloaded runs, even for interleaved, backdated
// additions. The editor changes the date of an existing id, removes a row,
// or appends new ids. Dragging changes sortOrder, never the insertion index.
export function mergeEntryOrder(scope, before, after) {
  const result = [];
  const append = (date, count) => {
    if (result.at(-1)?.[0] === date) result.at(-1)[1] += count;
    else result.push([date, count]);
  };
  let i = 0, j = 0;
  for (const [date, count] of scope.order) {
    if (Object.hasOwn(scope.remaining, date)) {
      append(date, count);
      continue;
    }
    for (let n = 0; n < count; n++) {
      const old = before[i++];
      if (old?.date !== date) invalid();
      if (j < after.length && old.id === after[j].id) append(after[j++].date, 1);
    }
  }
  if (i !== before.length) invalid();
  if (j < after.length) {
    const existing = new Set(before.map(row => row.id));
    for (; j < after.length; j++) {
      if (existing.has(after[j].id)) invalid();
      append(after[j].date, 1);
    }
  }
  return result;
}
