// SCROLL 2.23 TypeScript declarations for `@agentpro/scroll/policy` (`scroll-policy/1`).

export type PolicyAccessMode = 'owner-only' | 'allowlist' | 'anyone';
export type PolicyKnowledgeMode = 'none' | 'restricted' | 'full';
export type PolicyToolsMode = 'none' | 'restricted' | 'full';
export type PolicyMemoryPersistence = 'none' | 'session' | 'persistent';
export type PolicyMemorySharing = 'isolated' | 'unified';
export type PolicySupportedLang = 'en' | 'vi' | 'ko' | 'id';

export type PolicyErrorCode =
  | 'ERR_POLICY_UNSUPPORTED_CRITICAL'
  | 'ERR_POLICY_CONFLICT'
  | 'ERR_POLICY_INVALID_LANG'
  | 'ERR_POLICY_WIDENING_FORBIDDEN'
  | 'ERR_POLICY_REV_CONFLICT'
  | 'ERR_POLICY_RECEIPT_INVALID'
  | 'ERR_POLICY_VERSION_DOWNGRADE';

export interface PolicyExtensionRule {
  id: string;
  crit: boolean;
  params?: Record<string, unknown>;
}

export interface PolicyIgnoredExtension {
  id: string;
  reason: string;
}

export interface PolicyLayer {
  v?: 'scroll-policy/1';
  access?: {
    mode?: PolicyAccessMode | null;
    allowList?: string[] | null;
    allowPeerAgents?: boolean | null;
  };
  knowledge?: {
    mode?: PolicyKnowledgeMode | null;
    allowedDocIds?: string[] | null;
    allowedSharedDocIds?: string[] | null;
    allowedMountIds?: string[] | null;
  };
  tools?: {
    mode?: PolicyToolsMode | null;
    allowedMcpIds?: string[] | null;
    allowCompanion?: boolean | null;
  };
  memory?: {
    ownerDmPersistence?: PolicyMemoryPersistence | null;
    ownerDmSharing?: PolicyMemorySharing | null;
    groupPersistence?: PolicyMemoryPersistence | null;
    groupSharing?: 'isolated';
  };
  behavior?: {
    replyLang?: PolicySupportedLang | null;
    allowedReplyLangs?: PolicySupportedLang[] | null;
    displayName?: string | null;
  };
  obligations?: string[];
  extensions?: PolicyExtensionRule[];
}

export interface NormalizedPolicyLayer {
  v: string;
  access: {
    mode: PolicyAccessMode | null;
    allowList: string[] | null;
    allowPeerAgents: boolean | null;
  };
  knowledge: {
    mode: PolicyKnowledgeMode | null;
    allowedDocIds: string[] | null;
    allowedSharedDocIds: string[] | null;
    allowedMountIds: string[] | null;
  };
  tools: {
    mode: PolicyToolsMode | null;
    allowedMcpIds: string[] | null;
    allowCompanion: boolean | null;
  };
  memory: {
    ownerDmPersistence: PolicyMemoryPersistence | null;
    ownerDmSharing: PolicyMemorySharing | null;
    groupPersistence: PolicyMemoryPersistence | null;
    groupSharing: 'isolated';
  };
  behavior: {
    replyLang: PolicySupportedLang | null;
    allowedReplyLangs: PolicySupportedLang[] | null;
    displayName: string | null;
  };
  obligations: string[];
  extensions: PolicyExtensionRule[];
}

export interface EffectivePolicy {
  v: 'scroll-policy/1';
  access: {
    mode: PolicyAccessMode;
    effectiveAccessMode: PolicyAccessMode;
    failClosedToOwnerOnly: boolean;
    allowList: string[];
    allowPeerAgents: boolean;
  };
  knowledge: {
    mode: PolicyKnowledgeMode;
    allowedDocIds: string[] | null;
    allowedSharedDocIds: string[] | null;
    allowedMountIds: string[] | null;
  };
  tools: {
    mode: PolicyToolsMode;
    allowedMcpIds: string[] | null;
    allowCompanion: boolean;
  };
  memory: {
    ownerDmPersistence: PolicyMemoryPersistence;
    ownerDmSharing: PolicyMemorySharing;
    groupPersistence: PolicyMemoryPersistence;
    groupSharing: 'isolated';
  };
  behavior: {
    replyLang: PolicySupportedLang | null;
    allowedReplyLangs: PolicySupportedLang[] | null;
    displayName: string | null;
  };
  extensions: PolicyExtensionRule[];
}

