import { useLayoutEffect, useRef } from 'react';

// The source screen mounts again before its recipe trigger can take focus.
export function useRecipeReturn(source) {
  const trigger = useRef(null);
  useLayoutEffect(() => {
    if (!source || !trigger.current) return;
    if (Number.isFinite(source.scrollY)) window.scrollTo({ top: source.scrollY, behavior: 'instant' });
    trigger.current.focus({ preventScroll: true });
  }, []);
  return trigger;
}
