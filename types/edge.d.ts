export const SCHEMA: string;
export const EDGE_PROTOCOL_VERSION: string;
export const CONTINUITY_WIRE_VERSION: string;
export const DEFAULT_REGION_C_MAX_CHARS: number;
export const DEFAULT_MAX_GUEST_SNIPPETS: number;
export const DEFAULT_MAX_SNIPPET_CHARS: number;

export type MemoryLane = 'external_guest' | 'workspace_team' | 'owner_private';
export type TaintLevel = 'untrusted_external' | 'internal_team' | 'trusted_owner';
export type ReleaseMode = 'off' | 'ask' | 'auto';

export const MEMORY_LANES: Readonly<{
  EXTERNAL_GUEST: 'external_guest';
  WORKSPACE_TEAM: 'workspace_team';
  OWNER_PRIVATE: 'owner_private';
}>;

export const LANE_RANK: Readonly<Record<MemoryLane, number>>;

export const TAINT_LEVELS: Readonly<{
  UNTRUSTED_EXTERNAL: 'untrusted_external';
  INTERNAL_TEAM: 'internal_team';
  TRUSTED_OWNER: 'trusted_owner';
}>;

export const RELEASE_MODES: Readonly<{
  OFF: 'off';
  ASK: 'ask';
  AUTO: 'auto';
}>;

export const PERSONAL_TAXONOMY: Record<string, { max_len?: number; always_load?: boolean; sensitivity?: string }>;
export const DEFAULT_POLICY: Record<string, unknown>;

export function fold(s: string): string;
export function tokens(s: string): string[];
export function taxonomyEntry(taxonomy: Record<string, unknown>, key: string): Record<string, unknown> | null;
export function findSecret(text: string): string | null;
export function redactSecrets(text: string): string;
export function looksLikeInstruction(text: string, extra?: string[]): boolean;

export function normalizeLane(lane: string, fallback?: MemoryLane): MemoryLane;
export function normalizeTaint(taint: string, fallback?: TaintLevel): TaintLevel;
export function normalizeReleaseMode(mode: string, fallback?: ReleaseMode): ReleaseMode;

export function computeAudienceClearance(opts?: {
  isOwner?: boolean;
  isStrictOwnerDm?: boolean;
  humanCount?: number | null;
  hasExternalGuest?: boolean;
  hasNonOwnerMember?: boolean;
  isGroup?: boolean;
  workspaceMatch?: boolean;
  verifiedWorkspaceMember?: boolean;
}): MemoryLane;

export function canReadLane(audienceClearance: MemoryLane, targetLane: MemoryLane): boolean;
export function defaultWriteLane(audienceClearance: MemoryLane): MemoryLane;
export function defaultWriteTaint(lane: MemoryLane, opts?: { isOwnerSender?: boolean }): TaintLevel;

export function requiresReleaseGate(opts: {
  sourceLane: MemoryLane;
  targetClearance: MemoryLane;
  releaseMode?: ReleaseMode;
  text?: string;
  extraInstructionPatterns?: string[];
}): {
  allowed: boolean;
  requiresApproval: boolean;
  crossBoundary: boolean;
  risk: string;
  reason: string;
};

export function evaluateL5WriteGuard(opts?: {
  isOwnerDm?: boolean;
  turnTainted?: boolean;
  hasOwnerVerbatimQuote?: boolean;
  requireQuote?: boolean;
  lessonText?: string;
  extraInstructionPatterns?: string[];
}): { allowed: boolean; queueForReview: boolean; reason: string };

export function evaluateContinuityWrite(opts: {
  streamId: string;
  sourceUpdateId: string;
  text: string;
  lane?: MemoryLane;
  taint?: TaintLevel;
  eventType?: string;
  basedOnSeq?: number | null;
  headSeq?: number | null;
  secretPolicy?: 'redact' | 'reject';
  maxChars?: number;
  extraInstructionPatterns?: string[];
}): Record<string, unknown>;

export function computeBlindIndexTokens(
  hmacKey: Buffer | string,
  text: string,
  opts?: { maxTokens?: number; minLen?: number; hexBytes?: number },
): string[];

export const BLIND_INDEX_VERSION_V2: string;
export const TOMBSTONE_HMAC_VERSION_V2: string;
export const BLIND_TOKEN_KINDS: Readonly<Record<string, string>>;
export function tokenizeForBlindIndexV2(
  text: string,
  opts?: Record<string, unknown>,
): Array<{ kind: string; token: string }>;
export function computeBlindIndexTokensV2(
  hmacKey: Buffer | string,
  text: string,
  opts?: Record<string, unknown>,
): unknown[];
export function computeSaltedTombstoneHmac(
  saltKey: Buffer | string,
  tier: string,
  canonicalInput: string,
  opts?: { hexBytes?: number },
): string;

