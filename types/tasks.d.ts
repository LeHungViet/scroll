// SCROLL 2.32 -- `scroll-task/v1` + `scroll-task-result/v1` (SPEC sec 74).

export const TASK_SCHEMA: 'scroll-task/v1';
export const TASK_RESULT_SCHEMA: 'scroll-task-result/v1';
export const TASK_LEDGER_SCHEMA: 'scroll-remote-job/v1';
export type TaskMessageType = 'offer' | 'claim' | 'progress' | 'blocked' | 'submit' | 'release';
export type TaskVerdict = 'PASS' | 'FAIL' | 'UNGRADED';
export type TaskRiskTier = 'read_only' | 'reversible_write' | 'external_comm' | 'financial' | 'destructive';
export type TaskBlockedDisposition = 'retry_backoff' | 'park_waiting' | 'feed_llm_repair' | 'abort_job';
export type TaskState = 'accepted' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export type TaskOrchestratorKind = 'agent' | 'engine';
export type TaskReleaseReason = 'unable' | 'lease_expired' | 'recall' | 'cancel';

export const TASK_MESSAGE_TYPES: readonly TaskMessageType[];
export const TASK_VERDICTS: readonly TaskVerdict[];
export const TASK_RISK_TIERS: readonly TaskRiskTier[];
export const TASK_BLOCKED_DISPOSITIONS: readonly TaskBlockedDisposition[];
export const TASK_STATES: readonly TaskState[];
export const TASK_TERMINAL_STATES: readonly TaskState[];
export const TASK_ORCHESTRATOR_KINDS: readonly TaskOrchestratorKind[];
export const TASK_RELEASE_REASONS: readonly TaskReleaseReason[];
export const TASK_INPUT_TRUST: 'data-only';
export const TASK_DEFAULT_MAX_HOPS: number;
export const TASK_HARD_MAX_HOPS: number;
export const TASK_DEFAULT_LEASE_MS: number;
export const TASK_MIN_LEASE_MS: number;
export const TASK_MAX_LEASE_MS: number;
export const TASK_DEFAULT_PRIORITY: number;
export const TASK_ENVELOPE_FIELDS: readonly string[];
export const TASK_CONTRACT_FIELDS: readonly string[];
export const TASK_INPUT_FIELDS: readonly string[];
export const TASK_BUDGET_FIELDS: readonly string[];
export const TASK_RESULT_FIELDS: readonly string[];

export interface TaskEnvelope {
  v: 'scroll-task/v1';
  taskId: string;
  chainId: string;
  hop: number;
  parentTaskId: string | null;
  capability: string;
  contract: { goal: string; outputFormat: string; boundaries: string | string[]; tools: string[] };
  inputs: Array<{ ref: string; hash: string; trust: 'data-only'; mediaType?: string }>;
  maxRisk: TaskRiskTier;
  budget: { maxUsd?: number; maxTokens?: number; maxActiveMinutes?: number };
  deadlineMs: number;
  lang: string;
}

export interface TaskResult {
  v: 'scroll-task-result/v1';
  taskId: string;
  chainId: string;
  hop: number;
  taskHash: string;
  verdict: TaskVerdict;
  evidence: Array<{ kind: string; ref: string; hash?: string; [k: string]: unknown }>;
  output?: unknown;
  receipts: Array<Record<string, unknown>>;
  cost: { usd?: number; tokens?: number; activeMs?: number };
  submittedBy: string;
  submittedAtMs: number;
}

export interface TaskMessage {
  v: 'scroll-task/v1';
  type: TaskMessageType;
  taskId: string;
  chainId: string;
  from: { role: 'orchestrator'; id: string; kind: TaskOrchestratorKind } | { role: 'worker'; id: string };
  atMs: number;
  task?: TaskEnvelope;
  priority?: number;
  leaseMs?: number;
  leaseToken?: string;
  note?: string;
  percent?: number;
  disposition?: TaskBlockedDisposition;
  code?: string;
  detail?: string;
  result?: TaskResult;
  reason?: TaskReleaseReason;
}

