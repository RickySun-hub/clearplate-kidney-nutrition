import { useEffect, useRef, useState } from 'react';
import { localDateKey } from '../utils/nutrition.js';
import { immutableJournal } from '../utils/journalWindow.js';
import { defaultProfile } from '../data/defaultProfile.js';
import { createDraftQueue, dayOnlyDraft, resolveDraft } from '../utils/draftQueue.js';
import { normalizeEntryOrder } from '../utils/meals.js';
import { appendIntent, rebaseFoodEdit, replayAdditions, samePendingRecord } from '../utils/pendingRecord.js';
import { normalizeProfileDraft } from '../utils/profile.js';
import { normalizeConfirmedDays } from '../utils/recording.js';

function openRecord(source, defaultRole) {
  const original = source?.entries || [];
  const entries = normalizeEntryOrder(original);
  const profile = normalizeProfileDraft(source?.profile || defaultProfile);
  if (defaultRole && !profile.accountRole) profile.accountRole = defaultRole;
  return immutableJournal({ profile, entries, dayRecords: normalizeConfirmedDays(original, entries, source?.dayRecords),
    customRecipes: source?.customRecipes || [], customRecipeDetails: source?.customRecipeDetails || {} });
}

function journalWindow(account, receipts = []) {
  if (!receipts.every(dayOnlyDraft)) return undefined;
  const months = new Set(account.months);
  if (account.scope) {
    for (const entry of account.record.entries) months.add(entry.date.slice(0, 7));
    for (const date of Object.keys(account.record.dayRecords)) months.add(date.slice(0, 7));
  }
  for (const draft of receipts) {
    for (const date of Object.keys(draft.patch.days)) months.add(date.slice(0, 7));
  }
  return { recent: localDateKey(), months };
}

