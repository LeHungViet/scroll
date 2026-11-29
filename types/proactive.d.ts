// SCROLL 2.21 TypeScript declarations for `@agentpro/scroll/proactive` (sec 70 Global Proactive Attention Engine).

export type SignalStatus = 'active' | 'resolved' | 'retracted';
export type AudienceScope = 'owner_dm' | 'room_scoped';
export type SignalPriority = 'P0' | 'P1' | 'P2' | 'P3';
export type DeliveryMode = 'direct' | 'pool' | 'trigger' | 'anchor' | 'immediate';
export type OutboxStatus = 'claimed' | 'accepted_by_provider' | 'failed' | 'unknown';
export type EntityKind = 'org' | 'person' | 'project' | 'loc' | 'slot' | 'inv' | 'chat' | 'app' | 'asset' | 'topic' | 'ref';
export type SemanticKind = 'event' | 'state' | 'task' | 'alert' | 'observation' | 'reminder';

export interface CanonicalEntityRef {
  kind: EntityKind;
  id: string;
  key: string;
  label?: string;
}

export interface SignalTimeSpan {
  startAt: number | null;
  endAt: number | null;
  deadlineAt: number | null;
}

export interface SignalFocusContext {
  blocksFocus: boolean;
  deferOnFocus: boolean;
  location: string | null;
}

export interface SignalSemantics {
  kind: SemanticKind;
  salience: number;
  textSimhash64: string;
  numericSignature: string;
}

export interface SignalProvenance {
  authGrade: string;
  trustedSource: boolean;
}

export interface SignalEnvelopeV2 {
  schema: 'scroll-signal/v2';
  signalId: string;
  producerId: string;
  sourceEventId: string;
  factId: string;
  revision: string | number;
  status: SignalStatus;
  observedAt: number;
  expiresAt: number;
  tenantId: string;
  agentId: string;
  audienceScope: AudienceScope;
  roomId: string | null;
  audienceKey: string;
  subjectKey: string;
  occurrenceKey: string;
  materialDeltaKey: string;
  noticePurpose: string;
  dedupeKey: string;
  entities: CanonicalEntityRef[];
  timeSpan: SignalTimeSpan;
  focusContext: SignalFocusContext;
  semantics: SignalSemantics;
  priority: SignalPriority;
  summary: string;
  permalink: string | null;
  provenance: SignalProvenance;
  caseKey?: string;
  frozenAction?: Record<string, unknown>;
}

export interface OutboxRecord {
  schema: 'scroll-outbox/v1';
  outboxId: string;
  tenantId: string;
  agentId: string;
  audienceScope: AudienceScope;
  roomId: string | null;
  audienceKey: string;
  dedupeKey: string;
  noticePurpose: string;
  subjectKey: string | null;
  occurrenceKey: string | null;
  materialDeltaKey: string | null;
  severity: string | null;
  signalIds: string[];
  summary: string | null;
  status: OutboxStatus;
  providerMessageId: string | null;
  chatId: string | null;
  error: string | null;
  claimedAt: number;
  confirmedAt: number | null;
  updatedAt: number;
}

export interface CrossAgentGrant {
  fromAgentId: string;
  toAgentId: string;
  tenantId?: string;
  audienceScope: AudienceScope;
  roomId?: string | null;
  expiresAt?: number | null;
}

export interface AudienceScopeTarget {
  tenantId: string;
  agentId: string;
  audienceScope: AudienceScope;
  roomId?: string | null;
  crossAgentGrants?: CrossAgentGrant[];
  nowMs?: number;
}

export interface ProactiveStoreInterface {
  readonly filePath?: string | null;
  upsertSignal(
    envelope: Record<string, unknown>,
    opts?: {
      hostStamp?: { tenantId?: string; agentId?: string; audienceScope?: AudienceScope; roomId?: string | null } | null;
      nowMs?: number;
      aliasMap?: Record<string, string> | Map<string, string> | null;
    },
  ): { ok: true; idempotent: boolean; updated: boolean; signal: SignalEnvelopeV2 };
  retractSignal(opts: {
    tenantId: string;
    agentId: string;
    subjectKey?: string | null;
    signalId?: string | null;
    reason?: string;
    nowMs?: number;
  }): { ok: boolean; code?: string; retractedCount: number; signalIds: string[] };
  pruneExpired(nowMs?: number): { ok: true; prunedCount: number; prunedIds: string[] };
  listActiveSignals(targetScope: AudienceScopeTarget, opts?: { nowMs?: number; limit?: number }): SignalEnvelopeV2[];
  claimOutboxSlot(req: {
    tenantId: string;
    agentId: string;
    audienceKey: string;
    dedupeKey: string;
    noticePurpose?: string;
    subjectKey?: string | null;
    occurrenceKey?: string | null;
    materialDeltaKey?: string | null;
    severity?: string | null;
    signalIds?: string[];
    summary?: string | null;
    nowMs?: number;
  }): {
    claimed: boolean;
    outboxId?: string;
    code?: string;
    existingStatus?: OutboxStatus | null;
    providerMessageId?: string | null;
    record?: OutboxRecord;
  };
  confirmOutboxDelivery(
    outboxId: string,
    receipt: { providerMessageId: string; chatId?: string | null; nowMs?: number },
  ): { ok: boolean; code?: string; reason?: string; idempotent?: boolean; existingProviderMessageId?: string | null; record?: OutboxRecord };
  markOutboxResult(
    outboxId: string,
    result: { status?: 'failed' | 'unknown'; error?: string | null; nowMs?: number },
  ): { ok: boolean; code?: string; ignoredAlreadyConfirmed?: boolean; record?: OutboxRecord };
  listRecentOutbound(targetScope: AudienceScopeTarget, opts?: { windowMs?: number; nowMs?: number; limit?: number }): OutboxRecord[];
  appendDecision(record: Record<string, unknown>, opts?: { nowMs?: number }): { ok: true; decision: Record<string, unknown> };
  listDecisions(targetScope: AudienceScopeTarget, opts?: { limit?: number; nowMs?: number }): Array<Record<string, unknown>>;
  getOutboxEntry?(outboxId: string): OutboxRecord | null;
  getSignal?(signalId: string): SignalEnvelopeV2 | null;
  compact?(opts?: { nowMs?: number }): { ok: boolean; compacted: boolean; records?: number };
}

