// SCROLL 2.33 — turn a real trace into an eval case (§79).
//
// The best eval cases come from real work that went wrong (or right) in production. This module
// builds a chat eval case (`agents/<name>/evals/chat/*.json`, §8 / runChatEvals) from one trace:
// the user's words, what the agent did and what happened afterwards. The case is recorded
// (`fixture.provenance: 'recorded'`, §30) and starts **ungraded** (§29): it asserts nothing until a
// person writes its checks. Contact details and secrets are redacted, and a case that still
// carries a secret, a host path or a forbidden string is refused, never written.
import crypto from 'node:crypto';
import { redactText, scanSensitive } from './redact.js';
import { scanTextForPackLeaks } from './pack.js';
import { normalizeTraceId } from './trace-id.js';

export const PROMOTED_CASE_SCHEMA = 'scroll-chat-eval-case/v1';

function slug(s) { return String(s).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64); }

/**
 * @param {{ traceId: string, transcriptRows: object[], trajectory?: object, outcomes?: object[],
 *   packVersion?: string|null, id?: string|null, forbiddenPatterns?: (string|RegExp)[],
 *   canaryStrings?: string[], now?: () => Date, maxReplyChars?: number }} input
 * @returns {{ ok: true, case: object } | { ok: false, error: string, rules?: string[] }}
 */
export function buildEvalCaseFromTrace({
  traceId,
  transcriptRows = [],
  trajectory = null,
  outcomes = [],
  packVersion = null,
  id = null,
  forbiddenPatterns = [],
  canaryStrings = [],
  now = () => new Date(),
  maxReplyChars = 2000,
} = {}) {
  const tid = normalizeTraceId(traceId);
  if (!tid) return { ok: false, error: 'ERR_TRACE_ID_INVALID' };
  const rows = transcriptRows.filter((r) => r && r.traceId === tid)
    .map((r, i) => ({ r, i })).sort((a, b) => String(a.r.ts || '').localeCompare(String(b.r.ts || '')) || a.i - b.i).map((x) => x.r);
  const users = rows.filter((r) => r.role === 'user');
  if (!users.length) return { ok: false, error: 'ERR_TRACE_TURN_NOT_FOUND', hint: 'the transcript has no user message for this trace (recorded before 2.33, or erased)' };
  const reply = rows.filter((r) => r.role === 'assistant').pop() || null;
  const steps = Array.isArray(trajectory?.steps) ? trajectory.steps : [];
  const tools = [...new Set(steps.filter((s) => s.kind === 'tool_call').map((s) => redactText(String(s.name || ''))).filter(Boolean))];
  // the file name never carries the trace id itself (a caller may have chosen it)
  const caseId = id ? slug(id) : `trace-${crypto.createHash('sha256').update(tid).digest('hex').slice(0, 12)}`;
  const c = {
    schema: PROMOTED_CASE_SCHEMA,
    id: caseId,
    // §29: a promoted case asserts nothing until a person writes its checks; the runner reports it
    // as ungraded, never as a pass. Remove `status` once `checks` / `expectTools` are filled in.
    status: 'ungraded',
    fixture: {
      provenance: 'recorded',
      source: {
        traceId: tid,
        recordedAt: users[0].ts || null,
        promotedAt: now().toISOString(),
        packVersion: packVersion || null,
        outcomes: outcomes.map((o) => ({ verdict: o.verdict, ...(o.score != null ? { score: o.score } : {}) })),
      },
    },
    turns: users.map((u) => ({ text: redactText(String(u.content || '')), checks: [] })),
    observed: {
      reply: reply ? redactText(String(reply.content || '')).slice(0, maxReplyChars) : null,
      tools,
      ...(steps.length ? { steps: steps.length, denied: steps.filter((s) => s.kind === 'policy_denied').length } : {}),
    },
    todo: 'Write checks (contains / not_contains / regex / max_len ...) or expectTools / forbidTools for each turn, then remove "status".',
  };
  // leak gate: whatever redaction missed must stop the case here, before it reaches a repository
  const text = JSON.stringify(c);
  const leaks = scanTextForPackLeaks(text, { forbiddenPatterns, canaryStrings });
  const sensitive = scanSensitive(c); // the whole case: text, reply, tool names, trace id, ids
  const rules = [...new Set([...leaks.map((f) => f.rule), ...sensitive.map((s) => s.rule)])].filter(Boolean);
  if (rules.length) return { ok: false, error: 'ERR_PROMOTE_TRACE_LEAK', rules };
  return { ok: true, case: c };
}
