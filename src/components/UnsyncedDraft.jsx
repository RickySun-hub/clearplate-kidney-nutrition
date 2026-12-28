function download(draft) {
  const data = draft.record || { schema: 'nepholio-unsynced-changes', ...JSON.parse(draft.serialized) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'nepholio-unsynced-' + (draft.createdAt || 'record') + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function UnsyncedDraft({ drafts, error, recovering, onRetry, localPreview }) {
  const [draft] = drafts;
  return <section className="storage-alert pending-save" role="status">
    <header>
      <strong>{draft.durable ? 'Unsynced changes on this device' : 'Unsynced changes only in this tab'}</strong>
      {Number.isFinite(draft.createdAt) && Math.abs(draft.createdAt) < 8640000000000000 && <time dateTime={new Date(draft.createdAt).toISOString()}>{new Date(draft.createdAt).toLocaleString()}</time>}
    </header>
    {drafts.length > 1 && <p>{drafts.length} drafts need review. Resolve one at a time.</p>}
    {error && <p role="alert">{error}</p>}
    <p>{draft.durable ? 'This draft stays in this browser after sign-out until saved or discarded.' :
      'Download this draft before closing or reloading. Browser storage is unavailable.'}</p>
    <p>{draft.intent ? 'Retry adds only the new items.' :
      'If the saved record changed, download the draft before using the saved version.'} Downloads contain private data.</p>
    <div className="draft-actions">
      <button className="primary-button" disabled={recovering} onClick={() => onRetry()}>Retry unsynced save</button>
      <button className="secondary-button" onClick={() => download(draft)}>Download retained draft</button>
      <button className="discard-draft" disabled={recovering} onClick={() => onRetry(true)}>{localPreview ? 'Use saved preview' : 'Use cloud version'}</button>
    </div>
  </section>;
}