export interface TaskLifecycleState {
  v: 'scroll-task/v1';
  ledgerSchema: 'scroll-remote-job/v1';
  taskId: string;
  chainId: string;
  hop: number;
  parentTaskId: string | null;
  capability: string;
  maxRisk: TaskRiskTier;
  deadlineMs: number;
  taskHash: string;
  task: TaskEnvelope;
  orchestrator: { id: string; kind: TaskOrchestratorKind };
  priority: number;
  status: TaskState;
  lease: { holder: string; token?: string; grantedAtMs: number; expiresAtMs: number } | null;
  attempts: number;
  blocked: { disposition: TaskBlockedDisposition; code: string; detail: string; by: string; atMs: number } | null;
  progress: { note: string; percent: number | null; atMs: number } | null;
  result: { verdict: TaskVerdict; countsAs: TaskVerdict; budgetExceeded: boolean; resultHash: string; cost: Record<string, number>; submittedBy: string; atMs: number } | null;
  offeredAtMs: number;
  updatedAtMs: number;
}

export interface TaskTransition {
  ok: boolean;
  code: string;
  reason?: string;
  state: TaskLifecycleState | null;
  ledgerStatus: TaskState | null;
  releasesSlot: boolean;
  idempotent?: boolean;
  errors?: string[];
  rejected?: string[];
  gate?: { verdict: TaskVerdict; countsAs: TaskVerdict; passed: boolean; required: boolean; budgetExceeded: boolean };
}

export function isRiskWithin(tier: string, ceiling: string): boolean;
export function computeTaskHash(task: TaskEnvelope): string;
export function validateTaskEnvelope(raw: unknown, opts?: { maxHops?: number }): {
  ok: boolean; code: string; errors: string[]; rejected: string[]; task?: Readonly<TaskEnvelope>; taskHash?: string;
};
export function validateTaskResult(raw: unknown, opts?: { task?: TaskEnvelope | null; taskHash?: string | null }): {
  ok: boolean; code: string; errors: string[]; rejected: string[]; resultHash?: string; budgetExceeded?: boolean;
};
export function evaluateTaskResultGate(result: { verdict?: string } | null, opts?: { required?: boolean; budgetExceeded?: boolean }): {
  verdict: TaskVerdict; countsAs: TaskVerdict; passed: boolean; required: boolean; budgetExceeded: boolean;
};
export function validateTaskMessage(msg: unknown): { ok: boolean; code: string; errors: string[] };
export function applyTaskMessage(state: TaskLifecycleState | null, msg: TaskMessage, ctx: {
  nowMs: number;
  leaseToken?: string;
  worker?: { capabilities: string[]; maxRisk?: TaskRiskTier };
  declaredCapacity?: number;
  activeClaims?: number;
  maxHops?: number;
  chainOrchestratorId?: string | null;
}): TaskTransition;

export function projectTaskState(state: TaskLifecycleState | null): TaskLifecycleState | null;
export function createTaskLedger(opts: {
  ledger?: unknown;
  filePath?: string | null;
  tenantId?: string;
  capacityOf: (workerId: string) => number;
  workerOf?: (workerId: string) => { capabilities: string[]; maxRisk?: TaskRiskTier } | null;
  activeClaimsOf?: (workerId: string) => number;
  now?: () => number;
  maxHops?: number;
}): {
  schema: 'scroll-task/v1';
  ledgerSchema: 'scroll-remote-job/v1';
  isDurable: boolean;
  offer(msg: TaskMessage): TaskTransition;
  apply(msg: TaskMessage): TaskTransition & { leaseToken?: string };
  get(chainId: string, taskId: string): TaskLifecycleState | null;
  activeClaims(workerId: string): number;
  expiredLeases(nowMs?: number): Array<{ chainId: string; taskId: string; workerId: string }>;
  terminalStates: readonly TaskState[];
};
