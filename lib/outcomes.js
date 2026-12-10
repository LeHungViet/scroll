// SCROLL 2.33 — delayed outcomes (§76, `scroll-delayed-outcome/v1`).
//
// What an always-on agent did is often judged long after the turn: the customer bought or
// complained days later, the owner rewrote the draft, the ticket was reopened. A delayed
// outcome attaches that result to the turn, tool call or job it is about (by traceId, turnId or
// jobId), so evaluation (§77), learning (§31.7) and goal progress (§80) can use real results.
//
// Storage reuses the hash-chained, file-locked audit log (§20.6): append-only, tamper-evident,
// verifiable with verifyAuditChain. Free text is redacted with the strict profile (§41.1) and
// the row is refused if anything sensitive remains. Unknown fields are refused, not dropped (§28).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createAuditChain } from './chat-telemetry.js';
import { redactText, redactValue, scanSensitive } from './redact.js';
import { normalizeTraceId } from './trace-id.js';

export const DELAYED_OUTCOME_SCHEMA = 'scroll-delayed-outcome/v1';
export const DELAYED_OUTCOME_VERDICTS = Object.freeze(['success', 'fail', 'edited', 'escalated', 'custom']);
export const DELAYED_OUTCOME_ACTOR_KINDS = Object.freeze(['human_reviewer', 'owner', 'customer', 'system', 'webhook', 'evaluator']);

const ALLOWED_FIELDS = new Set(['schema', 'idempotencyKey', 'target', 'verdict', 'score', 'reason', 'actor', 'observedAt', 'goalId', 'kpi', 'category', 'agentId', 'tenantId', 'deploymentId', 'evidenceRef']);
const NESTED_FIELDS = { target: new Set(['traceId', 'turnId', 'jobId']), actor: new Set(['kind', 'id']), kpi: new Set(['name', 'value']) };
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function err(code, extra = {}) { return { ok: false, error: code, ...extra }; }

/** Validate and normalize one outcome event. Returns { ok, outcome } or { ok: false, error, ... }. */
export function normalizeDelayedOutcome(event, { now = () => new Date() } = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return err('ERR_OUTCOME_INVALID');
  const rejected = Object.keys(event).filter((k) => !ALLOWED_FIELDS.has(k));
  for (const [k, allowed] of Object.entries(NESTED_FIELDS)) {
    const v = event[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const nk of Object.keys(v)) if (!allowed.has(nk)) rejected.push(`${k}.${nk}`);
  }
  if (rejected.length) return err('ERR_OUTCOME_FIELDS_UNKNOWN', { rejected });
  if (event.schema != null && event.schema !== DELAYED_OUTCOME_SCHEMA) return err('ERR_OUTCOME_SCHEMA', { expected: DELAYED_OUTCOME_SCHEMA });
  const t = event.target && typeof event.target === 'object' ? event.target : {};
  const target = {};
  for (const k of ['traceId', 'turnId', 'jobId']) {
    if (t[k] == null) continue;
    const v = normalizeTraceId(String(t[k]));
    if (!v) return err('ERR_OUTCOME_TARGET_INVALID', { field: `target.${k}` });
    target[k] = v;
  }
  if (!Object.keys(target).length) return err('ERR_OUTCOME_TARGET_REQUIRED');
  if (!DELAYED_OUTCOME_VERDICTS.includes(event.verdict)) return err('ERR_OUTCOME_VERDICT', { allowed: DELAYED_OUTCOME_VERDICTS });
  if (event.score != null && !(Number.isFinite(Number(event.score)) && Number(event.score) >= 0 && Number(event.score) <= 1)) return err('ERR_OUTCOME_SCORE', { range: [0, 1] });
  const a = event.actor && typeof event.actor === 'object' ? event.actor : null;
  if (!a || !DELAYED_OUTCOME_ACTOR_KINDS.includes(a.kind)) return err('ERR_OUTCOME_ACTOR', { allowedKinds: DELAYED_OUTCOME_ACTOR_KINDS });
  for (const k of ['idempotencyKey', 'goalId', 'agentId', 'tenantId', 'deploymentId']) {
    if (event[k] != null && !ID_RE.test(String(event[k]))) return err('ERR_OUTCOME_FIELD_INVALID', { field: k });
  }
  if (event.kpi != null) {
    const kp = event.kpi;
    if (!kp || typeof kp !== 'object' || !ID_RE.test(String(kp.name || '')) || !Number.isFinite(Number(kp.value))) return err('ERR_OUTCOME_KPI', { expected: '{ name, value: number }' });
  }
  const observedAt = event.observedAt != null ? new Date(event.observedAt) : null;
  if (observedAt && Number.isNaN(observedAt.getTime())) return err('ERR_OUTCOME_OBSERVED_AT');
  const reason = event.reason != null ? redactText(String(event.reason)).slice(0, 2000) : null;
  const category = event.category != null ? redactText(String(event.category)).slice(0, 120) : null;
  const outcome = {
    schema: DELAYED_OUTCOME_SCHEMA,
    outcomeId: `out_${crypto.randomBytes(8).toString('hex')}`,
    idempotencyKey: event.idempotencyKey != null ? String(event.idempotencyKey) : null,
    target,
    verdict: event.verdict,
    ...(event.score != null ? { score: Number(event.score) } : {}),
    ...(reason ? { reason } : {}),
    ...(category ? { category } : {}),
    actor: { kind: a.kind, ...(a.id != null ? { id: redactText(String(a.id)).slice(0, 120) } : {}) },
    ...(event.goalId != null ? { goalId: String(event.goalId) } : {}),
    ...(event.kpi != null ? { kpi: { name: String(event.kpi.name), value: Number(event.kpi.value) } } : {}),
    ...(event.agentId != null ? { agentId: String(event.agentId) } : {}),
    ...(event.tenantId != null ? { tenantId: String(event.tenantId) } : {}),
    ...(event.deploymentId != null ? { deploymentId: String(event.deploymentId) } : {}),
    ...(event.evidenceRef != null ? { evidenceRef: redactValue(event.evidenceRef) } : {}),
    observedAt: (observedAt || now()).toISOString(),
    recordedAt: now().toISOString(),
  };
  const leaks = scanSensitive(outcome);
  if (leaks.length) return err('ERR_OUTCOME_SENSITIVE', { findings: leaks.slice(0, 5) });
  return { ok: true, outcome };
}

