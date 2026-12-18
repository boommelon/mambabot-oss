// Native Codex mid-turn steering (`turn/steer` RPC) with delivery echo deduplication,
// pre-turn / approval buffering, race-safe turn-completion settlement, and restart recovery.

const UNSUPPORTED_RE = /unsupported|method not found|-32601/i;

export function canLiveSteer(run) {
  return Boolean(
    run && run.inTurn && !run.compacting && !run.steerUnsupported
    && !run.finished && !run.stopRequested && !run.terminated && !run.steering
    && run.approvals.size === 0 && run.client?.threadId && run.client?.turnId,
  );
}

function insertQueueFifo(queued, item) {
  const ts = item.entry?.createdAt || '';
  const idx = queued.findIndex((x) => (x.entry?.createdAt || '') > ts);
  if (idx < 0) queued.push(item);
  else queued.splice(idx, 0, item);
}

function cleanEntry(entry) {
  const out = { ...entry };
  delete out.injected;
  delete out.stdinWritten;
  return out;
}

/** Sends one follow-up straight into the active Codex turn via `turn/steer`, with automatic queue fallback. */
export function dispatchSteer(manager, run, entry, input) {
  const turnId = run.client.turnId;
  entry.injected = true;
  entry.stdinWritten = true;
  if (!(run.msg.queued || []).some((q) => q.id === entry.id)) {
    run.msg.queued = [...(run.msg.queued || []), entry];
  }
  manager.emit(run, { type: 'meta', queued: run.msg.queued });

  const rec = { entry, input, turnId, acked: false, rpcId: null, promise: null };
  run.steered.set(entry.id, rec);

  const reqPromise = run.client.request('turn/steer', {
    threadId: run.client.threadId,
    expectedTurnId: turnId,
    input,
    clientUserMessageId: entry.id,
  });
  rec.rpcId = run.client.serial;

  rec.promise = reqPromise.then(
    (res) => {
      if (run.steered.get(entry.id) === rec) {
        rec.acked = true;
        if (res?.turnId) rec.turnId = res.turnId;
      }
      return { ok: true };
    },
    (err) => {
      if (run.steered.get(entry.id) !== rec) return { ok: false };
      run.steered.delete(entry.id);
      if (UNSUPPORTED_RE.test(err?.message || '')) run.steerUnsupported = true;
      if (run.finished || run.stopRequested || run.terminated || run.steering) return { ok: false };
      delete entry.injected;
      delete entry.stdinWritten;
      insertQueueFifo(run.queued, { entry, input });
      manager.emit(run, { type: 'meta', queued: run.msg.queued });
      return { ok: false, err };
    },
  );
  return true;
}

/** Flushes buffered follow-ups into the running turn once `turn/started` fires or approvals clear. */
export function flushQueuedSteers(manager, run) {
  if (!canLiveSteer(run) || !run.queued.length) return;
  for (const { entry, input } of run.queued.splice(0)) {
    dispatchSteer(manager, run, entry, input);
  }
}

/** Moves a steered follow-up into `msg.parts` the instant Codex echoes its `userMessage` item. */
export function handleUserMessageEcho(manager, run, item) {
  if (!item || item.type !== 'userMessage' || run.steering || !item.clientId) return false;
  const rec = run.steered.get(item.clientId);
  if (!rec) return false;
  run.steered.delete(item.clientId);
  run.msg.queued = (run.msg.queued || []).filter((q) => q.id !== rec.entry.id);
  run.translator.pushPart({ type: 'followup', ...cleanEntry(rec.entry) });
  manager.emit(run, { type: 'meta', queued: run.msg.queued });
  return true;
}

/**
 * Runs right after `turn/completed` resolves: awaits any in-flight `turn/steer` RPCs so rejected
 * steers move back to `run.queued` (starting a follow-up turn instead of being dropped), and
 * promotes acked steers that completed without a `clientId` echo.
 */
export async function settleSteeredAfterTurn(manager, run, completedTurn) {
  if (!run.steered.size) return;
  const inflight = [...run.steered.values()].filter((s) => !s.acked && s.promise).map((s) => s.promise);
  if (inflight.length) {
    await Promise.race([
      Promise.allSettled(inflight),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
  }
  if (run.detached || run.steering) return;
  const doneId = completedTurn?.id || null;
  let changed = false;
  for (const [id, rec] of [...run.steered.entries()]) {
    run.steered.delete(id);
    if (rec.acked && (!doneId || !rec.turnId || rec.turnId === doneId)) {
      run.msg.queued = (run.msg.queued || []).filter((q) => q.id !== id);
      run.translator.pushPart({ type: 'followup', ...cleanEntry(rec.entry) });
      changed = true;
    } else if (!run.stopRequested && !run.terminated) {
      delete rec.entry.injected;
      delete rec.entry.stdinWritten;
      insertQueueFifo(run.queued, { entry: rec.entry, input: rec.input });
      changed = true;
    }
  }
  if (changed) manager.emit(run, { type: 'meta', queued: run.msg.queued });
}

export function drainCodexQueued(manager, run) {
  run.steering = true;
  const qItems = run.queued.splice(0).map((x) => cleanEntry(x.entry));
  const sItems = [...run.steered.values()].map((x) => cleanEntry(x.entry));
  run.steered.clear();
  const seen = new Set([...qItems, ...sItems].map((x) => x.id));
  const rest = (run.msg.queued || []).filter((q) => !seen.has(q.id)).map(cleanEntry);
  const all = [...sItems, ...qItems, ...rest];
  run.msg.queued = [];
  manager.emit(run, { type: 'meta', queued: [] });
  return all;
}

export function withdrawCodexQueued(manager, run, id) {
  if (run.steered.has(id)) return false;
  const idx = run.queued.findIndex((x) => x.entry.id === id);
  if (idx < 0) {
    return (run.msg.queued || []).some((q) => q.id === id) ? false : null;
  }
  const [{ entry }] = run.queued.splice(idx, 1);
  run.msg.queued = (run.msg.queued || []).filter((q) => q.id !== id);
  manager.emit(run, { type: 'meta', queued: run.msg.queued });
  return cleanEntry(entry);
}

export function snapshotSteered(run) {
  return [...run.steered.values()].map(({ entry, input, turnId, acked, rpcId }) => ({ entry, input, turnId, acked, rpcId }));
}

export function rejoinSteered(manager, run, client, saved = []) {
  run.steered = new Map();
  for (const item of saved || []) {
    if (!item?.entry?.id) continue;
    const rec = { ...item, promise: null };
    run.steered.set(item.entry.id, rec);
    if (!rec.acked && rec.rpcId) {
      rec.promise = new Promise((resolve, reject) => {
        client.pending.set(rec.rpcId, { resolve, reject, timer: null });
      }).then(
        (res) => {
          if (run.steered.get(rec.entry.id) === rec) {
            rec.acked = true;
            if (res?.turnId) rec.turnId = res.turnId;
          }
          return { ok: true };
        },
        (err) => {
          if (run.steered.get(rec.entry.id) !== rec) return { ok: false };
          run.steered.delete(rec.entry.id);
          if (UNSUPPORTED_RE.test(err?.message || '')) run.steerUnsupported = true;
          if (!run.finished && !run.stopRequested && !run.terminated && !run.steering) {
            delete rec.entry.injected;
            delete rec.entry.stdinWritten;
            insertQueueFifo(run.queued, { entry: rec.entry, input: rec.input });
            manager.emit(run, { type: 'meta', queued: run.msg.queued });
          }
          return { ok: false };
        },
      );
    }
  }
}
