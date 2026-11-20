import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './useCloudRuntime.js';

export function useHandoff(enabled) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const wake = useRef(null);
  const refresh = useCallback(() => wake.current?.(), []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let fetching = false;
    let refreshRequested = false;
    let timer;
    async function poll() {
      clearTimeout(timer);
      if (!active || document.hidden) return;
      if (fetching) { refreshRequested = true; return; }
      fetching = true;
      try {
        const data = await request('/api/handoff');
        if (!Array.isArray(data.devices) || !Array.isArray(data.deliveries)) throw new Error('Invalid laptop status.');
        if (!active || refreshRequested) return;
        setSnapshot(data);
        setError('');
      } catch {
        if (active && !refreshRequested) setError('Could not refresh laptop status. CloudHand will try again.');
      } finally {
        fetching = false;
        if (active && refreshRequested) {
          refreshRequested = false;
          poll();
        } else if (active && !document.hidden) {
          timer = setTimeout(poll, 4000);
        }
      }
    }
    wake.current = poll;
    const visible = () => { if (document.hidden) clearTimeout(timer); else poll(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', visible);
    window.addEventListener('online', visible);
    poll();
    return () => {
      active = false;
      wake.current = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', visible);
      window.removeEventListener('online', visible);
    };
  }, [enabled]);

  async function post(path, body = {}, headers = {}) {
    const result = await request('/api/handoff/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    refresh();
    return result;
  }

  return {
    enabled, snapshot: enabled ? snapshot : null, error: enabled ? error : '',
    refresh, pair: () => post('pair'),
    files: () => request('/api/handoff/files'),
    readFile: id => request('/api/handoff/files/' + encodeURIComponent(id)),
    deleteFile: id => request('/api/handoff/files/' + encodeURIComponent(id), {
      method: 'DELETE', headers: { 'X-CloudHand-Action': 'delete-inbox-file' },
    }),
    runDesktopAction: (deviceId, action, requestId, title) => post('action', { deviceId, action, requestId, title }, {
      'X-CloudHand-Action': 'run-desktop-action',
    }),
    deviceAction: (deviceId, action) => post('device', { deviceId, action }),
    deliveryAction: (id, action) => post('control', { id, action }),
    deliver: (runId, destination) => post('deliver', { runId, ...destination }),
  };
}
