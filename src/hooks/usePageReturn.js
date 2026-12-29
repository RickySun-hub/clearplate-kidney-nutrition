import { useLayoutEffect, useRef } from 'react';

function currentEntry() {
  return { href: window.location.href, state: window.history.state, index: window.navigation?.currentEntry?.index };
}

// A single browser traversal may emit both popstate and hashchange. Restore
// the prior entry on cancellation without unmounting the editor or handling
// the corrective traversal as a second request to leave.
export function usePageReturn(route, canLeave, restore) {
  const current = useRef(null);
  const latest = useRef(null);
  latest.current = { canLeave, restore };
  useLayoutEffect(() => { current.current = currentEntry(); }, [route]);
  useLayoutEffect(() => {
    let restoring = false;
    function traverse(event) {
      const previous = current.current;
      const next = currentEntry();
      if (event.type === 'hashchange' && (event.newURL !== next.href || previous.href === next.href)) return;
      if (restoring) {
        event.stopImmediatePropagation();
        if (previous.href === next.href && next.index === previous.index) restoring = false;
        return;
      }
      if (!latest.current.canLeave()) {
        event.stopImmediatePropagation();
        const delta = previous.index - next.index;
        if (Number.isInteger(delta) && delta !== 0 && previous.index >= 0 && next.index >= 0) {
          restoring = true;
          window.history.go(delta);
        } else {
          window.history.pushState(previous.state, '', previous.href);
        }
        return;
      }
      latest.current.restore();
      current.current = currentEntry();
    }
    window.addEventListener('popstate', traverse, true);
    window.addEventListener('hashchange', traverse, true);
    return () => {
      window.removeEventListener('popstate', traverse, true);
      window.removeEventListener('hashchange', traverse, true);
    };
  }, []);
}