export const PROACTIVE_SIGNAL_SCHEMA: 'scroll-signal/v2';
export const PROACTIVE_OUTBOX_SCHEMA: 'scroll-outbox/v1';
export const SIGNAL_STATUSES: readonly SignalStatus[];
export const AUDIENCE_SCOPES: readonly AudienceScope[];
export const ENTITY_KINDS: readonly EntityKind[];
export const SEMANTIC_KINDS: readonly SemanticKind[];
export const SIGNAL_PRIORITIES: readonly SignalPriority[];
export const DELIVERY_MODES: readonly DeliveryMode[];
export const SCHEDULER_DELIVERY_MODES: readonly DeliveryMode[];
export const OUTBOX_STATUSES: readonly OutboxStatus[];
export const DEFAULT_DIRECT_SEND_TOOLS: readonly string[];
export const DEFAULT_PERMALINK_ALLOWLIST: readonly string[];
export const PROACTIVE_STORE_METHODS: readonly string[];
export const DEFAULT_BILLING_PROXIES: readonly string[];
export const DEFAULT_CATEGORY_MULTIPLIERS: Readonly<Record<string, number>>;
export const ALERTS_CALLBACK_NAMESPACE: string;

export function canonicalizeEntityRef(
  ref: string | { kind?: string; id?: string; label?: string },
  opts?: { aliasMap?: Record<string, string> | Map<string, string> | null },
): CanonicalEntityRef | null;
export function computeMaterialDeltaKey(opts?: {
  stage?: string | null;
  deadlineAt?: number | string | null;
  startAt?: number | string | null;
  endAt?: number | string | null;
  amount?: number | { currency?: string; value?: number } | null;
  severity?: string | null;
  status?: string | null;
  extra?: unknown;
}): string;
export function buildOutboundDedupeKey(opts: {
  subjectKey: string;
  occurrenceKey?: string;
  materialDeltaKey?: string;
  noticePurpose?: string;
}): string;
export function redactSensitivePayload(text: string, opts?: { maxChars?: number }): string;
export function extractStructuredFactKeys(text: string): { slots: string[]; refs: string[]; urls: string[] };
export function numericSeparatedBigramSimhash(text: string): { textSimhash64: string; numericSignature: string };
export function hammingDistance64(hexA: string, hexB: string): number;
export function makeAudienceKey(opts?: { audienceScope?: AudienceScope; roomId?: string | null }): string;
export function parseAudienceKey(audienceKey: string): { audienceScope: AudienceScope; roomId: string | null } | null;
export function validateSignalEnvelope(raw: Record<string, unknown>, opts?: { nowMs?: number }): { ok: boolean; errors: string[] };
export function normalizeSignalEnvelope(
  raw: Record<string, unknown>,
  opts?: {
    nowMs?: number;
    hostStamp?: { tenantId?: string; agentId?: string; audienceScope?: AudienceScope; roomId?: string | null } | null;
    aliasMap?: Record<string, string> | Map<string, string> | null;
    permalinkAllowlist?: readonly string[];
    maxSummaryChars?: number;
  },
): SignalEnvelopeV2;
export function canAudienceReadSignal(targetScope: AudienceScopeTarget | null | undefined, signal: Record<string, unknown> | null | undefined): boolean;
export function filterSignalsByAudience<T extends Record<string, unknown>>(targetScope: AudienceScopeTarget | null | undefined, signals: T[]): T[];
export function correlateSignalsForDelivery(opts: {
  anchorSignal: SignalEnvelopeV2;
  poolSignals?: SignalEnvelopeV2[];
  audience: AudienceScopeTarget;
  nowMs?: number;
  aliasMap?: Record<string, string> | Map<string, string> | null;
  timeBufferMs?: number;
  maxSimhashDistance?: number;
}): {
  primarySignals: SignalEnvelopeV2[];
  contextSignals: SignalEnvelopeV2[];
  joinReasons: Array<{ signalId: string; axes: string[]; matchedEntities?: string[] }>;
  clusterKey: string | null;
};
export function evaluateFocusGuard(opts: {
  nowMs?: number;
  activeFocusBlocks?: Array<{ startAt: number | string; endAt: number | string; blocksFocus?: boolean; subjectKey?: string; eventId?: string }>;
  signal: SignalEnvelopeV2;
  deliveryMode?: DeliveryMode;
  quietHours?: Record<string, unknown> | null;
  tz?: string;
  leadMs?: number;
  imminentWindowMs?: number;
  postFocusBufferMs?: number;
}): {
  action: 'deliver' | 'hold' | 'drop';
  reason: string;
  holdUntilMs: number | null;
};
export function evaluateAttentionPolicy(opts: {
  signal: SignalEnvelopeV2;
  audience?: AudienceScopeTarget | null;
  recentOutbound?: OutboxRecord[];
  activeFocusBlocks?: Array<{ startAt: number | string; endAt: number | string; blocksFocus?: boolean; subjectKey?: string; eventId?: string }>;
  deliveryMode?: DeliveryMode;
  quietHours?: Record<string, unknown> | null;
  tz?: string;
  nowMs?: number;
}): {
  action: 'deliver' | 'hold' | 'drop' | 'suppress';
  reason: string;
  dedupeKey?: string;
  existingOutboxId?: string | null;
  holdUntilMs: number | null;
};
export function buildAnchorDeltaBundle(opts: {
  poolSignals?: SignalEnvelopeV2[];
  recentOutbound?: OutboxRecord[];
  audience?: AudienceScopeTarget | null;
  nowMs?: number;
  aliasMap?: Record<string, string> | Map<string, string> | null;
}): {
  freshSignals: Array<SignalEnvelopeV2 & { alreadyMentionedHint: boolean }>;
  relatedClusters: Array<{
    primarySignals: SignalEnvelopeV2[];
    contextSignals: SignalEnvelopeV2[];
    joinReasons: Array<{ signalId: string; axes: string[]; matchedEntities?: string[] }>;
    clusterKey: string | null;
  }>;
  outboundSummary24h: Array<{
    outboxId: string | null;
    status: OutboxStatus;
    subjectKey: string | null;
    dedupeKey: string | null;
    providerMessageId: string | null;
    at: number | null;
    summary: string | null;
  }>;
  skippedCount: number;
};
export function computeCalendarJitTriggers(opts: {
  events?: Array<Record<string, unknown>>;
  contextSignals?: SignalEnvelopeV2[];
  audience?: AudienceScopeTarget | null;
  nowMs?: number;
  policy?: {
    routineLeadMin?: number;
    dossierLeadMin?: number;
    timeOverlapBufferMs?: number;
    dossierEntityKinds?: EntityKind[];
  };
}): {
  triggers: Array<{
    eventId: string;
    kind: 'routine_zero_llm' | 'dossier_trigger';
    zeroLlm: boolean;
    leadMin: number;
    triggerAtMs: number;
    due: boolean;
    startAt: number;
    endAt: number;
    occurrenceStart: number;
    revision: string | number;
    subjectKey: string;
    occurrenceKey: string;
    materialDeltaKey: string;
    dedupeKey: string;
    title: string;
    entities: CanonicalEntityRef[];
    contextOverlays: Array<{
      signalId: string;
      subjectKey: string;
      kind: string;
      summary: string;
      timeSpan: SignalTimeSpan;
    }>;
  }>;
  dueTriggers: Array<Record<string, unknown>>;
  llmCalls: 0;
};
export function evaluateCronDoubleSend(opts?: {
  targetChatId?: string | number | null;
  turnDeliveredTargets?: Array<string | number | { chatId?: string | number; targetChatId?: string | number; id?: string | number }>;
}): { suppressReply: boolean; reason: string; targetChatId: string | null };
export function getCronToolSideEffectPolicy(opts?: {
  deliveryMode?: DeliveryMode;
  directSendTools?: readonly string[];
}): {
  deliveryMode: DeliveryMode;
  allowDirectSend: boolean;
  blockedTools: string[];
  reason: string;
};
export function isToolAllowedForDeliveryMode(
  toolName: string,
  opts?: { deliveryMode?: DeliveryMode; directSendTools?: readonly string[] },
): boolean;
export function isValidProviderMessageId(rawId: unknown): boolean;
export function validateProactiveStore(store: unknown): { ok: boolean; missing: string[] };
export function createProactiveStore(opts?: {
  filePath?: string | null;
  clock?: () => number;
  maxSignals?: number;
  maxOutbox?: number;
  maxDecisions?: number;
}): ProactiveStoreInterface;
export function importLegacyAlertCasesV1(
  rawInput: string | Record<string, unknown>,
  opts?: { tenantId?: string; agentId?: string; nowMs?: number; ignoreChecksum?: boolean },
): Record<string, unknown>;
export function makeAlertCallbackData(caseId: string, verb: string): string;
export function parseAlertCallbackData(callbackData: string): { namespace: string; caseId: string; verb: string } | null;
export function isAlertCallbackData(callbackData: string): boolean;
