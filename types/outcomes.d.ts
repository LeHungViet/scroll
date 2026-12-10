// SCROLL 2.33 -- delayed outcomes, flat trajectories, decision audit (sec 76).

export const DELAYED_OUTCOME_SCHEMA: 'scroll-delayed-outcome/v1';
export const DELAYED_OUTCOME_VERDICTS: readonly ['success', 'fail', 'edited', 'escalated', 'custom'];
export const DELAYED_OUTCOME_ACTOR_KINDS: readonly string[];
export interface DelayedOutcomeEvent {
  idempotencyKey?: string;
  target: { traceId?: string; turnId?: string; jobId?: string };
  verdict: 'success' | 'fail' | 'edited' | 'escalated' | 'custom';
  score?: number;
  reason?: string;
  category?: string;
  actor: { kind: 'human_reviewer' | 'owner' | 'customer' | 'system' | 'webhook' | 'evaluator'; id?: string };
  observedAt?: string;
  goalId?: string;
  kpi?: { name: string; value: number };
  agentId?: string;
  tenantId?: string;
  deploymentId?: string;
  evidenceRef?: unknown;
}
export interface DelayedOutcome extends DelayedOutcomeEvent { schema: 'scroll-delayed-outcome/v1'; outcomeId: string; recordedAt: string; observedAt: string; }
export type OutcomeResult =
  | { ok: true; deduplicated: boolean; outcome: DelayedOutcome; auditSeq?: number }
  | { ok: false; error: string; [k: string]: unknown };
export function normalizeDelayedOutcome(event: unknown, opts?: { now?: () => Date }): { ok: true; outcome: DelayedOutcome } | { ok: false; error: string; [k: string]: unknown };
export function createOutcomeLedger(opts?: { filePath?: string | null; now?: () => Date; defaults?: Partial<DelayedOutcomeEvent> }): {
  record(event: DelayedOutcomeEvent): OutcomeResult;
  list(filter?: { traceId?: string; turnId?: string; jobId?: string; goalId?: string; verdict?: string; since?: string }): DelayedOutcome[];
  filePath: string | null;
};

export const TRAJECTORY_SCHEMA: 'scroll-trajectory/v1';
export const TRAJECTORY_EVENT_MAP: Readonly<Record<string, { kind: string; spec: string; otel: string | null }>>;
export interface TrajectoryStep {
  stepIndex: number;
  ts: string | null;
  source: 'host' | 'events' | 'audit' | 'outcomes';
  kind: string;
  name: string;
  ok: boolean;
  durationMs?: number;
  tokens?: number | null;
  riskTier?: string;
  verdict?: string;
  score?: number;
  spec: string | null;
  otel: string | null;
  detail: unknown;
}
export interface FlatTrajectory {
  schema: 'scroll-trajectory/v1';
  traceId: string;
  steps: TrajectoryStep[];
  summary: { steps: number; modelCalls: number; toolCalls: number; denied: number; errors: number; tokens: number; firstTs: string | null; lastTs: string | null; durationMs: number; outcomes: Array<{ verdict: string; score?: number }> };
}
export function buildFlatTrajectory(input: { traceId: string; events?: object[]; audit?: object[]; outcomes?: object[]; hostRows?: object[] }): FlatTrajectory;
export function isSensitiveKey(key: string): boolean;

export const AUDIT_VERDICTS: readonly ['allowed', 'blocked', 'approval_required', 'halted'];
export function classifyAuditDecision(row: { kind?: string; decision?: string; reason?: string; tier?: string; ok?: boolean }): { verdict: 'allowed' | 'blocked' | 'approval_required' | 'halted'; ruleId: string };
