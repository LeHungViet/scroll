// SCROLL 2.25 -- Operation Agent Contracts TypeScript Definitions

export const OPS_CARTRIDGE_SCHEMA: string;
export const OPS_ROUTER_SCHEMA: string;
export const OPS_PREFLIGHT_SCHEMA: string;
export const OPS_RECEIPT_SCHEMA: string;
export const OPS_LEARNING_SCHEMA: string;

export const OPS_EXECUTION_TIERS: readonly ('mcp' | 'api_bridge' | 'dragon_docker' | 'river_cua_vm')[];
export const OPS_RISK_LEVELS: readonly ('L0_read' | 'L1_draft' | 'L2_commit' | 'L3_locked')[];
export const OPS_WRITE_MODES: readonly ('read_only' | 'draft_first' | 'approved_commit')[];
export const OPS_LOGIN_HANDOFF_MODES: readonly ('interactive_embed_5m' | 'companion_session' | 'delegated_oauth')[];

export function canonicalOpsAction(val: unknown): string;
export function canonicalStableJson(value: unknown): string;
export function computeOpsBundleHash(payload: unknown): string;
export function normalizeOpsCartridge(raw?: Record<string, unknown>): Record<string, unknown>;
export function validateOpsCartridge(input?: Record<string, unknown>): {
  ok: boolean;
  errors: string[];
  warnings: string[];
  cartridge: Record<string, unknown>;
};
/**
 * Live state of the app's MCP server, as seen by the host.
 * `tools` is the server's live `tools/list` (names or `{ name }` descriptors).
 * When `toolsKnown` is omitted, a non-empty `tools` list counts as known and an empty or
 * missing list counts as unknown. Pass `toolsKnown: false` when `tools` is only an old snapshot.
 * The cartridge `execution.mcp.knownTools` is a hint: it never blocks a connected server.
 */
export interface OpsMcpStatus {
  connected?: boolean;
  tools?: Array<string | { name: string }>;
  toolsKnown?: boolean;
}

export function negotiateExecutionTier(opts?: {
  cartridge?: Record<string, unknown>;
  action?: string;
  requiredMcpTool?: string;
  mcpStatus?: OpsMcpStatus;
  apiStatus?: Record<string, unknown>;
  sandboxStatus?: Record<string, unknown>;
  companionStatus?: Record<string, unknown>;
}): {
  schema: string;
  ok: boolean;
  tier: string | null;
  code: string;
  reason: string;
  fallbackChain: Array<Record<string, unknown>>;
  needsLoginHandoff: boolean;
  /** MCP tier only: 'live' = listed by the live server; 'unverified' = live list unknown; 'not_requested' = no tool named. */
  toolCheck?: 'live' | 'unverified' | 'not_requested';
  /** MCP tier with toolCheck 'unverified' only: whether the cartridge hint lists the tool. */
  hintListsTool?: boolean;
  liveToolsCount?: number | null;
};
export function evaluateOpsPreflight(opts?: Record<string, unknown>): {
  schema: string;
  ok: boolean;
  verdict: 'PASS' | 'WARN' | 'BLOCK';
  effectiveRiskLevel: string;
  approvalMode: 'auto' | 'draft_preview' | 'hitl_required' | 'hard_locked';
  approvalRequired: boolean;
  hardLocked: boolean;
  blockers: Array<Record<string, unknown>>;
  warnings: Array<Record<string, unknown>>;
  bundleHash: string;
  intentKey: string;
  summaryCard: Array<{ label: string; value: string }>;
};
export function buildOpsReceipt(opts?: Record<string, unknown>): Record<string, unknown>;
export function verifyOpsReceiptBundleHash(receipt: Record<string, unknown>, payload: unknown): {
  ok: boolean;
  reason: string;
  expected?: string;
  actual?: string;
};
export function sanitizeOpsLearningCandidate(opts?: Record<string, unknown>): {
  schema: string;
  accepted: boolean;
  blockedInjection: boolean;
  code?: string;
  reason?: string;
  candidate?: Record<string, unknown>;
};
