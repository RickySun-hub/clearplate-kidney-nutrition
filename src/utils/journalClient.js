import { joinJournal, journalPatch, jsonbBytes, packJournalPatch, unpackJournalPatch } from './journalStore.js';
import { samePendingRecord } from './pendingRecord.js';

const conflict = () => Object.assign(new Error('Another device changed this record. Reload the latest version before retrying.'), { code: 'record_conflict' });
const unexpected = () => { throw Error('Cloud returned an incomplete journal. Please reload.'); };

function dayPages(sizes) {
  const pages = [];
  let current = [], bytes = 0;
  for (const [date, size] of Object.entries(sizes)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(size) || size < 1 || size > 2000000) unexpected();
    if (current.length && (current.length >= 64 || bytes + size > 1500000)) {
      pages.push(current); current = []; bytes = 0;
    }
    current.push(date); bytes += size;
  }
  if (current.length) pages.push(current);
  return pages;
}

function checkPatch(patch, record, validate) {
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
  if (record.entries.length > 100000 || dates.size > 36525) throw Error('Journal capacity reached. Download this draft before continuing.');
  validate({ profile: record.profile, entries, dayRecords, ...patch.library }, { partitioned: true });
  return wire;
}

// Keep only the owner's immutable baseline. Never cache another patient's
// journal, and check authorization and revision on every page read.
export function createJournalClient({ request, account, validate }) {
  let baseline;
  const rpc = (action, payload = {}) => request('/rest/v1/rpc/journal_action', { method: 'POST', body: { action, payload } });
  const assertOwner = id => {
    if (!id || account()?.id !== id) throw Error('Account changed. Please sign in again.');
  };
  async function load(owner, own, retry = true) {
    const actor = account()?.id;
    assertOwner(actor);
    const header = await rpc(own ? 'own' : 'read', { owner });
    assertOwner(actor);
    if (!header) {
      if (!own) throw Error('This record is no longer shared with your account.');
      baseline = undefined;
      return null;
    }
    if (header.owner_id !== owner || !header.updated_at) unexpected();
    let record;
    if (header.storageVersion === 2) {
      if (!header.sizes || !header.order || (own && !header.library)) unexpected();
      const days = {};
      for (const dates of dayPages(header.sizes)) {
        assertOwner(actor);
        const page = await rpc('days', { owner, dates, version: header.updated_at });
        assertOwner(actor);
        if (page?.conflict) {
          if (retry) return load(owner, own, false);
          throw conflict();
        }
        if (page?.owner_id !== owner || page.updated_at !== header.updated_at || !page.days
          || Object.keys(page.days).length !== dates.length || dates.some(date => !page.days[date])) unexpected();
        Object.assign(days, unpackJournalPatch(page).days);
      }
      record = joinJournal({ ...header, days, library: own ? header.library : undefined });
    } else {
      if (!header.record || header.storageVersion != null) unexpected();
      const { profile, entries, dayRecords } = header.record;
      record = own ? header.record : { profile, entries, dayRecords };
    }
    record = validate(record, { partitioned: true });
    const row = { owner_id: owner, record, updated_at: header.updated_at };
    if (own) baseline = { ...row, partitioned: header.storageVersion === 2 };
    return row;
  }

  async function save(record, version) {
    const owner = account()?.id;
    assertOwner(owner);
    if (version != null && (baseline?.owner_id !== owner || baseline.updated_at !== version)) {
      const current = await load(owner, true);
      if (current?.updated_at !== version) {
        if (current && samePendingRecord(current.record, record)) return current;
        throw conflict();
      }
    }
    const base = version && baseline?.partitioned ? baseline.record : null;
    const patch = checkPatch(journalPatch(base, record), record, validate);
    assertOwner(owner);
    const saved = await rpc('save', { owner, version, patch });
    assertOwner(owner);
    if (saved?.conflict) {
      const current = await load(owner, true);
      if (current && samePendingRecord(current.record, record)) return current;
      throw conflict();
    }
    if (saved?.owner_id !== owner || saved.storageVersion !== 2 || !saved.updated_at) unexpected();
    const row = { owner_id: owner, record, updated_at: saved.updated_at };
    baseline = { ...row, partitioned: true };
    return row;
  }
  return {
    usesDailyStorage: () => Boolean(baseline?.partitioned && baseline.owner_id === account()?.id),
    own: () => load(account()?.id, true),
    read: id => load(id, false),
    shared: () => rpc('list'),
    save,
    clear() { baseline = undefined; },
  };
}