export function sanitizeUntrustedData(text: string, opts?: { maxChars?: number }): string;

export function buildRegionCDeltaBlock(opts?: {
  streamId?: string;
  clearance?: MemoryLane;
  serverRev?: number;
  cursorSeq?: number;
  desk?: { lane?: MemoryLane; summary?: string; openLoops?: string[] } | null;
  events?: Array<Record<string, unknown>>;
  ownerSideMayBeNewer?: boolean;
  status?: string;
  maxChars?: number;
  maxGuestSnippets?: number;
  nonce?: string | null;
}): string;

export function validateObserveRequest(payload: unknown): { ok: boolean; error?: string; value?: Record<string, unknown> };
export function validateReleaseProposal(payload: unknown): { ok: boolean; error?: string; value?: Record<string, unknown> };
export function runEdgeZeroBleedConformance(backend: Record<string, unknown>): Promise<{
  ok: boolean;
  passed: number;
  checks: Array<{ id: string; name: string; passed: boolean }>;
}>;

export function runEdgeJobsConformance(hostAdapter: Record<string, unknown>): Promise<{
  ok: boolean;
  passed: number;
  checks: Array<{ id: string; name: string; passed: boolean }>;
}>;

// -- SCROLL 2.27: 10-Language i18n Kernel (`lib/job-i18n.js`) --
export type CoreUiLocale = 'en' | 'vi' | 'ko' | 'id';
export type BuiltinLocale = 'en' | 'vi' | 'ko' | 'id' | 'ja' | 'zh' | 'th' | 'fr' | 'de' | 'es';
/** @deprecated use `CoreUiLocale`; removed in 2.34.0 */
export type W24CoreUiLocale = CoreUiLocale;
/** @deprecated use `BuiltinLocale`; removed in 2.34.0 */
export type W24SupportedLocale = BuiltinLocale;

export const CORE_UI_LOCALES: readonly CoreUiLocale[];
export const BUILTIN_SUPPORTED_LOCALES: readonly BuiltinLocale[];
/** SCROLL 2.32 -- a host loads its own language list (normalized primary tags, `en` always kept). */
export function defineSupportedLocales(list: string[]): readonly string[];
/** @deprecated use `CORE_UI_LOCALES`; removed in 2.34.0 */
export const W24_CORE_UI_LOCALES: readonly W24CoreUiLocale[];
/** @deprecated use `BUILTIN_SUPPORTED_LOCALES` or `defineSupportedLocales`; removed in 2.34.0 */
export const W24_SUPPORTED_LOCALES: readonly W24SupportedLocale[];
export const DEFAULT_JOB_I18N_CATALOG: Readonly<Record<BuiltinLocale, Readonly<Record<string, string>>>>;
export const HANDOFF_DONE_CUES_BY_LOCALE: Readonly<Record<BuiltinLocale, readonly RegExp[]>>;
export const FIRST_PERSON_PROMISE_BY_LOCALE: Readonly<Record<BuiltinLocale, readonly RegExp[]>>;
export const PENDING_CONTEXT_PROMISE_BY_LOCALE: Readonly<Record<BuiltinLocale, readonly RegExp[]>>;

export function normalizeScrollLocale(raw: unknown, fallback?: string): string;
export function foldUnicodeText(str: unknown): string;
export function tokenizeUnicode(
  text: unknown,
  locale?: string,
  opts?: { includeBigrams?: boolean; maxTokens?: number },
): string[];
export function formatJobMessage(
  locale: unknown,
  key: string,
  params?: Record<string, unknown>,
  opts?: { catalog?: Record<string, Record<string, string>> | null },
): string;
export function getLocalePatterns(
  locale?: string | null,
  opts?: { extraLocalePacks?: Record<string, unknown> | null; includeAllLocales?: boolean },
): {
  locales: readonly string[];
  firstPersonPromise: RegExp[];
  pendingContextPromise: RegExp[];
  handoffDoneCues: RegExp[];
};

// -- SCROLL 2.27: Pure Multi-Day Job Policy & Wire Kernel (`lib/durable-jobs-pure.js`) --
export type DurableJobStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'reconciling'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type DurableWaitReason = 'timer' | 'requester' | 'owner_approval' | 'companion' | 'external' | 'authority';
export type TempoTier = 'micro' | 'sprint' | 'marathon';
export type AskKind = 'choice' | 'text' | 'handoff';
export type AskTargetRole = 'requester' | 'owner';
export type SteeringCommand = 'clarify' | 'amend' | 'pause' | 'resume' | 'cancel';

