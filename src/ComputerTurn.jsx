import React, { useEffect, useState } from 'react';
import ComputerChat from './ComputerChat.jsx';
import { request } from './useCloudRuntime.js';

export async function computerPost(route, body) {
  return request('/api/computer/' + route, {
    method: 'POST', ...(route === 'confirm' && { signal: AbortSignal.timeout(40000) }), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

export function ComputerTurn({ proposal, update, desktopUrl, screenAvailable }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!['pending', 'running'].includes(proposal.status)) return;
    let active = true;
    let timer;
    async function sync() {
      try {
        const current = await request('/api/computer/actions/' + encodeURIComponent(proposal.id));
        if (!active) return;
        update(current);
        setError('');
        if (['pending', 'running'].includes(current.status)) timer = setTimeout(sync, current.status === 'running' ? 1000 : 30000);
      } catch (reason) {
        if (active) {
          setError(reason.message);
          timer = setTimeout(sync, 15000);
        }
      }
    }
    sync();
    return () => { active = false; clearTimeout(timer); };
  }, [proposal.id, proposal.status, revision]);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      update(await computerPost('confirm', { id: proposal.id, action: proposal.action }));
    } catch (reason) {
      setError(reason.message);
      setRevision(value => value + 1);
    } finally {
      setBusy(false);
    }
  }
  return <ComputerChat proposal={proposal} onConfirm={confirm} busy={busy} error={error} desktopUrl={desktopUrl} screenAvailable={screenAvailable} />;
}
