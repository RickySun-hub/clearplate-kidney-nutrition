import { splitJournal, joinJournal, journalPatch, jsonbBytes, packJournalPatch, unpackJournalPatch } from './journalStore.js';
import { immutableJournal, planJournal, visibleOrder } from './journalWindow.js';
import { samePendingRecord } from './pendingRecord.js';

const conflict = () => Object.assign(new Error('Another device changed this record. Reload the latest version before retrying.'), { code: 'record_conflict' });
const unexpected = () => { throw Error('Cloud returned an incomplete journal. Please reload.'); };

function dayPages(sizes) {
  const pages = [];
  let current = [], bytes = 0;
  for (const [date, size] of Object.entries(sizes)) {
    if (current.length && (current.length >= 64 || bytes + size > 1500000)) {
      pages.push(current); current = []; bytes = 0;
    }
    current.push(date); bytes += size;
  }
  if (current.length) pages.push(current);
  return pages;
}

function checkPatch(patch, record, validate, scope) {
  const wire = packJournalPatch(patch);
  const entries = [], dayRecords = {};
  for (const [date, day] of Object.entries(patch.days)) {
    if (day === null) continue;
    if (jsonbBytes(JSON.stringify(wire.days[date])) > 2000000) throw Error('One day is too large to sync. Download your draft before editing it.');
    for (const entry of day.entries) entries.push(entry);
    if (Object.hasOwn(day, 'day')) dayRecords[date] = day.day;
  }
  if (patch.library && jsonbBytes(JSON.stringify(patch.library)) > 5000000) throw Error('The private recipe library is too large. Download your draft before editing it.');
  const header = { profile: record.profile, storageVersion: 2, entries: [], dayRecords: {} };
  if (jsonbBytes(JSON.stringify(header)) > 2000000) throw Error('The profile is too large to save. Download your draft before editing it.');
  const dates = new Set(Object.keys(record.dayRecords));
  for (const entry of record.entries) dates.add(entry.date);
  const count = scope ? (patch.order || scope.order).reduce((sum, run) => sum + run[1], 0) : record.entries.length;
  if (count > 100000 || dates.size + (scope ? Object.keys(scope.remaining).length : 0) > 36525) throw Error('Journal capacity reached. Download this draft before continuing.');
  validate({ profile: record.profile, entries, dayRecords, ...patch.library }, { partitioned: true });
  return wire;
}