export const DURABLE_JOB_SCHEMA: 'scroll-job/v1';
export const JOB_WIRE_VERSION: 'scroll-job-wire/1';
export const DURABLE_JOB_STATUSES: readonly DurableJobStatus[];
export const DURABLE_TERMINAL_STATUSES: ReadonlySet<DurableJobStatus>;
export const DURABLE_WAIT_REASONS: readonly DurableWaitReason[];
export const TEMPO_TIERS: readonly TempoTier[];
export const ASK_KINDS: readonly AskKind[];
export const ASK_TARGET_ROLES: readonly AskTargetRole[];
export const STEERING_COMMANDS: readonly SteeringCommand[];
export const SPRINT_PROBE_SCHEDULE_SEC: readonly number[];
export const MARATHON_PROBE_SCHEDULE_SEC: readonly number[];
export const DEFAULT_JOB_BUDGET: Readonly<Record<string, number>>;
export const HARD_JOB_BUDGET_CEILING: Readonly<Record<string, number>>;
export const JOB_WAIT_MAX_SEC: number;
export const DEFAULT_INLINE_ASK_WAIT_SEC: number;
export const DEFAULT_MAX_ASKS_PER_HOUR: number;
export const DEFAULT_ASK_DEDUPE_WINDOW_MS: number;
export const DEFAULT_MAX_NUDGES: number;
export const SLICE_EXIT_TOOLS: readonly string[];
export const SLICE_NON_EXIT_TOOLS: readonly string[];
export const DURABLE_JOB_STATUS_TRANSITIONS: Readonly<Record<DurableJobStatus, ReadonlySet<DurableJobStatus>>>;
export const STATUS_TRANSITIONS: Readonly<Record<DurableJobStatus, ReadonlySet<DurableJobStatus>>>;
export const SCROLL_DURABLE_JOB_TOOL_SCHEMAS: readonly Record<string, unknown>[];