export function useJournalSync({ onReset, onReady, onNotice, defaultRole, editors, editorOpen }) {
  const active = useRef(null);
  const sessionEpoch = useRef(0);
  // A cross-tab logout must hide private UI immediately, even if local storage
  // has failed. A volatile draft can be resumed by its owner in this tab only.
  const volatile = useRef(new Map());
  const [record, setRecord] = useState(() => openRecord());
  const [careSession, setCareSession] = useState(null);
  const [cloudReady, setReady] = useState(false);
  const [cloudLoadError, setLoadError] = useState('');
  const [syncStatus, setStatus] = useState('');
  const [storageError, setError] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [incoming, setIncoming] = useState(null);
  const [recovering, setRecovering] = useState(false);
  const target = active.current;
  const pending = drafts[0];
  const isCurrent = () => target === active.current;

  function refreshDrafts(account, first) {
    const receipts = account.queue.list();
    const local = first || volatile.current.get(account.owner);
    const list = local ? [local, ...receipts.filter(item => item.key !== local.key)] : receipts;
    setDrafts(list);
    if (account.queue.warning) setError(account.queue.warning);
    return list;
  }

  function release(account, draft) {
    if (volatile.current.get(account.owner)?.key === draft.key) volatile.current.delete(account.owner);
    if (!account.queue.clear(draft)) setError('The device copy could not be removed. Check your browser storage before leaving a shared device.');
  }

  useEffect(() => {
    if (!target || !cloudReady) return;
    let channel;
    const receive = event => {
      if (!isCurrent() || event.data === target.version || typeof event.data !== 'string') return;
      void readIncoming();
    };
    if (!target.session.localPreview && typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel('nepholio-journal:' + target.owner);
        channel.onmessage = receive;
        target.channel = channel;
      } catch { /* Storage events provide the fallback. */ }
    }
    const changed = event => {
      if (target !== active.current || target.busy || (event.key !== null && !target.queue.belongsToOwner(event.key))) return;
      refreshDrafts(target);
      if (!channel && event.newValue === null && !target.session.localPreview) void readIncoming();
    };
    const reconnect = () => { if (isCurrent() && target.refreshFailed) void readIncoming(); };
    window.addEventListener('online', reconnect);
    window.addEventListener('focus', reconnect);
    window.addEventListener('storage', changed);
    return () => {
      channel?.close();
      target.channel = null;
      window.removeEventListener('storage', changed);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('focus', reconnect);
    };
  }, [target, cloudReady]);

  function publish(account, version) {
    // No food, patient name or other journal data leaves this tab.
    try { account.channel?.postMessage(version); } catch { /* A closing tab cannot receive. */ }
  }

  async function readIncoming() {
    if (!target || !isCurrent()) return;
    const request = ++target.refreshId;
    target.refreshFailed = false;
    try {
      const scope = target.scope;
      const row = await target.session.client.own(journalWindow(target), true);
      if (!isCurrent() || request !== target.refreshId) return;
      if (scope !== target.scope) return readIncoming();
      if (!row || (row.owner_id && row.owner_id !== target.owner)) throw Error();
      if (row.updated_at === target.version) { setIncoming(null); return; }
      setIncoming({ row, record: openRecord(row.record, target.defaultRole), request, scope });
    } catch {
      if (!isCurrent() || request !== target.refreshId) return;
      target.refreshFailed = true;
      setIncoming({ failed: true });
    }
  }

  // Refresh an idle view in place. An editor keeps its original baseline until
  // the user saves or closes it. A preview never replaces a pending receipt.
  useEffect(() => {
    if (!incoming?.row || !target || !isCurrent() || target.busy || pending || editorOpen || editors.hasChanges()) return;
    if (incoming.request !== target.refreshId) return;
    if (incoming.scope !== target.scope) { void readIncoming(); return; }
    try {
      incoming.row.accept?.();
      target.version = incoming.row.updated_at;
      target.scope = incoming.row.scope;
      target.record = incoming.record;
      setRecord(incoming.record);
      setIncoming(null);
      setStatus('Updated from another tab.');
    } catch {
      void readIncoming();
    }
  }, [incoming, target, editorOpen, pending, record, editors]);

  useEffect(() => {
    const leaving = event => {
      if (volatile.current.size || active.current?.busy && !active.current.inFlight?.durable) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
  }, []);

  function present(account, row) {
    const next = openRecord(row?.record, account.defaultRole);
    account.scope = row?.scope;
    account.record = next;
    account.version = row?.updated_at ?? null;
    setRecord(next);
    setReady(true);
    setStatus(account.session.localPreview ? 'Saved on this device for preview.' : 'Your changes save automatically.');
    for (const receipt of account.queue.list()) {
      try {
        if (row && (!row.scope || dayOnlyDraft(receipt)) && resolveDraft(receipt, next, account.version) === next) release(account, receipt);
      } catch { /* Keep malformed or conflicting input available for download. */ }
    }
    const initial = refreshDrafts(account);
    account.initialDrafts = new Set(initial.map(receipt => receipt.key));
    if (initial.length) setStatus('Unsynced changes need review.');
    onReady(next.profile);
  }

  async function connectSession(session, force = false) {
    const previous = active.current;
    if (session && previous?.owner === session.account.id && !force && !previous.failed) {
      // Token renewal changes credentials, not the journal revision or editors.
      previous.session = session;
      setCareSession(session);
      return;
    }
    if (force && previous?.busy) { setError('Wait for the current save to finish before refreshing.'); return; }
    const epoch = ++sessionEpoch.current;
    const account = session ? {
      epoch, session, months: new Set(), refreshId: 0, owner: session.account.id, queue: createDraftQueue(session.account.id), defaultRole: defaultRole(),
    } : null;
    active.current = account;
    setIncoming(null); setCareSession(session); setRecord(openRecord()); setReady(false);
    setLoadError(''); setError(''); setDrafts([]); setRecovering(false);
    onReset(session);
    if (!account) { setStatus(''); return; }
    setStatus(session.localPreview ? 'Opening the local preview…' : 'Loading your private cloud record…');
    try {
      const receipts = account.queue.list();
      if (volatile.current.has(account.owner)) receipts.push(volatile.current.get(account.owner));
      const row = await session.client.own(force ? undefined : journalWindow(account, receipts));
      if (active.current === account) present(account, row);
    } catch (error) {
      if (active.current !== account) return;
      account.failed = true;
      const message = error.message || 'Your record could not be loaded. Please try again.';
      setLoadError(message); setStatus(message);
    }
  }

  // Only the explicit "usual foods" voice request needs insertion history
  // beyond this window. A read projection must not replace the edit baseline.
  async function usualEntries() {
    if (!target || !isCurrent()) throw Error('Sign in to review prior foods.');
    if (!target.scope) return target.record.entries;
    const version = target.version;
    const row = await target.session.client.read(target.owner);
    if (!isCurrent() || row?.updated_at !== version || target.version !== version) {
      throw Error('Your record changed. Refresh before reviewing prior foods.');
    }
    return row.record.entries;
  }

  function needsMonth(date) {
    if (!target?.scope) return false;
    const month = date.slice(0, 7);
    return Object.keys(target.scope.remaining).some(key => key.startsWith(month));
  }

  // Resolve backdated edits against the actual destination, including foods
  // and linked drinks that weren't needed to render the initial dashboard.
  async function withDates(dates, operation) {
    if (!target || !isCurrent() || target.busy || target.record !== record) return false;
    if (!dates.some(needsMonth)) return operation(record, persist);
    const months = new Set(dates.map(date => date.slice(0, 7)));
    target.busy = true;
    let base;
    try {
      const row = await target.session.client.expandJournal(months, target.version, target.scope);
      if (!isCurrent()) return false;
      base = openRecord(row.record, target.defaultRole);
      target.record = base;
      for (const month of months) target.months.add(month);
      target.scope = row.scope;
      setRecord(base);
      setError('');
    } catch (error) {
      if (isCurrent()) setError(error.message || 'Could not load that month. Please try again.');
      return false;
    } finally { target.busy = false; }
    return operation(base, (profile, entries, days = base.dayRecords) => commit(base, profile, entries, days, base));
  }

  function persist(profile, entries, dayRecords = record.dayRecords, library = record) {
    return commit(record, profile, entries, dayRecords, library);
  }

  async function saveChange(base, next, intent) {
    const client = target.session.client;
    // Prefer the already validated window. If the signal raced this save,
    // use the server's conflict snapshot instead. Never retry in a loop.
    let latest = incoming?.request === target.refreshId && incoming.scope === target.scope && incoming.row;
    if (!latest) {
      try {
        const saved = await client.save(next, target.version, target.scope);
        return { ...saved, record: next };
      } catch (conflict) {
        if (!isCurrent() || conflict.code !== 'record_conflict' || !conflict.latest) throw conflict;
        latest = conflict.latest;
      }
    }
    const current = openRecord(latest.record, target.defaultRole);
    const merged = intent ? replayAdditions({ record: next, intent }, current) : rebaseFoodEdit(base, next, current);
    if (!merged) {
      setIncoming({ row: latest, record: current, request: ++target.refreshId, scope: target.scope });
      throw Error('The saved version changed. Review both versions before deciding which changes to keep.');
    }
    const undo = latest.accept?.();
    try {
      const saved = merged === current ? latest : await client.save(merged, latest.updated_at, latest.scope);
      return { ...saved, record: merged };
    } catch (error) {
      undo?.();
      void readIncoming();
      throw error;
    }
  }

  async function commit(base, profile, entries, dayRecords, library) {
    if (!isCurrent()) return false;
    if (!target || target.busy || target.record !== base) {
      setError('The record changed or a save is in progress. Please retry.'); return false;
    }
    let next = { profile, entries, dayRecords, customRecipes: library.customRecipes, customRecipeDetails: library.customRecipeDetails };
    const intent = profile === base.profile ? appendIntent(base.entries, base.dayRecords, next) : undefined;
    let draft;
    if (pending && (!intent || pending.key === target.failedKey || target.initialDrafts?.has(pending.key))) {
      // Retry the same operation only. A full insertion order may reference
      // unseen dates, so never apply it to a partial view.
      const prior = target.failedAttempt;
      const attempted = pending.version === target.version && (
        prior?.key === pending.key && prior.base === base ? prior.next :
          (!target.scope || dayOnlyDraft(pending)) && resolveDraft(pending, base, target.version));
      if (!attempted || !samePendingRecord(next, attempted)) {
        setError('Resolve the unsynced draft before making another change.'); return false;
      }
      draft = pending;
    }
    target.busy = true;
    onNotice(''); setStatus('Saving your changes…');
    try {
      draft ||= target.queue.stage(base, next, target.version, intent, target.scope);
      target.inFlight = draft;
      if (!draft.durable) volatile.current.set(target.owner, draft);
      const signalAtSave = target.refreshId;
      const saved = await saveChange(base, next, intent);
      next = saved.record || next;
      if (!isCurrent()) return false;
      target.version = saved.updated_at;
      target.record = immutableJournal(next);
      target.scope = saved.scope;
      target.failedKey = null;
      target.failedAttempt = null;
      const checkAgain = signalAtSave !== target.refreshId;
      target.refreshId++;
      setIncoming(null);
      if (checkAgain) void readIncoming();
      publish(target, saved.updated_at);
      setRecord(next);
      setError('');
      release(target, draft);
      refreshDrafts(target);
      setStatus('Saved · ' + new Date(saved.updated_at).toLocaleTimeString());
      return true;
    } catch (error) {
      if (isCurrent()) {
        if (draft) {
          target.failedKey = draft.key;
          target.failedAttempt = { key: draft.key, base, next };
          refreshDrafts(target, draft);
        }
        const message = draft?.durable ? 'Not synced. A draft is stored on this device.' :
          'Not synced. Changes are only in this tab. Download the draft before closing or reloading.';
        setError(draft ? error.message : (error.message || 'Save failed. Keep this tab open and retry.'));
        setStatus(draft ? message : 'Save failed. Keep this tab open and retry.');
      }
      return false;
    } finally { target.busy = false; target.inFlight = null; }
  }

  async function retryPending(discard = false) {
    if (!target || !isCurrent() || target.busy || !pending) return;
    const retryRecord = !discard && target.failedAttempt?.key === pending.key ? target.failedAttempt.next : null;
    if (!editors.canLeave(retryRecord)) return;
    if (discard && !window.confirm('Discard this unsynced draft and use the latest saved record? Download a copy first if needed.')) return;
    target.busy = true; setRecovering(true); setError('');
    try {
      const latest = await target.session.client.own(journalWindow(target, [pending]));
      if (!isCurrent()) return;
      if (!latest && pending.version != null) throw Error('No saved record was found. Download this draft before leaving.');
      let saved = latest;
      if (!discard) {
        const version = latest?.updated_at ?? null;
        const base = latest ? openRecord(latest.record, target.defaultRole) : null;
        const prior = target.failedAttempt;
        const next = resolveDraft(pending, base, version) ||
          (prior?.key === pending.key && rebaseFoodEdit(prior.base, prior.next, base));
        if (!next) throw Error('The saved record changed. Download the draft before using the saved version. Re-enter any changes you want to keep.');
        if (!base || (next !== base && !samePendingRecord(next, base))) {
          saved = await target.session.client.save(next, version, latest?.scope);
          if (isCurrent()) publish(target, saved.updated_at);
        }
      }
      if (!isCurrent()) return;
      release(target, pending);
      // Replace the render generation so late callbacks from old editors cannot save.
      const refreshed = { ...target, epoch: ++sessionEpoch.current, failedKey: null, failedAttempt: null, busy: false };
      setIncoming(null);
      active.current = refreshed;
      onReset(target.session);
      present(refreshed, saved);
      onNotice(discard ? 'Loaded the latest saved record.' : 'Your changes are saved. Review your updated log.');
    } catch (error) {
      if (isCurrent()) setError(error.message || 'Could not refresh your record. Try again.');
    } finally {
      target.busy = false;
      if (isCurrent() || active.current?.owner === target.owner) setRecovering(false);
    }
  }

  function canSignOut() {
    if (!isCurrent()) return false;
    if (target?.busy) { setError('Wait for this save to finish before signing out.'); return false; }
    if (!pending) return true;
    return window.confirm(pending.durable
      ? 'Unsynced drafts will stay in this browser after sign-out. On a shared device, cancel and retry or discard them first. Sign out and keep drafts here?'
      : 'The unsynced draft is only in this tab. Cancel and download it before closing. Sign out anyway?');
  }

  return { record, careSession, cloudReady, cloudLoadError, syncStatus, storageError, recovering, drafts, incoming, readIncoming,
    connectSession, persist, needsMonth, withDates, usualEntries, retryPending, canSignOut, sessionEpoch, epoch: target?.epoch, isCurrent };
}