/**
 * Append-only delayed-outcome ledger on a hash-chained file.
 * @param {{ filePath: string|null, now?: () => Date, defaults?: object }} opts
 */
export function createOutcomeLedger({ filePath = null, now = () => new Date(), defaults = {} } = {}) {
  // entries are strict-redacted before append; the chain must not re-redact them (no second pass)
  const chain = createAuditChain({ filePath, redact: null });
  let memory = [];
  let indexedSize = -1;
  const byKey = new Map();

  function rows() {
    if (!filePath) return memory;
    const size = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    if (size !== indexedSize) {
      memory = size ? fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && r.kind === 'delayed_outcome') : [];
      byKey.clear();
      for (const r of memory) if (r.outcome?.idempotencyKey) byKey.set(r.outcome.idempotencyKey, r.outcome);
      indexedSize = size;
    }
    return memory;
  }

  /** Record one outcome; the same idempotencyKey returns the stored one (deduplicated: true). */
  function record(event) {
    const merged = { ...defaults, ...event };
    const norm = normalizeDelayedOutcome(merged, { now });
    if (!norm.ok) return norm;
    rows();
    const key = norm.outcome.idempotencyKey;
    if (key && byKey.has(key)) {
      return { ok: true, deduplicated: true, outcome: byKey.get(key) };
    }
    // the idempotency check is repeated inside the file lock, so a second process cannot append the
    // same key between our read and our write
    const row = chain.append({ kind: 'delayed_outcome', outcome: norm.outcome }, key ? { dedupe: (r) => r?.kind === 'delayed_outcome' && r.outcome?.idempotencyKey === key } : {});
    if (row.duplicate) { rows(); return { ok: true, deduplicated: true, outcome: row.outcome }; }
    if (!filePath) memory.push(row);
    if (norm.outcome.idempotencyKey) byKey.set(norm.outcome.idempotencyKey, norm.outcome);
    // §28 read-back: the row must be on disk with the same id
    const stored = rows().find((r) => r.outcome?.outcomeId === norm.outcome.outcomeId);
    if (!stored) return err('ERR_OUTCOME_NOT_PERSISTED');
    return { ok: true, deduplicated: false, outcome: stored.outcome, auditSeq: stored.seq };
  }

  /** Outcomes matching every given filter (traceId / turnId / jobId / goalId / verdict / since). */
  function list({ traceId = null, turnId = null, jobId = null, goalId = null, verdict = null, since = null } = {}) {
    const sinceMs = since ? new Date(since).getTime() : null;
    return rows().map((r) => r.outcome).filter((o) => (
      (!traceId || o.target.traceId === traceId)
      && (!turnId || o.target.turnId === turnId)
      && (!jobId || o.target.jobId === jobId)
      && (!goalId || o.goalId === goalId)
      && (!verdict || o.verdict === verdict)
      && (sinceMs == null || new Date(o.recordedAt).getTime() >= sinceMs)
    ));
  }

  return { record, list, filePath };
}
