// The comparison must happen inside the same origin-wide lock as the write.
// A plain getItem/setItem pair can race across browser tabs.
export async function saveSnapshot(storage, locks, key, expectedRaw, next) {
  if (!locks?.request) throw new Error("Cross-tab locking is unavailable in this browser.");
  return locks.request(`${key}:save`, () => {
    const currentRaw = storage.getItem(key);
    if (currentRaw !== expectedRaw) return { status: "conflict", raw: currentRaw };
    const raw = JSON.stringify(next);
    storage.setItem(key, raw);
    return { status: "saved", raw };
  });
}

export function parsePreviewRecord(raw) {
  if (raw === null) return null;
  let row;
  try { row = JSON.parse(raw); } catch { /* Reject the unreadable row below. */ }
  if (!row?.record || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw Error('This preview has unreadable saved data. The original copy is unchanged.');
  }
  return row;
}

export async function savePreviewRecord(storage, locks, key, version, record) {
  const raw = storage.getItem(key);
  const current = parsePreviewRecord(raw);
  const conflict = () => Error('This preview changed in another tab. Reload to continue.');
  if ((current?.updated_at ?? null) !== version) throw conflict();
  const time = Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0);
  const row = { record, updated_at: new Date(time).toISOString() };
  const result = await saveSnapshot(storage, locks, key, raw, row);
  if (result.status === 'conflict') throw conflict();
  return row;
}
