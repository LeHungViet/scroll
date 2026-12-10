// SCROLL 2.33 — decision audit classification (§76.3). Pure: maps one audit row (kind, decision,
// reason, tier, ok) to the verdict a reader needs and the id of the mechanism that decided.
export const AUDIT_VERDICTS = Object.freeze(['allowed', 'blocked', 'approval_required', 'halted']);
const GATE_REASONS = new Set(['agent_halted', 'tool_group_disabled', 'tool_group_unresolved', 'tool_gate_error', 'tool_gate_denied']);

export function classifyAuditDecision(row = {}) {
  const reason = row.reason != null ? String(row.reason) : null;
  const decision = row.decision != null ? String(row.decision) : null;
  const verdict = reason === 'agent_halted' ? 'halted'
    : (decision && /approv|hitl|pending|await/i.test(decision)) ? 'approval_required'
      : (row.kind === 'tool_call' && (decision === 'allow' || decision === 'allowed' || (row.ok === true && decision !== 'deny'))) ? 'allowed'
        : 'blocked';
  const tierTag = row.tier ? String(row.tier) : 'unclassified';
  const ruleId = row.kind === 'tool_call'
    ? (reason && GATE_REASONS.has(reason) ? `tool_gate.${reason}`
      : verdict === 'approval_required' ? `tool_policy.approval.${tierTag}`
        : verdict === 'allowed' ? `tool_policy.allow.${tierTag}`
          : `tool_policy.deny.${reason || tierTag}`)
    : row.kind === 'budget_deny' || row.kind === 'budget_halt' ? `budget.${reason || row.kind}`
      : row.kind === 'circuit_breaker' ? `breaker.${reason || 'tripped'}`
        : row.kind === 'hook_deny' ? 'hook.beforeTool'
          : `${row.kind}.${reason || decision || 'event'}`;
  return { verdict, ruleId };
}
