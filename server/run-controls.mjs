import { randomUUID } from 'node:crypto';
import { localCodexModel } from './local-codex.mjs';

const transitions = {
  pause: { queued: 'paused', working: 'paused', paused: 'paused' },
  resume: { paused: 'queued', queued: 'queued', working: 'working' },
  cancel: { queued: 'cancelled', working: 'cancelled', paused: 'cancelled', cancelled: 'cancelled' },
};

export function createRunControls(db) {
  const claim = db.prepare(`UPDATE runs SET status = 'working', attempt_id = ?
    WHERE id = (
      SELECT queued.id FROM runs AS queued
      WHERE queued.status = 'queued' AND (? OR queued.model_id IS NOT ?) AND NOT EXISTS (
        SELECT 1 FROM runs AS preceding WHERE preceding.task_id = queued.task_id
          AND (preceding.status = 'working' OR (preceding.status = 'paused' AND preceding.seq < queued.seq))
      )
      ORDER BY queued.seq LIMIT 1
    ) RETURNING *`);
  const active = new Map();
  let activeLocal;
  const current = db.prepare('SELECT tool, status, interrupted FROM runs WHERE id = ?');
  const change = db.prepare(`UPDATE runs SET status = ?, attempt_id = NULL, interrupted = 0, output = ''
    WHERE id = ? AND tool IS NULL AND status = ?`);
  const finish = db.prepare(`UPDATE runs SET status = ?, output = ?, input_tokens = ?,
    output_tokens = ?, total_tokens = ?, attempt_id = NULL
    WHERE id = ? AND status = 'working' AND attempt_id = ?`);

  return {
    startNext() {
      const id = randomUUID();
      const row = claim.get(id, Number(!activeLocal), localCodexModel.id);
      if (!row) return null;
      const controller = new AbortController();
      if (!row.tool) active.set(row.id, controller);
      if (row.model_id === localCodexModel.id) activeLocal = controller;
      return { row, id, controller };
    },
    finish(row, attempt, { status, output, usage }) {
      if (activeLocal === attempt.controller) activeLocal = undefined;
      if (active.get(row.id) === attempt.controller) active.delete(row.id);
      finish.run(status, output, usage?.input ?? null, usage?.output ?? null,
        usage?.total ?? null, row.id, attempt.id);
    },
    stopLocal() { activeLocal?.abort(); },
    control(id, action, spaceAvailable) {
      const row = current.get(id);
      if (!row) return 'missing';
      if (row.tool) return 'tool';
      const retry = row.interrupted && action === 'resume';
      if (retry && !spaceAvailable) return 'full';
      const next = retry ? 'queued' : transitions[action]?.[row.status];
      if (!next) return 'conflict';
      if (next !== row.status) {
        if (!change.run(next, id, row.status).changes) return 'conflict';
        if (row.status === 'working') active.get(id)?.abort();
      }
      return 'ok';
    },
  };
}