export interface PolicyEvaluationSuccess {
  ok: true;
  effective: EffectivePolicy;
  obligations: string[];
  ignored: PolicyIgnoredExtension[];
  layers: {
    F: NormalizedPolicyLayer;
    R: NormalizedPolicyLayer;
    C: NormalizedPolicyLayer;
  };
  floorHash: string;
}

export interface PolicyEvaluationFailure {
  ok: false;
  code: PolicyErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type PolicyEvaluationResult = PolicyEvaluationSuccess | PolicyEvaluationFailure;

export interface PolicyReceipt {
  v: 'scroll-policy/1';
  bindingId: string;
  platform: string;
  workspaceId: string;
  agentId: string;
  policyRev: number;
  floorHash: string;
  effective: EffectivePolicy;
  obligations: string[];
  ignored: PolicyIgnoredExtension[];
  iat: number;
  policyHash: string;
  mac: string;
}

export const SCROLL_POLICY_VERSION: 'scroll-policy/1';
export const POLICY_ACCESS_MODES: readonly PolicyAccessMode[];
export const POLICY_KNOWLEDGE_MODES: readonly PolicyKnowledgeMode[];
export const POLICY_TOOLS_MODES: readonly PolicyToolsMode[];
export const POLICY_MEMORY_PERSISTENCE: readonly PolicyMemoryPersistence[];
export const POLICY_MEMORY_SHARING: readonly PolicyMemorySharing[];
export const POLICY_SUPPORTED_LANGS: Readonly<Record<PolicySupportedLang, string>>;
export const POLICY_ERROR_CODES: Readonly<{
  UNSUPPORTED_CRITICAL: 'ERR_POLICY_UNSUPPORTED_CRITICAL';
  CONFLICT: 'ERR_POLICY_CONFLICT';
  INVALID_LANG: 'ERR_POLICY_INVALID_LANG';
  WIDENING_FORBIDDEN: 'ERR_POLICY_WIDENING_FORBIDDEN';
  REV_CONFLICT: 'ERR_POLICY_REV_CONFLICT';
  RECEIPT_INVALID: 'ERR_POLICY_RECEIPT_INVALID';
  VERSION_DOWNGRADE: 'ERR_POLICY_VERSION_DOWNGRADE';
}>;

export function normalizePolicyLayer(raw: unknown, opts?: { strict?: boolean }): NormalizedPolicyLayer;

export function evaluatePolicy(opts?: {
  platformFloor?: PolicyLayer | null;
  userRequest?: PolicyLayer | null;
  ownerCeiling?: PolicyLayer | null;
  supportedExtensions?: readonly string[];
  supportedObligations?: readonly string[];
  minPolicyVersion?: string;
}): PolicyEvaluationResult;

export function canTransitionFromHost(opts?: {
  currentLayers?: {
    F?: PolicyLayer | null;
    R?: PolicyLayer | null;
    C?: PolicyLayer | null;
    platformFloor?: PolicyLayer | null;
    userRequest?: PolicyLayer | null;
    ownerCeiling?: PolicyLayer | null;
  };
  patchFromHost?: PolicyLayer | null;
  supportedExtensions?: readonly string[];
  supportedObligations?: readonly string[];
  allowHostRestoreWithinCeiling?: boolean;
  minPolicyVersion?: string;
}): PolicyEvaluationResult;

export function canonicalizeJson(value: unknown): string;
export function computePolicyHash(obj: unknown): string;

export function derivePolicyReceiptKey(opts: {
  secret: string | Buffer;
  platform: string;
  workspaceId: string;
  bindingId: string;
}): Buffer;

export function signPolicyReceipt(opts: {
  secret: string | Buffer;
  bindingId: string;
  platform: string;
  workspaceId: string;
  agentId: string;
  policyRev: number;
  floorHash: string;
  effective: EffectivePolicy;
  obligations?: readonly string[];
  ignored?: readonly PolicyIgnoredExtension[];
  iat?: number;
}): PolicyReceipt;

export function verifyPolicyReceipt(opts: {
  receipt: unknown;
  secret: string | Buffer;
  expectedBindingId?: string | null;
  expectedPlatform?: string | null;
  expectedWorkspaceId?: string | null;
  minRev?: number;
}): { ok: true } | { ok: false; code: PolicyErrorCode; reason: string };

export function sanitizeDisplayName(raw: unknown, maxLen?: number): string | null;
export function buildReplyLanguageDirective(replyLang: unknown, surfaceLabel?: string): string;
