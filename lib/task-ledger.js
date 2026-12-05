// SCROLL 2.32 -- `scroll-task/v1` lifecycle persisted through the EXISTING `scroll-remote-job/v1`
// ledger (SPEC sec 62b). No new queue engine: dedupe is `ledger.accept()` keyed by
// (deploymentId = chainId, operationId = taskId) with the task hash as identity, and every
// transition is one `ledger.updateStatus()` whose record carries the pure task state.
// Zero runtime dependencies, pure ASCII source (Node >= 20).
import crypto from 'node:crypto';
import { createAsyncRemoteJobLedger, REMOTE_JOB_SCHEMA, REMOTE_JOB_STATUSES } from './remote-tool-transport.js';
import {
  TASK_SCHEMA,
  TASK_STATES,
  TASK_TERMINAL_STATES,
  applyTaskMessage,
  validateTaskMessage,
  validateTaskEnvelope,
} from './task-protocol.js';

export * from './task-protocol.js';

const TASK_LEDGER_TOOL = TASK_SCHEMA;
const TASK_LEDGER_DEVICE = 'scroll-task';

if (REMOTE_JOB_SCHEMA !== 'scroll-remote-job/v1'
  || TASK_STATES.length !== REMOTE_JOB_STATUSES.length
  || TASK_STATES.some((s, i) => REMOTE_JOB_STATUSES[i] !== s)) {
  // Guard against silent drift between the task vocabulary and the ledger it reuses.
  throw new Error('scroll-task/v1 states must equal scroll-remote-job/v1 statuses');
}

/** Removes secrets (the lease token) before a task state leaves the ledger owner. */
export function projectTaskState(state) {
  if (!state || typeof state !== 'object') return null;
  const { lease, ...rest } = state;
  return {
    ...rest,
    lease: lease ? { holder: lease.holder, grantedAtMs: lease.grantedAtMs, expiresAtMs: lease.expiresAtMs } : null,
  };
}

/**
 * @param {object} opts
 * @param {object} [opts.ledger]           an existing `createAsyncRemoteJobLedger()`; created if absent
 * @param {string} [opts.filePath]         JSONL path for a new durable ledger
 * @param {string} [opts.tenantId]
 * @param {function} opts.capacityOf       `(workerId) => int` host-declared concurrent claims (required to claim)
 * @param {function} [opts.workerOf]       `(workerId) => { capabilities: [], maxRisk? }` host registry
 * @param {function} [opts.activeClaimsOf] `(workerId) => int` override for the in-process lease count
 * @param {function} [opts.now]            clock, epoch ms
 * @param {number}   [opts.maxHops]
 */
