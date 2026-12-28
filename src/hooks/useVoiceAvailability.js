import { useEffect, useState } from 'react';

// A token refresh should not reset a typed draft or request the microphone
// again. A change of account remounts the enclosing workspace.
export function useVoiceAvailability(accessToken) {
  const [state, setState] = useState({ available: false, checking: true, message: 'Checking voice availability…' });
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let live = true;
    async function check() {
      try {
        const response = await fetch('/api/voice-status', {
          headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : {},
          cache: 'no-store', signal: controller.signal,
        });
        const data = await response.json();
        if (!live) return;
        const available = response.ok && data.available === true;
        setState({ available, checking: false, message: available ? '' : data.message || data.error?.message || 'Voice is unavailable.' });
      } catch {
        if (live) setState({ available: false, checking: false, message: 'Could not check voice availability.' });
      } finally { clearTimeout(timeout); }
    }
    void check();
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [accessToken]);
  return state;
}
