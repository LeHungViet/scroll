export const ROOM_EVENT_SCHEMA: 'scroll-room-event/v1';
export const ROOM_CONTEXT_MODES: readonly ['legacy', 'shadow', 'cutover'];
export const ROOM_INGRESS_TYPES: readonly [
  'MessageCreated',
  'MessageEdited',
  'ReactionUpdated',
  'RoomMigrated',
  'InteractiveCallback',
];
export const ATTACHMENT_KINDS: readonly ['image', 'document', 'audio', 'video', 'sticker'];
export const HYDRATE_STATES: readonly ['indexed', 'hydrated', 'expired', 'failed'];
export const MEDIA_VIEW_MODES: readonly ['full', 'contact_sheet'];
export const PEOPLE_GRAPH_GRANTS_PERMISSIONS: false;
export const ROOM_CONTEXT_LIMITS: Record<string, number>;
export const TAINT_BLOCKED_OUTBOUND_TOOLS: ReadonlySet<string>;
export const ROOM_CONTEXT_TOOL_SCHEMAS: ReadonlyArray<Record<string, unknown>>;

export function normalizeRoomContextMode(raw?: string, fallback?: string): 'legacy' | 'shadow' | 'cutover';
export function sanitizeUntrustedText(raw: unknown, maxLen?: number): string;
export function normalizeSourceHandle(raw?: unknown, fallbackChannel?: string): Record<string, unknown>;
export function normalizeRoomEvent(raw?: Record<string, unknown>): Record<string, unknown>;
export function resolveAttachmentPrefetchPolicy(attachment?: Record<string, unknown>, opts?: { nowMs?: number }): Record<string, unknown>;
export function getRunnerVisionCapabilities(runnerId?: string): Record<string, unknown>;
export function needsTranscodeForRunner(mimeType: string, runnerId?: string): boolean;
export function buildEvictedVisionStub(opts?: { attRef?: string; sha256?: string; mimeType?: string; filename?: string }): string;
export function selectAutoHydrateAttachments(opts?: Record<string, unknown>): { hydrateRefs: string[]; reasons: Record<string, string> };
export function evaluateRoomAccess(opts?: Record<string, unknown>): { ok: boolean; code: string; effectiveRoomKey: string | null; crossRoom: boolean; taintsTurn: boolean; reason?: string };
export function evaluateTaintedToolGate(opts?: Record<string, unknown>): { allowed: boolean; code: string; reason?: string };
export function resolveCanonicalPlatformKey(channel: string, externalId: string): string;
export function canAutoMergePerson(opts?: Record<string, unknown>): { allowed: boolean; grantsPermissions: false; reason: string };
export function evaluateWorkingStateRollup(opts?: Record<string, unknown>): { shouldRunLlmRollup: boolean; markDirtyOnly: boolean; reason: string };
export function validateWorkingStatePatch(patch?: Record<string, unknown>, current?: Record<string, unknown>): { ok: boolean; errors: string[] };
export function buildDeterministicWorkingState(events?: Array<Record<string, unknown>>, opts?: Record<string, unknown>): Record<string, unknown>;
export function renderRoomContextCapsule(opts?: Record<string, unknown>): { text: string; estimatedTokens: number; eventCount: number; attachmentCount: number; coveredUpToSeq: number };
export function computeReadDiffParity(opts?: Record<string, unknown>): Record<string, unknown>;
export function validateRoomStorePort(store: unknown): { ok: boolean; missing: string[] };
export function createMemoryRoomStore(opts?: { clock?: () => number }): Record<string, Function>;
