// SCROLL 2.33 — flat trajectory of one trace (§76.2, `scroll-trajectory/v1`).
//
// A long-running agent's work for one request is spread over session events, audit rows, host
// telemetry and outcomes that arrive days later. `buildFlatTrajectory` turns everything that
// carries one traceId (§18.5) into a single time-ordered list of steps that a person, an online
// evaluator (§77) or a UI can read without walking nested structures. It is a pure function:
// callers pass the rows; `ScrollAgentHost.getTrajectory` reads them from the workspace.
import { redactValue } from './redact.js';

export const TRAJECTORY_SCHEMA = 'scroll-trajectory/v1';

/**
 * How each runtime event maps to a trajectory step kind, to the SPEC §18.1 event vocabulary and
 * to the OpenTelemetry GenAI operation it corresponds to (§18.4). Data, not code paths.
 */
export const TRAJECTORY_EVENT_MAP = Object.freeze({
  'turn.start': { kind: 'turn_start', spec: 'step_started', otel: 'invoke_agent' },
  'gen_ai.client.inference': { kind: 'model_call', spec: 'cost_update', otel: 'chat' },
  'tool.call': { kind: 'tool_call', spec: 'tool_result', otel: 'execute_tool' },
  'tool.gate_denied': { kind: 'policy_denied', spec: 'gate_request', otel: 'execute_tool' },
  'circuit_breaker.tripped': { kind: 'breaker', spec: 'error', otel: null },
  'budget.blocked': { kind: 'budget', spec: 'error', otel: null },
  'budget.halted': { kind: 'budget', spec: 'error', otel: null },
  'session.overflow_retry': { kind: 'retry', spec: 'state_update', otel: null },
  'grounding.self_healed': { kind: 'self_heal', spec: 'state_update', otel: null },
  'turn.escalated_to_job': { kind: 'handoff', spec: 'state_update', otel: 'invoke_agent' },
  'turn.complete': { kind: 'turn_end', spec: 'run_completed', otel: 'invoke_agent' },
});

const HOST_KIND = Object.freeze({
  turn: 'host_turn', turn_aborted: 'host_turn', turn_deduped: 'host_turn', turn_error: 'error',
  turn_refused_halted: 'halted', cron_tick: 'tick', cron_refused_halted: 'halted',
  cron_skipped_missed: 'tick', cron_skipped_precheck: 'tick',
});

const SOURCE_ORDER = { host: 0, events: 1, audit: 2, outcomes: 3 };
const DETAIL_SKIP = new Set(['ts', 'type', 'kind', 'traceId', 'conversationId', 'seq', 'prevHash', 'hash']);

function tsOf(row, key = 'ts') { const t = Date.parse(row?.[key] || ''); return Number.isFinite(t) ? t : null; }
function tokensOf(d) {
  // OTel GenAI dotted fields as the runtime emits them, then the camelCase usage shape
  const dotted = (Number(d?.['gen_ai.usage.input_tokens']) || 0) + (Number(d?.['gen_ai.usage.output_tokens']) || 0);
  if (dotted) return dotted;
  if (Number(d?.['gen_ai.usage.total_tokens'])) return Number(d['gen_ai.usage.total_tokens']);
  const u = d?.usage || d;
  const n = ['uncachedInputTokens', 'cachedInputTokens', 'inputTokens', 'outputTokens'].reduce((a, k) => a + (Number(u?.[k]) || 0), 0);
  return n || (Number(u?.providerTotalTokens) || null);
}
function detailOf(row) {
  const o = {};
  for (const [k, v] of Object.entries(row || {})) if (!DETAIL_SKIP.has(k)) o[k] = v;
  const red = redactValue(o);
  const s = JSON.stringify(red);
  return s && s.length > 600 ? { truncated: true, preview: s.slice(0, 600) } : red;
}

/**
 * @param {{ traceId: string, events?: object[], audit?: object[], outcomes?: object[], hostRows?: object[] }} input
 * @returns {{ schema: string, traceId: string, steps: object[], summary: object }}
 */
