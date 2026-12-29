import { useEditorGuard } from '../hooks/useEditorGuard';
import { useEffect, useRef, useState } from 'react';
import { compressLabelPhoto } from '../utils/labelPhoto.js';
import { NUTRIENTS } from '../utils/nutrientCatalog.js';
import { normalizeFoodSubmission, catalogFoodSnapshot } from '../utils/foodSubmission.js';
import { localDateKey } from '../utils/nutrition.js';
import { suggestedMeal, validateMealMoment } from '../utils/meals.js';
import MealMomentFields from './MealMomentFields';
import './FoodReviewWorkspace.css';

const blank = (barcode = '') => ({ name: '', brand: '', barcode, servingDescription: '', nutrients: {} });
const labelFields = [
  ['name', 'Food name', 150],
  ['brand', 'Brand (optional)', 150],
  ['barcode', 'Barcode (optional)', 14],
  ['servingDescription', 'Nutrition basis / serving size', 200],
];
const decisions = [
  ['approve', 'Approve for library'],
  ['needs-info', 'Request more information'],
  ['reject', 'Reject'],
  ['merge', 'Merge with existing'],
];

function RecordReviewedFood({ row, busy, onSave, onCancel }) {
  const [servings, setServings] = useState('1');
  const [moment, setMoment] = useState(() => {
    const time = new Date().toTimeString().slice(0, 5);
    return { date: localDateKey(), time, meal: suggestedMeal(time) };
  });
  return <form onSubmit={event => {
    event.preventDefault();
    onSave({ ...moment, servings: Number(servings) });
  }}>
    <h2>{row.food.name}</h2>
    <p>One serving is {row.food.servingDescription}.</p>
    <label>Servings eaten
      <input required type="number" min="0.001" max="1000" step="any" disabled={busy}
        value={servings} onChange={event => setServings(event.target.value)} />
    </label>
    <MealMomentFields value={moment} onChange={setMoment} disabled={busy} />
    <button disabled={busy}>Confirm and record food</button>
    <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
  </form>;
}

function LabelFields({ draft, onChange, disabled }) {
  return <>
    <div className="form-grid">
      {labelFields.map(([key, label, max]) => <label key={key}>{label}
        <input maxLength={max} required={key === 'name' || key === 'servingDescription'} disabled={disabled}
          value={draft[key]} onChange={event => onChange({ ...draft, [key]: event.target.value })} />
      </label>)}
    </div>
    <details>
      <summary>Nutrition values per labeled serving</summary>
      <p>Leave unlisted nutrients blank. Enter zero only when the label says zero.</p>
      <div className="form-grid">
        {NUTRIENTS.map(({ key, label, unit }) => <label key={key}>{label} ({unit})
          <input type="number" min="0" step="any" disabled={disabled} value={draft.nutrients[key] ?? ''}
            onChange={event => onChange({ ...draft, nutrients: { ...draft.nutrients, [key]: event.target.value } })} />
        </label>)}
      </div>
    </details>
  </>;
}

function ReviewDecision({ busy, mergeId, onMergeId, onDecide }) {
  const [reason, setReason] = useState('');
  return <>
    <label>Review note
      <input required maxLength={1000} disabled={busy} value={reason} onChange={event => setReason(event.target.value)} />
    </label>
    <label>Merge target ID (select from search above)
      <input value={mergeId} disabled={busy} onChange={event => onMergeId(event.target.value)} />
    </label>
    <div className="care-actions">
      {decisions.map(([action, label]) => <button type="button" key={action}
        disabled={busy || !reason.trim() || (action === 'merge' && !mergeId)}
        onClick={() => onDecide(action, reason.trim())}>{label}</button>)}
    </div>
  </>;
}

const queues = { mine: 'My submissions', reply: 'Needs my reply', reviewed: 'Reviewed', pending: 'To review', waiting: 'Waiting for a reply' };
const assignedQueue = queue => ['pending', 'waiting'].includes(queue);

async function fetchPage(client, queue = 'auto', after = null) {
  try {
    const result = await client.foodReview('page', { queue, after });
    if (!Array.isArray(result?.rows) || !Object.hasOwn(queues, result.queue) || !result.counts)
      throw Error('Could not read this page. Refresh to try again.');
    return result;
  } catch (error) {
    if (error.code !== 'page_unavailable') throw error;
    // During a staggered rollout the original endpoint still enforces roles.
    const { reviewer } = await client.foodReview('status');
    return { reviewer, queue:reviewer ? 'pending' : 'mine', legacy:true, rows:await client.foodReview('list') };
  }
}

