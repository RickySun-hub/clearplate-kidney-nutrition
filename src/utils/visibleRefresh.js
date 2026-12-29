// Keep access checks on their own cadence. A foreground event starts a new
// interval, so a timer that was about to fire cannot issue a duplicate call.
export function visibleRefresh(refresh, interval, { blocked, events = [], host = window } = {}) {
  const doc = host.document;
  let timer, disposed = false, running = false, pending = false, last = -Infinity;
  const schedule = delay => {
    host.clearTimeout(timer);
    timer = host.setTimeout(run, delay);
  };
  async function run() {
    if (disposed || doc.hidden) return;
    if (blocked?.()) { schedule(interval); return; }
    if (running) { pending = true; return; }
    running = true;
    last = Date.now();
    schedule(interval);
    try { await refresh(); }
    finally {
      running = false;
      if (pending) { pending = false; void run(); }
    }
  }
  function foreground() {
    if (doc.hidden || disposed) return;
    const elapsed = Date.now() - last;
    if (elapsed >= 0 && elapsed < 1000) schedule(interval - elapsed);
    else void run();
  }
  function visibility() {
    if (doc.hidden) host.clearTimeout(timer);
    else foreground();
  }
  host.addEventListener('focus', foreground);
  host.addEventListener('online', foreground);
  doc.addEventListener('visibilitychange', visibility);
  for (const event of events) host.addEventListener(event, run);
  void run();
  return () => {
    disposed = true;
    host.clearTimeout(timer);
    host.removeEventListener('focus', foreground);
    host.removeEventListener('online', foreground);
    doc.removeEventListener('visibilitychange', visibility);
    for (const event of events) host.removeEventListener(event, run);
  };
}
