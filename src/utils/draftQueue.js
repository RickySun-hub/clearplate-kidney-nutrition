import { applyJournalPatch, journalPatch, packJournalPatch, unpackJournalPatch } from './journalStore.js';
import { samePendingRecord, replayAdditions } from './pendingRecord.js';

function deviceStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

// One immutable receipt per operation. No shared index that another tab can
// overwrite. The original single-key format remains discoverable on sign-in.
export function createDraftQueue(owner, storage = deviceStorage()) {
  const prefix = 'renalsync-pending:' + owner;
  const belongsToOwner = key => key === prefix || key?.startsWith(prefix + ':');
  let warning = '';
  function stage(base, record, version, intent, scope) {
    const key = prefix + ':' + crypto.randomUUID();
    const data = { version, intent, role: record.profile.accountRole, createdAt: Date.now(),
      patch: packJournalPatch(journalPatch(version == null ? null : base, record, scope)) };
    const serialized = JSON.stringify(data);
    let durable = false;
    try {
      storage.setItem(key, serialized);
      durable = storage.getItem(key) === serialized;
    } catch { /* The UI must keep the draft and warn before leaving. */ }
    return { ...data, key, serialized, durable };
  }
  function list() {
    const receipts = [];
    warning = '';
    try {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!belongsToOwner(key)) continue;
        const serialized = storage.getItem(key);
        if (serialized == null) continue;
        try {
          const data = JSON.parse(serialized);
          if (!data?.record && !data?.patch?.days) throw Error();
          receipts.push({ ...data, key, serialized, durable: true });
        } catch { warning = 'A saved draft could not be read. It has been left on this device.'; }
      }
    } catch { warning = 'Device storage is unavailable. Keep this tab open until changes are saved.'; }
    return receipts.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }
  function clear(receipt) {
    if (!belongsToOwner(receipt.key)) return false;
    if (!receipt.durable) return true;
    try {
      const current = storage.getItem(receipt.key);
      if (current == null) return true;
      if (current !== receipt.serialized) return false;
      storage.removeItem(receipt.key);
      return storage.getItem(receipt.key) == null;
    } catch { return false; }
  }
  return { stage, list, clear, belongsToOwner, get warning() { return warning; } };
}

// A day-only update never reorders unseen entries. More complex receipts
// still require the full ordered base before recovery.
export function dayOnlyDraft(draft) {
  const patch = draft?.patch;
  return Boolean(!draft?.record && !draft?.intent && patch?.days &&
    Object.keys(patch).every(key => key === 'days') &&
    Object.keys(patch.days).length && Object.keys(patch.days).every(date => /^\d{4}-\d\d-\d\d$/.test(date)));
}

export function resolveDraft(draft, latest, version) {
  const unchanged = draft.version === version;
  const patch = draft.patch ? unpackJournalPatch(draft.patch) : undefined;
  if (unchanged) return draft.record || applyJournalPatch(latest, patch);
  if (!latest) return null;
  if (draft.intent) {
    const record = draft.record || {
      profile: { accountRole: draft.role },
      entries: Object.values(patch.days).flatMap(day => day?.entries || []),
      dayRecords: Object.fromEntries(Object.entries(patch.days).map(([date, value]) => [date, value?.day])),
    };
    return replayAdditions({ record, intent: draft.intent }, latest);
  }
  // A response may have been lost after a successful write. An identical
  // result is a no-op. Never overlay an edit on a different cloud revision.
  try {
    const attempt = draft.record || applyJournalPatch(latest, patch);
    return samePendingRecord(attempt, latest) ? latest : null;
  } catch { return null; }
}
