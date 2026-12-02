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
