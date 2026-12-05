// SCROLL 2.32 -- `scroll-task/v1` + `scroll-task-result/v1`: the hand-off contract for multi-agent
// chains led by ONE orchestrator (an agent or a rule-based host engine, SPEC sec 9.2).
// Zero runtime dependencies, ZERO filesystem/network I/O, pure ASCII source (Node >= 20).
//
// The protocol defines an envelope, a result and six lifecycle messages. It deliberately adds no
// queue engine: task states ARE the `scroll-remote-job/v1` statuses, and identity/dedupe is the
// remote-job rule (same id + same hash = idempotent, same id + different hash = conflict).
// `applyTaskMessage` is a pure transition function; storage belongs to the host or to
// `createTaskLedger` (lib/task-ledger.js), which persists through the existing remote-job ledger.
import { computeJcsHash, isSha256Ref, CanonicalJsonError } from './canonical-json.js';
import { ERROR_DISPOSITIONS } from './autonomy-pure.js';

export const TASK_SCHEMA = 'scroll-task/v1';
export const TASK_RESULT_SCHEMA = 'scroll-task-result/v1';
export const TASK_LEDGER_SCHEMA = 'scroll-remote-job/v1';

export const TASK_MESSAGE_TYPES = Object.freeze(['offer', 'claim', 'progress', 'blocked', 'submit', 'release']);
export const TASK_VERDICTS = Object.freeze(['PASS', 'FAIL', 'UNGRADED']);
/** SPEC sec 21 risk tiers, lowest to highest. */
export const TASK_RISK_TIERS = Object.freeze(['read_only', 'reversible_write', 'external_comm', 'financial', 'destructive']);
/** SPEC sec 59 four-branch dispositions: the reason codes a `blocked` message carries. */
export const TASK_BLOCKED_DISPOSITIONS = ERROR_DISPOSITIONS;
/** Task states are exactly the `scroll-remote-job/v1` statuses (no new state machine vocabulary). */
export const TASK_STATES = Object.freeze(['accepted', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']);
export const TASK_TERMINAL_STATES = Object.freeze(['succeeded', 'failed', 'cancelled']);
export const TASK_ORCHESTRATOR_KINDS = Object.freeze(['agent', 'engine']);
export const TASK_RELEASE_REASONS = Object.freeze(['unable', 'lease_expired', 'recall', 'cancel']);
export const TASK_INPUT_TRUST = 'data-only';

export const TASK_DEFAULT_MAX_HOPS = 16;
export const TASK_HARD_MAX_HOPS = 64;
export const TASK_DEFAULT_LEASE_MS = 5 * 60_000;
export const TASK_MIN_LEASE_MS = 10_000;
export const TASK_MAX_LEASE_MS = 60 * 60_000;
export const TASK_DEFAULT_PRIORITY = 5;

export const TASK_ENVELOPE_FIELDS = Object.freeze([
  'v', 'taskId', 'chainId', 'hop', 'parentTaskId', 'capability', 'contract', 'inputs', 'maxRisk', 'budget', 'deadlineMs', 'lang',
]);
export const TASK_CONTRACT_FIELDS = Object.freeze(['goal', 'outputFormat', 'boundaries', 'tools']);
export const TASK_INPUT_FIELDS = Object.freeze(['ref', 'hash', 'trust', 'mediaType']);
export const TASK_BUDGET_FIELDS = Object.freeze(['maxUsd', 'maxTokens', 'maxActiveMinutes']);
export const TASK_RESULT_FIELDS = Object.freeze([
  'v', 'taskId', 'chainId', 'hop', 'taskHash', 'verdict', 'evidence', 'output', 'receipts', 'cost', 'submittedBy', 'submittedAtMs',
]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
const CAPABILITY_RE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const TOOL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const TERMINAL = new Set(TASK_TERMINAL_STATES);
const RISK_SET = new Set(TASK_RISK_TIERS);
const DISPOSITION_SET = new Set(TASK_BLOCKED_DISPOSITIONS);

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isText(v, max) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

function unknownKeys(obj, allowed) {
  const set = new Set(allowed);
  return Object.keys(obj).filter((k) => !set.has(k));
}

function freezeDeep(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function result(ok, code, extra = {}) {
  return { ok, code, ...extra };
}

/** Compare two risk tiers; returns true when `tier` is at or below `ceiling`. */
export function isRiskWithin(tier, ceiling) {
  const a = TASK_RISK_TIERS.indexOf(tier);
  const b = TASK_RISK_TIERS.indexOf(ceiling);
  return a >= 0 && b >= 0 && a <= b;
}

/** `sha256:` RFC 8785 hash of a normalized envelope: the task's dedupe identity. */
export function computeTaskHash(task) {
  return computeJcsHash(task);
}

/**
 * Validates and normalizes a `scroll-task/v1` envelope. Unknown fields anywhere are rejected
 * (`rejected[]`), never ignored. Returns `{ ok, code, errors, rejected, task, taskHash }`.
 */
export function validateTaskEnvelope(raw, { maxHops = TASK_DEFAULT_MAX_HOPS } = {}) {
  const errors = [];
  const rejected = [];
  if (!isObj(raw)) return result(false, 'ERR_TASK_MALFORMED', { errors: ['envelope must be an object'], rejected });
  rejected.push(...unknownKeys(raw, TASK_ENVELOPE_FIELDS));
  const hopCap = Math.min(TASK_HARD_MAX_HOPS, Number.isSafeInteger(maxHops) && maxHops > 0 ? maxHops : TASK_DEFAULT_MAX_HOPS);

  if (raw.v !== TASK_SCHEMA) errors.push(`v must be "${TASK_SCHEMA}"`);
  if (!isText(raw.taskId, 128) || !ID_RE.test(raw.taskId)) errors.push('taskId must be a stable id');
  if (!isText(raw.chainId, 128) || !ID_RE.test(raw.chainId)) errors.push('chainId must be a stable id');
  if (!Number.isSafeInteger(raw.hop) || raw.hop < 0) errors.push('hop must be an integer >= 0');
  else if (raw.hop > hopCap) errors.push(`hop exceeds the chain limit (${hopCap})`);
  const parent = raw.parentTaskId ?? null;
  if (parent !== null && (!isText(parent, 128) || !ID_RE.test(parent))) errors.push('parentTaskId must be an id or null');
  if (Number.isSafeInteger(raw.hop) && raw.hop === 0 && parent !== null) errors.push('a root task (hop 0) has no parentTaskId');
  if (Number.isSafeInteger(raw.hop) && raw.hop > 0 && parent === null) errors.push('a task with hop > 0 must name its parentTaskId');
  if (parent !== null && parent === raw.taskId) errors.push('a task cannot be its own parent');
  if (typeof raw.capability !== 'string' || !CAPABILITY_RE.test(raw.capability)) errors.push('capability must be a lowercase capability name');

  // Four-part contract (SPEC sec 9.1): goal, output format and boundaries are REQUIRED.
  let contract = null;
  if (!isObj(raw.contract)) {
    errors.push('contract must be an object { goal, outputFormat, boundaries, tools }');
  } else {
    rejected.push(...unknownKeys(raw.contract, TASK_CONTRACT_FIELDS).map((k) => `contract.${k}`));
    const c = raw.contract;
    if (!isText(c.goal, 4000)) errors.push('contract.goal is required');
    if (!isText(c.outputFormat, 2000)) errors.push('contract.outputFormat is required');
    const boundariesOk = isText(c.boundaries, 4000)
      || (Array.isArray(c.boundaries) && c.boundaries.length > 0 && c.boundaries.length <= 64 && c.boundaries.every((b) => isText(b, 500)));
    if (!boundariesOk) errors.push('contract.boundaries is required (text or non-empty list)');
    if (!Array.isArray(c.tools) || c.tools.length > 64 || !c.tools.every((t) => typeof t === 'string' && TOOL_RE.test(t))) {
      errors.push('contract.tools must be a list of tool or capability names (may be empty)');
    }
    contract = { goal: c.goal, outputFormat: c.outputFormat, boundaries: c.boundaries, tools: Array.isArray(c.tools) ? [...c.tools] : [] };
  }

  // Inputs are references with hashes, explicitly marked as data, never instructions.
  const inputs = [];
  if (raw.inputs !== undefined && !Array.isArray(raw.inputs)) errors.push('inputs must be a list');
  for (const [i, inp] of (Array.isArray(raw.inputs) ? raw.inputs : []).entries()) {
    if (!isObj(inp)) { errors.push(`inputs[${i}] must be an object`); continue; }
    rejected.push(...unknownKeys(inp, TASK_INPUT_FIELDS).map((k) => `inputs[${i}].${k}`));
    if (!isText(inp.ref, 512)) errors.push(`inputs[${i}].ref is required`);
    if (!isSha256Ref(inp.hash)) errors.push(`inputs[${i}].hash must be sha256:<hex>`);
    if (inp.trust !== TASK_INPUT_TRUST) errors.push(`inputs[${i}].trust must be "${TASK_INPUT_TRUST}"`);
    if (inp.mediaType !== undefined && !isText(inp.mediaType, 128)) errors.push(`inputs[${i}].mediaType must be text`);
    inputs.push({ ref: inp.ref, hash: inp.hash, trust: inp.trust, ...(inp.mediaType !== undefined ? { mediaType: inp.mediaType } : {}) });
  }
  if (inputs.length > 64) errors.push('at most 64 inputs');

  if (!RISK_SET.has(raw.maxRisk)) errors.push(`maxRisk must be one of ${TASK_RISK_TIERS.join(', ')}`);

  let budget = null;
  if (!isObj(raw.budget)) {
    errors.push('budget must be an object');
  } else {
    rejected.push(...unknownKeys(raw.budget, TASK_BUDGET_FIELDS).map((k) => `budget.${k}`));
    const b = raw.budget;
    budget = {};
    if (b.maxUsd !== undefined) { if (!Number.isFinite(b.maxUsd) || b.maxUsd < 0) errors.push('budget.maxUsd must be >= 0'); else budget.maxUsd = b.maxUsd; }
    if (b.maxTokens !== undefined) { if (!Number.isSafeInteger(b.maxTokens) || b.maxTokens < 0) errors.push('budget.maxTokens must be an integer >= 0'); else budget.maxTokens = b.maxTokens; }
    if (b.maxActiveMinutes !== undefined) { if (!Number.isSafeInteger(b.maxActiveMinutes) || b.maxActiveMinutes < 1) errors.push('budget.maxActiveMinutes must be an integer >= 1'); else budget.maxActiveMinutes = b.maxActiveMinutes; }
    if (!Object.keys(budget).length) errors.push('budget must cap at least one of maxUsd, maxTokens, maxActiveMinutes');
  }

  if (!Number.isSafeInteger(raw.deadlineMs) || raw.deadlineMs <= 0) errors.push('deadlineMs must be epoch milliseconds');
  if (typeof raw.lang !== 'string' || !LANG_RE.test(raw.lang)) errors.push('lang must be a BCP-47 tag');

  if (rejected.length) {
    return result(false, 'ERR_TASK_UNKNOWN_FIELD', { errors: [...errors, `unknown fields: ${rejected.join(', ')}`], rejected });
  }
  if (errors.length) return result(false, 'ERR_TASK_INVALID', { errors, rejected });

  const task = freezeDeep({
    v: TASK_SCHEMA,
    taskId: raw.taskId,
    chainId: raw.chainId,
    hop: raw.hop,
    parentTaskId: parent,
    capability: raw.capability,
    contract,
    inputs,
    maxRisk: raw.maxRisk,
    budget,
    deadlineMs: raw.deadlineMs,
    lang: raw.lang,
  });
  let taskHash;
  try {
    taskHash = computeTaskHash(task);
  } catch (err) {
    if (err instanceof CanonicalJsonError) return result(false, 'ERR_TASK_INVALID', { errors: [err.message], rejected });
    throw err;
  }
  return result(true, 'TASK_VALID', { errors: [], rejected: [], task, taskHash });
}

/**
 * Validates a `scroll-task-result/v1`. When `task` (+ `taskHash`) is given, the result must be
 * bound to that exact envelope. PASS and FAIL must carry evidence (SPEC sec 27/29); PASS must
 * carry an output; UNGRADED means no check ran.
 */
export function validateTaskResult(raw, { task = null, taskHash = null } = {}) {
  const errors = [];
  if (!isObj(raw)) return result(false, 'ERR_TASK_RESULT_MALFORMED', { errors: ['result must be an object'], rejected: [] });
  const rejected = unknownKeys(raw, TASK_RESULT_FIELDS);
  if (raw.v !== TASK_RESULT_SCHEMA) errors.push(`v must be "${TASK_RESULT_SCHEMA}"`);
  if (!isText(raw.taskId, 128)) errors.push('taskId is required');
  if (!isText(raw.chainId, 128)) errors.push('chainId is required');
  if (!Number.isSafeInteger(raw.hop) || raw.hop < 0) errors.push('hop is required');
  if (!isSha256Ref(raw.taskHash)) errors.push('taskHash must be sha256:<hex> of the envelope');
  if (!TASK_VERDICTS.includes(raw.verdict)) errors.push(`verdict must be one of ${TASK_VERDICTS.join(', ')}`);
  const evidence = Array.isArray(raw.evidence) ? raw.evidence : null;
  if (!evidence) errors.push('evidence must be a list');
  else {
    evidence.forEach((e, i) => {
      if (!isObj(e) || !isText(e.kind, 64) || !isText(e.ref, 1024)) errors.push(`evidence[${i}] needs { kind, ref }`);
      else if (e.hash !== undefined && !isSha256Ref(e.hash)) errors.push(`evidence[${i}].hash must be sha256:<hex>`);
    });
    if ((raw.verdict === 'PASS' || raw.verdict === 'FAIL') && evidence.length === 0) {
      errors.push(`${raw.verdict} must carry evidence of the check that ran`);
    }
  }
  if (raw.verdict === 'PASS' && (raw.output === undefined || raw.output === null)) errors.push('PASS must carry an output');
  if (!Array.isArray(raw.receipts) || !raw.receipts.every(isObj)) errors.push('receipts must be a list of objects');
  if (!isObj(raw.cost)) errors.push('cost must be an object');
  else {
    if (raw.cost.usd !== undefined && (!Number.isFinite(raw.cost.usd) || raw.cost.usd < 0)) errors.push('cost.usd must be >= 0');
    if (raw.cost.tokens !== undefined && (!Number.isSafeInteger(raw.cost.tokens) || raw.cost.tokens < 0)) errors.push('cost.tokens must be an integer >= 0');
    if (raw.cost.activeMs !== undefined && (!Number.isSafeInteger(raw.cost.activeMs) || raw.cost.activeMs < 0)) errors.push('cost.activeMs must be an integer >= 0');
  }
  if (!isText(raw.submittedBy, 200)) errors.push('submittedBy is required');
  if (!Number.isSafeInteger(raw.submittedAtMs) || raw.submittedAtMs <= 0) errors.push('submittedAtMs must be epoch milliseconds');

  let budgetExceeded = false;
  if (task && !errors.length) {
    if (raw.taskId !== task.taskId || raw.chainId !== task.chainId || raw.hop !== task.hop) errors.push('result is not for this task');
    const expectedHash = taskHash || computeTaskHash(task);
    if (raw.taskHash !== expectedHash) errors.push('result taskHash does not match the envelope');
    const b = task.budget || {};
    budgetExceeded = (b.maxUsd !== undefined && Number(raw.cost?.usd || 0) > b.maxUsd)
      || (b.maxTokens !== undefined && Number(raw.cost?.tokens || 0) > b.maxTokens)
      || (b.maxActiveMinutes !== undefined && Number(raw.cost?.activeMs || 0) > b.maxActiveMinutes * 60_000);
  }

  if (rejected.length) return result(false, 'ERR_TASK_RESULT_UNKNOWN_FIELD', { errors, rejected });
  if (errors.length) return result(false, 'ERR_TASK_RESULT_INVALID', { errors, rejected: [] });
  let resultHash;
  try {
    resultHash = computeJcsHash(raw);
  } catch (err) {
    if (err instanceof CanonicalJsonError) return result(false, 'ERR_TASK_RESULT_INVALID', { errors: [err.message], rejected: [] });
    throw err;
  }
  return result(true, 'TASK_RESULT_VALID', { errors: [], rejected: [], resultHash, budgetExceeded });
}

/**
 * Gate decision for a result (SPEC sec 29): at a REQUIRED gate UNGRADED counts as FAIL; at an
 * optional gate it stays UNGRADED. It is never coerced to PASS. An over-budget PASS fails a
 * required gate.
 */
export function evaluateTaskResultGate(res, { required = true, budgetExceeded = false } = {}) {
  const verdict = TASK_VERDICTS.includes(res?.verdict) ? res.verdict : 'UNGRADED';
  let countsAs = verdict;
  if (required && verdict === 'UNGRADED') countsAs = 'FAIL';
  if (required && verdict === 'PASS' && budgetExceeded) countsAs = 'FAIL';
  return Object.freeze({ verdict, countsAs, passed: countsAs === 'PASS', required: Boolean(required), budgetExceeded: Boolean(budgetExceeded) });
}

/** Validates the outer shape of a lifecycle message; type-specific rules live in `applyTaskMessage`. */
export function validateTaskMessage(msg) {
  const errors = [];
  if (!isObj(msg)) return result(false, 'ERR_TASK_MESSAGE_MALFORMED', { errors: ['message must be an object'] });
  if (msg.v !== TASK_SCHEMA) errors.push(`v must be "${TASK_SCHEMA}"`);
  if (!TASK_MESSAGE_TYPES.includes(msg.type)) errors.push(`type must be one of ${TASK_MESSAGE_TYPES.join(', ')}`);
  if (!isText(msg.taskId, 128) || !ID_RE.test(msg.taskId)) errors.push('taskId is required');
  if (!isText(msg.chainId, 128) || !ID_RE.test(msg.chainId)) errors.push('chainId is required');
  if (!isObj(msg.from) || !['orchestrator', 'worker'].includes(msg.from.role) || !isText(msg.from.id, 200)) {
    errors.push('from must be { role: "orchestrator" | "worker", id }');
  } else if (msg.from.role === 'orchestrator' && !TASK_ORCHESTRATOR_KINDS.includes(msg.from.kind)) {
    errors.push('an orchestrator is an "agent" or a rule-based "engine"');
  }
  if (!Number.isSafeInteger(msg.atMs) || msg.atMs <= 0) errors.push('atMs must be epoch milliseconds');
  if (errors.length) return result(false, 'ERR_TASK_MESSAGE_INVALID', { errors });
  return result(true, 'TASK_MESSAGE_VALID', { errors: [] });
}

function leaseValid(state, msg, nowMs) {
  const lease = state?.lease;
  if (!lease) return 'ERR_TASK_NO_LEASE';
  if (msg.from.role !== 'worker' || msg.from.id !== lease.holder) return 'ERR_TASK_NOT_LEASE_HOLDER';
  if (typeof msg.leaseToken !== 'string' || msg.leaseToken !== lease.token) return 'ERR_TASK_LEASE_TOKEN_MISMATCH';
  if (nowMs >= lease.expiresAtMs) return 'ERR_TASK_LEASE_EXPIRED';
  return null;
}

function clampLease(ms) {
  const n = Number.isSafeInteger(ms) ? ms : TASK_DEFAULT_LEASE_MS;
  return Math.max(TASK_MIN_LEASE_MS, Math.min(TASK_MAX_LEASE_MS, n));
}

/**
 * Pure lifecycle transition. `state` is null before the first `offer`.
 *
 * ctx:
 *   nowMs               caller's clock (required)
 *   leaseToken          fresh unguessable token for a `claim` (caller generates it)
 *   worker              `{ capabilities: [] }` of the claimant, from the host registry
 *   declaredCapacity    host-declared concurrent claims for the claimant (required for `claim`)
 *   activeClaims        claims the claimant currently holds (required for `claim`)
 *   maxHops             chain hop limit (default 16)
 *
 * Returns `{ ok, code, state, ledgerStatus, releasesSlot, idempotent? }`; on refusal the state is
 * returned unchanged.
 */
export function applyTaskMessage(state, msg, ctx = {}) {
  const nowMs = ctx.nowMs;
  const refuse = (code, reason) => ({ ok: false, code, reason, state, ledgerStatus: state?.status ?? null, releasesSlot: false });
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) return refuse('ERR_TASK_CLOCK_REQUIRED', 'Caller must supply nowMs.');
  const shape = validateTaskMessage(msg);
  if (!shape.ok) return { ...refuse(shape.code, shape.errors.join('; ')), errors: shape.errors };
  if (state && (state.taskId !== msg.taskId || state.chainId !== msg.chainId)) {
    return refuse('ERR_TASK_STATE_MISMATCH', 'Message is for another task.');
  }
  const next = (patch, code, extra = {}) => {
    const s = freezeDeep({ ...clone(state || {}), ...clone(patch), updatedAtMs: nowMs });
    return { ok: true, code, state: s, ledgerStatus: s.status, releasesSlot: false, ...extra };
  };

  // ---- offer: only the chain's orchestrator assigns work (SPEC sec 9.2) ----
  if (msg.type === 'offer') {
    if (msg.from.role !== 'orchestrator') {
      return refuse('ERR_TASK_AGENT_CANNOT_ASSIGN', 'Only the chain orchestrator offers work; agents never assign work to each other.');
    }
    const env = validateTaskEnvelope(msg.task, { maxHops: ctx.maxHops });
    if (!env.ok) return { ...refuse(env.code, env.errors.join('; ')), errors: env.errors, rejected: env.rejected };
    if (env.task.taskId !== msg.taskId || env.task.chainId !== msg.chainId) {
      return refuse('ERR_TASK_STATE_MISMATCH', 'Envelope ids do not match the message.');
    }
    if (state) {
      if (state.orchestrator?.id !== msg.from.id) {
        return refuse('ERR_TASK_NOT_CHAIN_ORCHESTRATOR', 'Another orchestrator owns this task.');
      }
      if (state.taskHash !== env.taskHash) {
        return refuse('ERR_TASK_CONFLICT', 'Same taskId with a different envelope (remote-job dedupe rule).');
      }
      return { ok: true, code: 'TASK_OFFER_IDEMPOTENT', idempotent: true, state, ledgerStatus: state.status, releasesSlot: false };
    }
    if (ctx.chainOrchestratorId && ctx.chainOrchestratorId !== msg.from.id) {
      return refuse('ERR_TASK_NOT_CHAIN_ORCHESTRATOR', 'This chain is led by another orchestrator.');
    }
    if (env.task.deadlineMs <= nowMs) return refuse('ERR_TASK_DEADLINE_PASSED', 'Deadline is already in the past.');
    const priority = Number.isSafeInteger(msg.priority) && msg.priority >= 0 && msg.priority <= 9 ? msg.priority : TASK_DEFAULT_PRIORITY;
    return next({
      v: TASK_SCHEMA,
      ledgerSchema: TASK_LEDGER_SCHEMA,
      taskId: env.task.taskId,
      chainId: env.task.chainId,
      hop: env.task.hop,
      parentTaskId: env.task.parentTaskId,
      capability: env.task.capability,
      maxRisk: env.task.maxRisk,
      deadlineMs: env.task.deadlineMs,
      taskHash: env.taskHash,
      task: env.task,
      orchestrator: { id: msg.from.id, kind: msg.from.kind },
      priority,
      status: 'accepted',
      lease: null,
      attempts: 0,
      blocked: null,
      progress: null,
      result: null,
      offeredAtMs: nowMs,
    }, 'TASK_OFFERED');
  }

  if (!state) return refuse('ERR_TASK_NOT_OFFERED', 'No offer exists for this task.');
  if (TERMINAL.has(state.status)) return refuse('ERR_TASK_TERMINAL', `Task is already ${state.status}.`);

  // ---- claim: lease within the host-declared capacity ----
  if (msg.type === 'claim') {
    if (msg.from.role !== 'worker') return refuse('ERR_TASK_CLAIM_NOT_WORKER', 'Only a worker claims a task.');
    if (state.status !== 'accepted' || state.lease) return refuse('ERR_TASK_NOT_CLAIMABLE', `Task is ${state.status}.`);
    if (nowMs >= state.deadlineMs) return refuse('ERR_TASK_DEADLINE_PASSED', 'Deadline has passed.');
    const caps = Array.isArray(ctx.worker?.capabilities) ? ctx.worker.capabilities : [];
    if (!caps.includes(state.capability)) return refuse('ERR_TASK_CAPABILITY_MISMATCH', `Worker lacks capability "${state.capability}".`);
    if (ctx.worker?.maxRisk !== undefined && !isRiskWithin(state.maxRisk, ctx.worker.maxRisk)) {
      return refuse('ERR_TASK_RISK_ABOVE_WORKER', 'Task risk exceeds what this worker may take.');
    }
    if (!Number.isSafeInteger(ctx.declaredCapacity) || ctx.declaredCapacity < 0) {
      return refuse('ERR_TASK_CAPACITY_UNDECLARED', 'The host has not declared a capacity for this worker.');
    }
    if (!Number.isSafeInteger(ctx.activeClaims) || ctx.activeClaims < 0) {
      return refuse('ERR_TASK_CAPACITY_UNDECLARED', 'The host must report the worker\'s active claims.');
    }
    if (ctx.activeClaims >= ctx.declaredCapacity) {
      return refuse('ERR_TASK_CAPACITY_EXCEEDED', `Worker holds ${ctx.activeClaims}/${ctx.declaredCapacity} claims.`);
    }
    if (typeof ctx.leaseToken !== 'string' || ctx.leaseToken.length < 16) {
      return refuse('ERR_TASK_LEASE_TOKEN_REQUIRED', 'Caller must supply an unguessable lease token.');
    }
    const leaseMs = clampLease(msg.leaseMs);
    return next({
      status: 'running',
      lease: { holder: msg.from.id, token: ctx.leaseToken, grantedAtMs: nowMs, expiresAtMs: Math.min(nowMs + leaseMs, state.deadlineMs) },
      attempts: (state.attempts || 0) + 1,
      blocked: null,
    }, 'TASK_CLAIMED');
  }

  // ---- progress: heartbeat that extends the lease ----
  if (msg.type === 'progress') {
    if (state.status !== 'running') return refuse('ERR_TASK_NOT_RUNNING', `Task is ${state.status}.`);
    const bad = leaseValid(state, msg, nowMs);
    if (bad) return refuse(bad, 'Lease check failed.');
    const leaseMs = clampLease(msg.leaseMs);
    const note = typeof msg.note === 'string' ? msg.note.slice(0, 500) : '';
    const percent = Number.isFinite(msg.percent) ? Math.max(0, Math.min(100, msg.percent)) : null;
    return next({
      lease: { ...state.lease, expiresAtMs: Math.min(nowMs + leaseMs, state.deadlineMs) },
      progress: { note, percent, atMs: nowMs },
    }, 'TASK_PROGRESS');
  }

  // ---- blocked: four-branch reason; releases the slot ----
  if (msg.type === 'blocked') {
    if (state.status !== 'running') return refuse('ERR_TASK_NOT_RUNNING', `Task is ${state.status}.`);
    const bad = leaseValid(state, msg, nowMs);
    if (bad) return refuse(bad, 'Lease check failed.');
    if (!DISPOSITION_SET.has(msg.disposition)) {
      return refuse('ERR_TASK_BLOCKED_REASON_INVALID', `disposition must be one of ${TASK_BLOCKED_DISPOSITIONS.join(', ')}`);
    }
    if (typeof msg.code !== 'string' || !CODE_RE.test(msg.code)) {
      return refuse('ERR_TASK_BLOCKED_REASON_INVALID', 'code must be an UPPER_SNAKE reason code');
    }
    const blocked = { disposition: msg.disposition, code: msg.code, detail: typeof msg.detail === 'string' ? msg.detail.slice(0, 500) : '', by: msg.from.id, atMs: nowMs };
    const status = msg.disposition === 'abort_job' ? 'failed' : 'accepted';
    const out = next({ status, lease: null, blocked }, 'TASK_BLOCKED');
    return { ...out, releasesSlot: true };
  }

  // ---- submit: result bound to the exact envelope ----
  if (msg.type === 'submit') {
    if (state.status !== 'running') return refuse('ERR_TASK_NOT_RUNNING', `Task is ${state.status}.`);
    const bad = leaseValid(state, msg, nowMs);
    if (bad) return refuse(bad, 'Lease check failed.');
    const check = validateTaskResult(msg.result, { task: state.task, taskHash: state.taskHash });
    if (!check.ok) return { ...refuse(check.code, check.errors.join('; ')), errors: check.errors, rejected: check.rejected };
    if (msg.result.submittedBy !== msg.from.id) return refuse('ERR_TASK_RESULT_INVALID', 'submittedBy must be the lease holder.');
    const gate = evaluateTaskResultGate(msg.result, { required: true, budgetExceeded: check.budgetExceeded });
    const out = next({
      status: gate.passed ? 'succeeded' : 'failed',
      lease: null,
      result: {
        verdict: msg.result.verdict,
        countsAs: gate.countsAs,
        budgetExceeded: check.budgetExceeded,
        resultHash: check.resultHash,
        cost: clone(msg.result.cost),
        submittedBy: msg.from.id,
        atMs: nowMs,
      },
    }, 'TASK_SUBMITTED');
    return { ...out, releasesSlot: true, gate };
  }

  // ---- release: worker gives the task back, or the orchestrator recalls/cancels ----
  if (msg.type === 'release') {
    if (!TASK_RELEASE_REASONS.includes(msg.reason)) {
      return refuse('ERR_TASK_RELEASE_REASON_INVALID', `reason must be one of ${TASK_RELEASE_REASONS.join(', ')}`);
    }
    if (msg.from.role === 'worker') {
      if (msg.reason !== 'unable') return refuse('ERR_TASK_RELEASE_REASON_INVALID', 'A worker releases with reason "unable".');
      if (state.status !== 'running') return refuse('ERR_TASK_NOT_RUNNING', `Task is ${state.status}.`);
      const bad = leaseValid(state, msg, nowMs);
      if (bad) return refuse(bad, 'Lease check failed.');
      return { ...next({ status: 'accepted', lease: null }, 'TASK_RELEASED'), releasesSlot: true };
    }
    if (state.orchestrator?.id !== msg.from.id) {
      return refuse('ERR_TASK_NOT_CHAIN_ORCHESTRATOR', 'Only the chain orchestrator recalls or cancels.');
    }
    if (msg.reason === 'cancel') {
      return { ...next({ status: 'cancelled', lease: null }, 'TASK_CANCELLED'), releasesSlot: Boolean(state.lease) };
    }
    if (msg.reason === 'lease_expired') {
      if (!state.lease) return refuse('ERR_TASK_NO_LEASE', 'There is no lease to expire.');
      if (nowMs < state.lease.expiresAtMs) return refuse('ERR_TASK_LEASE_ACTIVE', 'Lease has not expired yet.');
      return { ...next({ status: 'accepted', lease: null }, 'TASK_LEASE_EXPIRED'), releasesSlot: true };
    }
    if (msg.reason === 'recall') {
      if (state.status !== 'running' && state.status !== 'unknown') return refuse('ERR_TASK_NOT_RUNNING', `Task is ${state.status}.`);
      return { ...next({ status: 'accepted', lease: null }, 'TASK_RECALLED'), releasesSlot: Boolean(state.lease) };
    }
    return refuse('ERR_TASK_RELEASE_REASON_INVALID', 'An orchestrator releases with reason "recall", "lease_expired" or "cancel".');
  }

  return refuse('ERR_TASK_MESSAGE_INVALID', 'Unhandled message type.');
}