export default function FoodReviewWorkspace({ client, onBack, backLabel = 'Back to Today', onAddFood, initialBarcode = '' }) {
  const [access, setAccess] = useState(null);
  const [cursors, setCursors] = useState([]);
  const rows = access?.rows || [];
  const assigned = access?.reviewer && assignedQueue(access.queue);
  const queueHeading = useRef(null);
  const formHeading = useRef(null);
  const [dirty, setDirty] = useState(false);
  const [matches, setMatches] = useState([]);
  const [draft, setDraft] = useState(() => blank(initialBarcode));
  const [photo, setPhoto] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [mergeId, setMergeId] = useState('');
  const [recording, setRecording] = useState(null);
  const locked = useRef(false);
  const mounted = useRef(false);
  const reviewing = Boolean(selected && assigned);
  const guard = useEditorGuard({ dirty, busy: busy || photoBusy, message: 'Discard your unsaved submission changes?' });
  useEffect(() => {
    if (selected) formHeading.current?.focus();
  }, [selected]);

  async function rpc(action, payload = {}) {
    if (!client?.foodReview) throw Error('Food submissions are not enabled in this workspace. Your food journal is still available.');
    return client.foodReview(action, payload);
  }
  async function run(operation) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setError(''); setNotice('');
    try { await operation(); }
    catch (problem) { if (mounted.current) setError(problem.message); }
    finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function clearSelection() {
    setDirty(false); setSelected(null); setDraft(blank()); setPhoto(''); setMergeId('');
  }
  async function reload(queue = access?.queue || 'auto', history = [], focus = false) {
    let result;
    try { result = await fetchPage(client, queue, history.at(-1)); }
    catch (problem) {
      if (mounted.current) { setAccess(null); setCursors([]); if (selected) clearSelection(); }
      throw problem;
    }
    if (!mounted.current) return;
    if (access && access.reviewer !== result.reviewer) clearSelection();
    setAccess(result);
    setCursors(history);
    if (focus) queueHeading.current?.focus();
  }
  useEffect(() => {
    let current = true;
    mounted.current = true;
    setAccess(null); setCursors([]);
    fetchPage(client).then(page => {
      if (current) setAccess(page);
    }).catch(problem => { if (current) setError(problem.message); });
    return () => { current = false; mounted.current = false; };
  }, [client]);

  async function openSubmission(row) {
    const image = row.hasPhoto ? (await rpc('photo', { id: row.id, version: row.version })).photo : row.photo;
    if (!mounted.current) return;
    setDirty(false); setSelected(row); setDraft(row.food); setPhoto(image || ''); setMergeId('');
  }
  async function changeSubmission(action, reason) {
    const version = selected ? { id: selected.id, version: selected.version } : {};
    const fields = action === 'submit' ? { food: normalizeFoodSubmission(draft), photo } : {
      reason,
      ...(action === 'approve' && { food: normalizeFoodSubmission(draft) }),
      ...(action === 'merge' && { mergeId }),
    };
    await rpc(action, { ...version, ...fields });
    window.dispatchEvent(new Event('food-review-updated'));
    if (!mounted.current) return;
    clearSelection();
    setNotice(action === 'submit'
      ? 'Submitted for review. This food is not in the shared library yet.'
      : 'Review saved. Existing food history was not changed.');
    await reload(action === 'submit' ? 'mine' : access.queue);
  }
  async function preparePhoto(file) {
    setPhoto('');
    if (!file) return;
    setPhotoBusy(true);
    try {
      const data = await compressLabelPhoto(file);
      if (mounted.current) setPhoto(data);
    } finally { if (mounted.current) setPhotoBusy(false); }
  }
  async function search() {
    const result = await rpc('search', { query: query.trim() });
    setMatches(result);
    if (!result.length) setNotice('No reviewed match. Submit its label below.');
  }
  async function recordFood(item) {
    validateMealMoment(item, localDateKey());
    if (!Number.isFinite(item.servings) || item.servings <= 0 || item.servings > 1000)
      throw Error('Enter a positive number of servings up to 1,000.');
    if (await onAddFood({ ...item, customFood: catalogFoodSnapshot(recording) }) === false) throw Error('Food could not be saved.');
    setRecording(null); setNotice('Food saved to your journal.');
  }

  return <main className="food-review-workspace">
    <button type="button" className="secondary-button" onClick={onBack}>{backLabel}</button>
    <h1>Food submissions</h1>
    <p>Find reviewed foods, or submit a new food for review. Only approved foods appear in the shared library.</p>
    {error && <p className="storage-alert" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <form className="reviewed-food-search" onSubmit={event => { event.preventDefault(); void run(search); }}>
      <label>Food name or barcode
        <input value={query} disabled={busy || !access} maxLength={150}
          onChange={event => { setQuery(event.target.value); setMatches([]); }}
          placeholder="Enter a name or barcode" />
      </label>
      <button className="primary-button" disabled={busy || !access || !query.trim()}>Search reviewed foods</button>
    </form>
    <ul>{matches.map(row => <li key={row.id}>
      <strong>{row.food.name}</strong> · {row.food.brand} · {row.food.servingDescription}
      {onAddFood && <button disabled={busy} onClick={() => setRecording(row)}>Log this food</button>}
      {reviewing && <button disabled={busy} onClick={() => setMergeId(row.id)}>Use as merge target</button>}
    </li>)}</ul>
    {recording && onAddFood && <RecordReviewedFood key={recording.id} row={recording} busy={busy}
      onSave={item => run(() => recordFood(item))} onCancel={() => setRecording(null)} />}
    <form onChangeCapture={() => setDirty(true)} onSubmit={event => {
      event.preventDefault();
      if (!reviewing && access) void run(() => changeSubmission('submit'));
    }}>
      <h2 ref={formHeading} tabIndex={-1}>{reviewing ? 'Review food submission' : selected ? 'Update my submission' : 'Submit a new food'}</h2>
      <p>Assigned reviewers can see the label and optional photo. Approved food details enter the shared library. Photos stay with the submission. Include only packaging and remove names, faces and prescriptions.</p>
      <LabelFields draft={draft} onChange={setDraft} disabled={busy || !access} />
      {!reviewing && <label>Nutrition label photo (JPEG/PNG/WebP, up to 20 MB, compressed on this device)
        <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={busy || !access}
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            void run(() => preparePhoto(file));
          }} />
      </label>}
      {photoBusy && <p role="status">Preparing label photo on this device…</p>}
      {photo && <>
        {!reviewing && <p>Check that the numbers in this preview are readable before submitting.</p>}
        <img className="label-photo-preview" src={photo} alt="Submitted nutrition label" />
        {!reviewing && <button type="button" disabled={busy} onClick={() => { setDirty(true); setPhoto(''); }}>Remove photo</button>}
      </>}
      {reviewing
        ? <ReviewDecision key={selected.id} busy={busy} mergeId={mergeId} onMergeId={setMergeId}
          onDecide={(action, reason) => run(() => changeSubmission(action, reason))} />
        : <button className="primary-button" disabled={busy || !access}>Submit for review</button>}
      {selected && <button type="button" disabled={busy} onClick={() => { if (guard.canClose()) clearSelection(); }}>Cancel selection</button>}
    </form>
    <section>
      <h2 tabIndex={-1} ref={queueHeading}>Submissions</h2>
      {access?.legacy && <p role="status">Limited list available. Refresh later to see all submissions.</p>}
      {access?.counts && <div className="food-queue-actions" role="group" aria-label="Submission lists">
        {Object.entries(queues).filter(([key]) => access.reviewer || !assignedQueue(key)).map(([key,label]) =>
          <button key={key} type="button" aria-pressed={access.queue === key} disabled={busy || !!selected}
            onClick={() => run(() => reload(key))}>{label} ({access.counts[key]})</button>)}
      </div>}
      <div className="food-queue-actions">
        <button type="button" disabled={busy || !!selected} onClick={() => run(() => reload())}>Refresh</button>
        {cursors.length > 0 && <button type="button" disabled={busy || !!selected}
          onClick={() => run(() => reload(access.queue, cursors.slice(0,-1), true))}>Previous page</button>}
        {access?.next && <button type="button" disabled={busy || !!selected}
          onClick={() => run(() => reload(access.queue, [...cursors, access.next], true))}>Next page</button>}
      </div>
      {access && <p role="status">{rows.length ? queues[access.queue] + ' · Page ' + (cursors.length + 1) : 'No submissions in this list.'}</p>}
      {rows.map(row => <article key={row.id}>
        <h3>{row.food.name}</h3>
        <p>{row.status} · {row.review_note || 'Awaiting review'}</p>
        {(row.status === 'needs-info' || (assigned && row.status === 'pending')) &&
          <button type="button" disabled={busy || !!selected} onClick={() => { if (guard.canClose()) run(() => openSubmission(row)); }}>Open submission</button>}
      </article>)}
    </section>
  </main>;
}