export function createTaskLedger({
  ledger = null,
  filePath = null,
  tenantId = 'default',
  capacityOf = null,
  workerOf = null,
  activeClaimsOf = null,
  now = () => Date.now(),
  maxHops,
} = {}) {
  const store = ledger || createAsyncRemoteJobLedger({ filePath, now });
  // workerId -> Set(`${chainId}\u0000${taskId}`). A crash turns `running` ledger records into
  // `unknown` (sec 62b), so an empty in-process index after restart is consistent with the ledger.
  const leasesByWorker = new Map();
  const chainOrchestrators = new Map();

  const key = (chainId, taskId) => `${chainId}\u0000${taskId}`;
  const activeClaims = (workerId) => {
    if (typeof activeClaimsOf === 'function') return activeClaimsOf(workerId);
    return leasesByWorker.get(workerId)?.size || 0;
  };

  function readState(chainId, taskId) {
    const rec = store.lookup(taskId, { deploymentId: chainId });
    if (!rec) return { rec: null, state: null };
    const state = rec.receipt && rec.receipt.v === TASK_SCHEMA ? rec.receipt : null;
    if (state && rec.status !== state.status) {
      // The ledger moved the record on its own (crash recovery -> `unknown`): the ledger wins.
      return { rec, state: { ...state, status: rec.status } };
    }
    return { rec, state };
  }

  function trackLease(prev, nextState) {
    const k = key(nextState.chainId, nextState.taskId);
    const before = prev?.lease?.holder;
    const after = nextState.lease?.holder;
    if (before && before !== after) leasesByWorker.get(before)?.delete(k);
    if (after) {
      if (!leasesByWorker.has(after)) leasesByWorker.set(after, new Set());
      leasesByWorker.get(after).add(k);
    }
  }

  function persist(prevState, res) {
    const upd = store.updateStatus(res.state.taskId, {
      deploymentId: res.state.chainId,
      status: res.state.status,
      receipt: res.state,
      error: res.state.blocked ? `${res.state.blocked.disposition}:${res.state.blocked.code}` : null,
    });
    if (!upd.ok) return { ok: false, code: upd.code || 'ERR_TASK_LEDGER_WRITE_FAILED', state: projectTaskState(prevState) };
    // Read back through a separate lookup (sec 28): the write's own response is not evidence.
    const check = readState(res.state.chainId, res.state.taskId);
    if (!check.state || check.state.status !== res.state.status || check.state.updatedAtMs !== res.state.updatedAtMs) {
      return { ok: false, code: 'ERR_TASK_LEDGER_UNCONFIRMED', state: projectTaskState(prevState) };
    }
    trackLease(prevState, res.state);
    return null;
  }

  function offer(msg) {
    const shape = validateTaskMessage(msg);
    if (!shape.ok) return { ok: false, code: shape.code, errors: shape.errors };
    if (msg.type !== 'offer') return { ok: false, code: 'ERR_TASK_MESSAGE_INVALID', errors: ['offer() takes an offer message'] };
    const env = validateTaskEnvelope(msg.task, { maxHops });
    if (!env.ok) return { ok: false, code: env.code, errors: env.errors, rejected: env.rejected };

    const nowMs = now();
    const { state: existing } = readState(msg.chainId, msg.taskId);
    const res = applyTaskMessage(existing, msg, {
      nowMs,
      maxHops,
      chainOrchestratorId: existing ? null : chainOrchestrators.get(msg.chainId) || null,
    });
    if (!res.ok || res.idempotent) return { ...res, state: projectTaskState(res.state) };

    // Remote-job dedupe: same (chainId, taskId) + same hash = idempotent, different hash = conflict.
    const acc = store.accept({
      tenantId,
      deploymentId: msg.chainId,
      deviceId: TASK_LEDGER_DEVICE,
      operationId: msg.taskId,
      tool: TASK_LEDGER_TOOL,
      args: { taskHash: env.taskHash },
    });
    if (!acc.ok) {
      const code = acc.code === 'ERR_OPERATION_CONFLICT' ? 'ERR_TASK_CONFLICT' : acc.code;
      return { ok: false, code, state: null };
    }
    if (acc.idempotent && acc.record?.receipt?.v === TASK_SCHEMA) {
      return { ok: true, code: 'TASK_OFFER_IDEMPOTENT', idempotent: true, state: projectTaskState(acc.record.receipt) };
    }
    const failed = persist(null, res);
    if (failed) return failed;
    if (!chainOrchestrators.has(msg.chainId)) chainOrchestrators.set(msg.chainId, msg.from.id);
    return { ok: true, code: res.code, state: projectTaskState(res.state), ledgerStatus: res.ledgerStatus };
  }

  function apply(msg) {
    if (msg?.type === 'offer') return offer(msg);
    const shape = validateTaskMessage(msg);
    if (!shape.ok) return { ok: false, code: shape.code, errors: shape.errors };
    const nowMs = now();
    const { state } = readState(msg.chainId, msg.taskId);
    const ctx = { nowMs, maxHops };
    if (msg.type === 'claim') {
      const worker = typeof workerOf === 'function' ? workerOf(msg.from.id) : null;
      ctx.worker = worker || { capabilities: [] };
      ctx.declaredCapacity = typeof capacityOf === 'function' ? capacityOf(msg.from.id) : undefined;
      ctx.activeClaims = activeClaims(msg.from.id);
      ctx.leaseToken = crypto.randomBytes(24).toString('base64url');
    }
    const res = applyTaskMessage(state, msg, ctx);
    if (!res.ok) return { ...res, state: projectTaskState(res.state) };
    const failed = persist(state, res);
    if (failed) return failed;
    const out = { ok: true, code: res.code, state: projectTaskState(res.state), ledgerStatus: res.ledgerStatus, releasesSlot: res.releasesSlot };
    if (res.gate) out.gate = res.gate;
    // Only the claimant ever sees its lease token.
    if (msg.type === 'claim') out.leaseToken = res.state.lease.token;
    return out;
  }

  function get(chainId, taskId) {
    return projectTaskState(readState(chainId, taskId).state);
  }

  /** Leases this process granted that are past their expiry (for the orchestrator to release). */
  function expiredLeases(nowMs = now()) {
    const out = [];
    for (const [workerId, keys] of leasesByWorker) {
      for (const k of keys) {
        const [chainId, taskId] = k.split('\u0000');
        const { state } = readState(chainId, taskId);
        if (state?.lease && state.status === 'running' && nowMs >= state.lease.expiresAtMs) out.push({ chainId, taskId, workerId });
      }
    }
    return out;
  }

  return {
    schema: TASK_SCHEMA,
    ledgerSchema: REMOTE_JOB_SCHEMA,
    isDurable: Boolean(store.isDurable),
    offer,
    apply,
    get,
    activeClaims,
    expiredLeases,
    terminalStates: TASK_TERMINAL_STATES,
  };
}