// Keep only the owner's immutable baseline. Never cache another patient's
// journal, and check authorization and revision on every page read.
export function createJournalClient({ request, account, validate }) {
  let baseline;
  let generation = 0;
  const rpc = async (action, payload = {}) => {
    const stamp = generation;
    const result = await request('/rest/v1/rpc/journal_action', { method: 'POST', body: { action, payload } });
    if (stamp !== generation) throw Error('Account changed. Please sign in again.');
    return result;
  };
  const assertOwner = id => {
    if (!id || account()?.id !== id) throw Error('Account changed. Please sign in again.');
  };
  async function readDays(actor, owner, version, sizes) {
    const days = {};
    for (const dates of dayPages(sizes)) {
      assertOwner(actor);
      const page = await rpc('days', { owner, dates, version });
      assertOwner(actor);
      if (page?.conflict) throw conflict();
      if (page?.owner_id !== owner || page.updated_at !== version || !page.days
        || Object.keys(page.days).length !== dates.length || dates.some(date => !page.days[date])) unexpected();
      Object.assign(days, unpackJournalPatch(page).days);
    }
    return days;
  }

  function remember(owner_id, updated_at, record, partitioned, scope, preview = false) {
    const row = { owner_id, updated_at, record: immutableJournal(record) };
    if (scope && Object.keys(scope.remaining).length) row.scope = immutableJournal(scope);
    const next = { ...row, partitioned };
    if (!preview) baseline = next;
    else {
      const before = baseline, stamp = generation;
      // The user can open another editor or save while the read is in flight.
      // A preview cannot become the save baseline until the caller accepts it.
      row.accept = () => {
        assertOwner(owner_id);
        if (stamp !== generation || baseline !== before) throw conflict();
        baseline = next;
        return () => { if (baseline === next && stamp === generation) baseline = before; };
      };
    }
    return row;
  }

  async function load(owner, own, selection, retry = true, preview = false) {
    const actor = account()?.id;
    assertOwner(actor);
    const header = await rpc(own ? 'own' : 'read', { owner });
    assertOwner(actor);
    if (!header) {
      if (!own) throw Error('This record is no longer shared with your account.');
      if (!preview) baseline = undefined;
      return null;
    }
    if (header.owner_id !== owner || !header.updated_at) unexpected();
    let record, scope;
    if (header.storageVersion === 2) {
      if (own && !header.library) unexpected();
      const { selected, remaining } = planJournal(header.sizes, header.order, selection);
      let days;
      try {
        days = await readDays(actor, owner, header.updated_at, selected);
      } catch (error) {
        if (error.code === 'record_conflict' && retry) return load(owner, own, selection, false, preview);
        throw error;
      }
      assertOwner(actor);
      record = joinJournal({ profile: header.profile, days, order: visibleOrder(header.order, remaining),
        library: own ? header.library : undefined });
      if (own) scope = { remaining, order: header.order };
    } else {
      if (!header.record || header.storageVersion != null) unexpected();
      const { profile, entries, dayRecords } = header.record;
      record = own ? header.record : { profile, entries, dayRecords };
    }
    record = validate(record, { partitioned: true });
    if (own) return remember(owner, header.updated_at, record, header.storageVersion === 2, scope, preview);
    return { owner_id: owner, updated_at: header.updated_at, record };
  }

  // Enlarge only this owner's loaded window, using the exact same revision.
  // Nothing is published until every requested day has arrived and validated.
  async function expand(months, version, scope) {
    const previous = baseline;
    const owner = account()?.id;
    assertOwner(owner);
    if (!scope || previous?.scope !== scope || previous.owner_id !== owner || previous.updated_at !== version) throw conflict();
    const selected = {}, remaining = {};
    for (const [date, size] of Object.entries(scope.remaining)) {
      (months.has(date.slice(0, 7)) ? selected : remaining)[date] = size;
    }
    const more = await readDays(owner, owner, version, selected);
    if (previous !== baseline) throw conflict();
    const prior = splitJournal(previous.record);
    const record = joinJournal({ ...prior, days: { ...prior.days, ...more }, order: visibleOrder(scope.order, remaining) });
    return remember(owner, version, validate(record, { partitioned: true }), true, { remaining, order: scope.order });
  }

  async function save(record, version, scope) {
    const owner = account()?.id;
    assertOwner(owner);
    if (version != null && (baseline?.owner_id !== owner || baseline.updated_at !== version)) {
      const current = await load(owner, true);
      if (current?.updated_at !== version) {
        if (current && samePendingRecord(current.record, record)) return current;
        throw conflict();
      }
    }
    // A stale editor must never diff a partial view against a complete snapshot.
    if (scope !== baseline?.scope) throw conflict();
    const base = version && baseline?.partitioned ? baseline.record : null;
    const patch = checkPatch(journalPatch(base, record, scope), record, validate, scope);
    immutableJournal(record);
    assertOwner(owner);
    const saved = await rpc('save', { owner, version, patch });
    assertOwner(owner);
    if (saved?.conflict) {
      const current = await load(owner, true, undefined, true, true);
      if (current && samePendingRecord(current.record, record)) {
        current.accept();
        return current;
      }
      throw Object.assign(conflict(), { latest: current });
    }
    if (saved?.owner_id !== owner || saved.storageVersion !== 2 || !saved.updated_at) unexpected();
    return remember(owner, saved.updated_at, record, true,
      scope && { remaining: scope.remaining, order: patch.order || scope.order });
  }
  return {
    usesDailyStorage: () => Boolean(baseline?.partitioned && baseline.owner_id === account()?.id),
    own: (selection, preview = false) => load(account()?.id, true, selection, true, preview),
    read: (id, selection) => load(id, false, selection),
    shared: () => rpc('list'),
    expand,
    save,
    clear() { generation++; baseline = undefined; },
  };
}