export function computeJobArgsHash(args: Record<string, unknown> | null | undefined): string;
export function normalizeJobBudget(raw?: Record<string, unknown>, opts?: { nowMs?: number }): Record<string, unknown>;
export function evaluateJobBudget(
  budget: Record<string, unknown> | null | undefined,
  opts?: { nowMs?: number; reserveUsd?: number },
): { allowed: boolean; code: string; reason?: string; retryNextDay?: boolean; statutoryEscalate?: boolean };
export function computeTempoTier(opts?: {
  createdAtMs?: number;
  nowMs?: number;
  requestedSleepSec?: number;
  hasYielded?: boolean;
}): TempoTier;
export function computeNextProbeDelaySec(opts?: {
  tempoTier?: TempoTier;
  negativeProbes?: number;
  pollAfterSec?: number | null;
  etaMs?: number | null;
  nowMs?: number;
  slaDeadlineMs?: number | null;
  jitterRatio?: number;
}): number;
export function isWithinQuietHours(nowMs: number, quietHours?: Record<string, unknown> | null): boolean;
export function nextNotificationWindowMs(
  nowMs: number,
  quietHours?: Record<string, unknown> | null,
  opts?: { urgent?: boolean },
): number;
export function detectPoliteBailout(
  replyText: string,
  opts?: {
    toolTraces?: unknown[];
    hasJobYield?: boolean;
    hasJobAsk?: boolean;
    hasJobComplete?: boolean;
    hasJobFail?: boolean;
    hasPendingToolStatus?: boolean;
    locale?: string | null;
    extraLocalePacks?: Record<string, unknown> | null;
    localePacks?: Record<string, unknown> | null;
    activeJob?: Record<string, unknown> | null;
    requireExplicitExit?: boolean;
  },
): { detected: boolean; code?: string; reason: string; explicitExitRequired?: boolean; localesChecked?: readonly string[] };
export function evaluateEffectiveAuthority(opts?: {
  job?: Record<string, unknown>;
  liveAuth?: Record<string, unknown> | null;
  nowMs?: number;
}): Record<string, unknown>;
export function evaluateSteeringPermission(opts?: {
  job?: Record<string, unknown>;
  actorId?: string;
  actorRole?: string | null;
  actorChannel?: string | null;
  commandKind?: SteeringCommand;
  requestedCapabilities?: string[];
}): Record<string, unknown>;
export function projectJobForAudience(
  job: Record<string, unknown>,
  opts?: {
    isOwner?: boolean;
    isGroup?: boolean;
    chatId?: string | null;
    locale?: string | null;
    catalog?: Record<string, Record<string, string>> | null;
  },
): Record<string, unknown> | null;
export function validateJobTransition(
  currentJob: Record<string, unknown>,
  actionOrEvent: string | Record<string, unknown>,
  ctx?: Record<string, unknown>,
): {
  ok: boolean;
  code: string;
  action?: string;
  from: string | null;
  to: string | null;
  nextRevision?: number;
  nextJobEpoch?: number;
  releasesLease?: boolean;
  waitingFor?: string | null;
  recommendedTarget?: string;
  reason?: string;
};
export function evaluateWakeSchedule(
  job?: Record<string, unknown>,
  opts?: {
    nowMs?: number;
    probeResult?: Record<string, unknown> | null;
    quietHours?: Record<string, unknown> | null;
    requestedSleepSec?: number | null;
    wakeAtMs?: number | null;
    pollAfterSec?: number | null;
    urgent?: boolean;
    jitterRatio?: number;
  },
): {
  shouldWakeNow: boolean;
  tempoTier: TempoTier;
  delaySec: number;
  negativeProbes: number;
  nextProbeAtMs: number;
  nextProbeAt: string;
  nextReviewAtMs: number;
  nextReviewAt: string;
  nextNotificationAtMs: number;
  nextNotificationAt: string;
  inQuietHoursNow: boolean;
  quietHoursDeferredNotification: boolean;
  reason: string;
};
export function formatDurableJobContextBlock(opts?: {
  job?: Record<string, unknown>;
  workLedger?: string[] | null;
  budgetRemaining?: Record<string, number> | null;
  steeringItems?: Array<string | Record<string, unknown>>;
  locale?: string | null;
  catalog?: Record<string, Record<string, string>> | null;
  maxChars?: number;
}): string;
export function evaluateSliceExitContract(opts?: {
  activeJob?: Record<string, unknown> | null;
  replyText?: string;
  toolCalls?: Array<string | Record<string, unknown>>;
  explicitHook?: string | Record<string, unknown> | null;
  locale?: string | null;
  localePacks?: Record<string, unknown> | null;
  extraLocalePacks?: Record<string, unknown> | null;
  hasPendingToolStatus?: boolean;
  toolTraces?: unknown[];
  requireExplicitExit?: boolean;
  allowStructuredDirectives?: boolean;
}): {
  ok: boolean;
  action: 'accept_exit' | 'accept_reply' | 'repair_slice';
  code: string;
  exitHook: string | null;
  hook: string | null;
  calledJobNotify: boolean;
  bailout: Record<string, unknown>;
  reason?: string;
};
export function extractStructuredJobDirectives(
  text: string,
  opts?: { maxDirectives?: number; maxBlockBytes?: number },
): {
  ok: boolean;
  wireVersion: 'scroll-job-wire/1';
  directives: Array<Record<string, unknown> & { tool: string; op: string; args: Record<string, unknown>; isExitHook: boolean }>;
  notifications: Array<Record<string, unknown> & { tool: string; op: string; args: Record<string, unknown>; isExitHook: boolean }>;
  explicitExit: (Record<string, unknown> & { tool: string; op: string; args: Record<string, unknown>; isExitHook: boolean }) | null;
  explicitHook: string | null;
  cleanText: string;
  cleanedText: string;
  errors: string[];
};

// -- SCROLL 2.27: Pure Autonomy Kernel (`lib/autonomy-pure.js`) --
export type AutonomyMode = 'off' | 'ask' | 'continue_in_background';
export type ErrorDisposition = 'retry_backoff' | 'park_waiting' | 'feed_llm_repair' | 'abort_job';

export const AUTONOMY_MODES: readonly AutonomyMode[];
export const ERROR_DISPOSITIONS: readonly ErrorDisposition[];
export const DEFAULT_AUTONOMY_CONFIG: Readonly<Record<string, unknown>>;
export const DEFAULT_GUI_OBSERVE_TOOLS: ReadonlySet<string>;
export const DEFAULT_GUI_MUTATION_TOOLS: ReadonlySet<string>;