export function buildFlatTrajectory({ traceId, events = [], audit = [], outcomes = [], hostRows = [] } = {}) {
  if (!traceId) throw new Error('ERR_TRAJECTORY_TRACE_ID_REQUIRED');
  const raw = [];
  let n = 0;
  for (const r of hostRows) {
    if (r?.traceId !== traceId) continue;
    raw.push({ t: tsOf(r), src: 'host', i: n++, step: { kind: HOST_KIND[r.kind] || 'host_event', name: r.kind, ok: !/refused|error|aborted/.test(String(r.kind)), ...(r.durationMs != null ? { durationMs: Number(r.durationMs) } : {}), ...(r.usage ? { tokens: tokensOf(r.usage) } : {}), spec: null, otel: null, detail: detailOf(r) } });
  }
  for (const e of events) {
    if (e?.traceId !== traceId) continue;
    const m = TRAJECTORY_EVENT_MAP[e.type] || { kind: 'event', spec: 'state_update', otel: null };
    const ok = e.type === 'tool.call' ? Boolean(e.ok) : !['breaker', 'budget', 'policy_denied'].includes(m.kind);
    raw.push({ t: tsOf(e), src: 'events', i: n++, step: { kind: m.kind, name: e.tool || e.type, ok, ...(e.durationMs != null ? { durationMs: Number(e.durationMs) } : {}), ...(m.kind === 'model_call' ? { tokens: tokensOf(e) } : {}), ...(e.tier ? { riskTier: e.tier } : {}), spec: m.spec, otel: m.otel, detail: detailOf(e) } });
  }
  for (const a of audit) {
    if (a?.traceId !== traceId) continue;
    const auditOk = a.verdict ? a.verdict === 'allowed' : (a.ok !== false && a.decision !== 'deny');
    raw.push({ t: tsOf(a), src: 'audit', i: n++, step: { kind: 'policy_decision', name: a.tool || a.kind, ok: auditOk, ...(a.tier ? { riskTier: a.tier } : {}), ...(a.verdict ? { verdict: a.verdict } : {}), spec: 'gate_request', otel: null, detail: detailOf(a) } });
  }
  for (const o of outcomes) {
    if (o?.target?.traceId !== traceId) continue;
    raw.push({ t: tsOf(o, 'observedAt') ?? tsOf(o, 'recordedAt'), src: 'outcomes', i: n++, step: { kind: 'outcome', name: o.verdict, ok: o.verdict === 'success', verdict: o.verdict, ...(o.score != null ? { score: o.score } : {}), spec: 'state_update', otel: null, detail: detailOf({ outcomeId: o.outcomeId, category: o.category, reason: o.reason, actor: o.actor, goalId: o.goalId, kpi: o.kpi }) } });
  }
  raw.sort((a, b) => ((a.t ?? Infinity) - (b.t ?? Infinity)) || (SOURCE_ORDER[a.src] - SOURCE_ORDER[b.src]) || (a.i - b.i));
  const steps = raw.map((r, idx) => ({ stepIndex: idx, ts: r.t != null ? new Date(r.t).toISOString() : null, source: r.src, ...r.step }));
  const times = raw.map((r) => r.t).filter((t) => t != null);
  const summary = {
    steps: steps.length,
    modelCalls: steps.filter((s) => s.kind === 'model_call').length,
    toolCalls: steps.filter((s) => s.kind === 'tool_call').length,
    denied: steps.filter((s) => s.kind === 'policy_denied' || (s.kind === 'policy_decision' && s.ok === false)).length,
    errors: steps.filter((s) => ['error', 'breaker', 'budget', 'halted'].includes(s.kind)).length,
    // model calls only: the host row repeats the same usage as an aggregate
    tokens: steps.filter((s) => s.kind === 'model_call').reduce((a, s) => a + (Number(s.tokens) || 0), 0),
    firstTs: times.length ? new Date(Math.min(...times)).toISOString() : null,
    lastTs: times.length ? new Date(Math.max(...times)).toISOString() : null,
    durationMs: times.length ? Math.max(...times) - Math.min(...times) : 0,
    outcomes: steps.filter((s) => s.kind === 'outcome').map((s) => ({ verdict: s.verdict, ...(s.score != null ? { score: s.score } : {}) })),
  };
  return { schema: TRAJECTORY_SCHEMA, traceId, steps, summary };
}
