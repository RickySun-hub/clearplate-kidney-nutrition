import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';

export const EditorContext = createContext(null);

// Only flags live here. Form values stay with their editor and never enter
// history, a cross-tab notification, or persistent browser storage.
export function useEditorRegistry() {
  const registry = useMemo(() => {
    const editors = new Set();
    const states = () => Array.from(editors, editor => editor());
    return {
      register(editor) {
        editors.add(editor);
        return () => editors.delete(editor);
      },
      hasChanges: () => states().some(state => state.busy || state.dirty),
      canLeave(retryRecord) {
        const open = states();
        if (open.some(state => state.busy)) return false;
        const changed = open.filter(state => state.dirty && !(retryRecord && state.matchesRetry?.(retryRecord)));
        return !changed.length || window.confirm(changed.length === 1
          ? changed[0].message : 'Discard your unsaved changes and leave this page?');
      },
    };
  }, []);
  useLayoutEffect(() => {
    const warn = event => {
      if (!registry.hasChanges()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [registry]);
  return registry;
}

export function useEditorGuard({ dirty, busy, matchesRetry, message = 'Discard your unsaved changes?' }) {
  const registry = useContext(EditorContext);
  const changed = useRef(false);
  const state = useRef(null);
  state.current = { dirty, busy, matchesRetry, message };
  useLayoutEffect(() => registry?.register(() => ({
    ...state.current, dirty: state.current.dirty ?? changed.current,
  })), [registry]);
  return {
    markChanged() { changed.current = true; },
    canClose() {
      return !busy && (!(dirty ?? changed.current) || window.confirm(message));
    },
  };
}