export function validateAutonomyConfig(raw: unknown): { ok: boolean; errors: string[] };
export function resolveAutonomyConfig(raw?: Record<string, unknown> | null): Record<string, unknown>;
export function classifyToolErrorDisposition(errOrResult: unknown): {
  disposition: ErrorDisposition;
  errorClass: string;
  retryable: boolean;
  parkWaitingFor: string | null;
  reason: string;
};
export function buildContinuationWorkLedger(opts?: {
  immutableGoal?: string;
  doneCriteria?: string[];
  toolTraces?: Array<Record<string, unknown>>;
  attachments?: Array<Record<string, unknown>>;
  existingLines?: string[];
  maxLines?: number;
}): string[];
export function validateReObserveBeforeGuiAction(opts?: {
  checkpoint?: Record<string, unknown> | null;
  toolName?: string;
  args?: Record<string, unknown>;
  guiMutationTools?: Set<string> | string[];
  nowMs?: number;
  staleAfterMs?: number;
}): { allowed: boolean; code: string; reason?: string; reacquireAnchors?: unknown };
export function isGuiObserveTool(toolName: string, observeTools?: Set<string> | string[]): boolean;
export function buildMorningDigest(opts?: {
  jobs?: Array<Record<string, unknown>>;
  chatId?: string | null;
  isGroup?: boolean | null;
  nowMs?: number;
  quietHours?: Record<string, unknown> | null;
  minQuietAgeMs?: number;
  locale?: string | null;
  catalog?: Record<string, Record<string, string>> | null;
}): {
  shouldSend: boolean;
  reason: string;
  locale?: string;
  digestKey?: string;
  digestParams?: Record<string, unknown>;
  lineKey?: string;
  count?: number;
  items: Array<Record<string, unknown>>;
  text: string;
};
export function matchWakeCueCandidates(opts?: {
  text?: string;
  senderId?: string | null;
  chatId?: string | null;
  replyToMessageId?: string | null;
  openAsks?: Array<Record<string, unknown>>;
  jobs?: Array<Record<string, unknown>>;
  locale?: string | null;
  extraLocalePacks?: Record<string, unknown> | null;
  localePacks?: Record<string, unknown> | null;
}): {
  candidates: Array<Record<string, unknown>>;
  ambiguous: boolean;
  topCandidate: Record<string, unknown> | null;
};
export function computeDurableJobMetrics(opts?: {
  jobs?: Array<Record<string, unknown>>;
  outbox?: Array<Record<string, unknown>>;
  fairShareStats?: Record<string, unknown> | null;
  nowMs?: number;
}): Record<string, unknown>;

// SCROLL 2.32 -- canonical JSON + scroll-approval-proof/v1 pure verifier (sec 73)
export * from './approval-proof.d.ts';

// SCROLL 2.32 -- pure scroll-task/v1 hand-off protocol (sec 74)
export {
  TASK_SCHEMA, TASK_RESULT_SCHEMA, TASK_LEDGER_SCHEMA, TASK_MESSAGE_TYPES, TASK_VERDICTS, TASK_RISK_TIERS,
  TASK_BLOCKED_DISPOSITIONS, TASK_STATES, TASK_TERMINAL_STATES, TASK_ORCHESTRATOR_KINDS, TASK_RELEASE_REASONS,
  TASK_INPUT_TRUST, TASK_DEFAULT_MAX_HOPS, TASK_HARD_MAX_HOPS, TASK_DEFAULT_LEASE_MS, TASK_MIN_LEASE_MS,
  TASK_MAX_LEASE_MS, TASK_DEFAULT_PRIORITY, TASK_ENVELOPE_FIELDS, TASK_CONTRACT_FIELDS, TASK_INPUT_FIELDS,
  TASK_BUDGET_FIELDS, TASK_RESULT_FIELDS, isRiskWithin, computeTaskHash, validateTaskEnvelope, validateTaskResult,
  evaluateTaskResultGate, validateTaskMessage, applyTaskMessage,
} from './tasks.d.ts';
export type { TaskEnvelope, TaskResult, TaskMessage, TaskLifecycleState, TaskTransition } from './tasks.d.ts';

// SCROLL 2.32 -- host-registered schedule target kinds (`lib/scheduler-pure.js`).
export const CORE_SCHEDULE_TARGET_KINDS: readonly ('direct_message' | 'session_binding' | 'local_agent')[];
export const SCHEDULE_TARGET_KIND_RE: RegExp;
export function defineScheduleTargetKinds(hostKinds?: string[]): readonly string[];
export function validateScheduleTargetKind(kind: unknown, opts?: { targetKinds?: readonly string[] | null }): {
  ok: boolean;
  kind: string;
  deprecated: boolean;
  code: 'SCHEDULE_TARGET_KIND_OK' | 'SCHEDULE_TARGET_KIND_UNREGISTERED' | 'SCHEDULE_TARGET_KIND_DEPRECATED_BUILTIN';
};
