// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` Canonical Schema & Strict Validators.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Defines the 19 canonical node kinds, 4 epistemic planes, bi-temporal claim schema,
// 4 nested clock tiers, pragmatic speech-act/quantifier guards, Kinetic Action contract,
// and keyed `slot_hmac` computation. Fail-closed: NEVER silently coerces unknown kinds or planes.
import crypto from 'node:crypto';
import { foldUnicodeText } from '../job-i18n.js';

export const WKG_SCHEMA_VERSION = 'scroll-workspace-graph/1';

// 19 canonical node kinds: 8 structural + 11 epistemic & kinetic.
export const STRUCTURAL_NODE_KINDS = Object.freeze([
  'workspace',
  'person',
  'channel',
  'group',
  'flow',
  'app',
  'agent',
  'bridge',
]);

export const EPISTEMIC_KINETIC_NODE_KINDS = Object.freeze([
  'project',
  'concept',
  'policy_norm',
  'procedure',
  'decision',
  'commitment',
  'metric',
  'artifact',
  'action',
  'action_receipt',
  'incident',
]);

export const CANONICAL_NODE_KINDS = Object.freeze([
  ...STRUCTURAL_NODE_KINDS,
  ...EPISTEMIC_KINETIC_NODE_KINDS,
]);

// 4 orthogonal epistemic planes (inspired by Hindsight / MemGPT / MIRAS).
export const EPISTEMIC_PLANES = Object.freeze([
  'world_fact',
  'agent_experience',
  'mental_model',
  'evolving_belief',
]);

export const CLAIM_STATUSES = Object.freeze([
  'active',
  'superseded',
  'retracted',
  'quarantined',
  'muted',
  'forgotten',
  'shadow',
]);

export const CLAIM_CONFIDENCE_TIERS = Object.freeze([
  'observation',
  'candidate',
  'soft_prior',
  'active_norm',
  'canonical_invariant',
]);

export const TRUST_TIERS = Object.freeze([
  'untrusted_external',
  'partner_app',
  'member',
  'admin',
  'system_verified',
]);

export const TRUST_TIER_RANK = Object.freeze({
  untrusted_external: 0,
  partner_app: 1,
  member: 2,
  admin: 3,
  system_verified: 4,
});

export const CLOCK_TIERS = Object.freeze([
  'working',
  'episodic',
  'semantic',
  'invariant',
]);

export const SPEECH_ACTS = Object.freeze([
  'assertion',
  'norm',
  'one_off_waiver',
  'hypothetical',
  'sarcasm',
  'question',
  'directive',
]);

export const QUANTIFIER_SCOPES = Object.freeze([
  'universal',
  'conditional',
  'single_instance',
]);

export const NORM_CLASSES = Object.freeze([
  'routine',
  'preference',
  'policy',
  'invariant',
]);

export const SCOPE_PREFIXES = Object.freeze([
  'ws',
  'room',
  'dm',
  'principal',
  'group',
  'app',
  'bridge',
]);

export const FORGET_VERBS = Object.freeze([
  'mute',
  'retract',
  'hard_forget',
]);

export const TOMBSTONE_TIERS = Object.freeze([
  'event_id',
  'slot_value_hmac',
  'suppression_rule',
]);

export const EXPORT_PROFILES = Object.freeze([
  'full_sovereign_backup',
  'intra_group_policy',
  'public_template',
]);

export const ACTION_RISK_MODES = Object.freeze([
  'read_only',
  'draft_only',
  'human_confirm',
  'auto_bounded',
]);

export const MAX_ORIGIN_GENERATION = 1;
export const MAX_LINEAGE_DAG_DEPTH = 8;

const NODE_KIND_SET = new Set(CANONICAL_NODE_KINDS);
const PLANE_SET = new Set(EPISTEMIC_PLANES);
const STATUS_SET = new Set(CLAIM_STATUSES);
const CONF_TIER_SET = new Set(CLAIM_CONFIDENCE_TIERS);
const TRUST_TIER_SET = new Set(TRUST_TIERS);
const CLOCK_TIER_SET = new Set(CLOCK_TIERS);
const SPEECH_ACT_SET = new Set(SPEECH_ACTS);
const QUANTIFIER_SET = new Set(QUANTIFIER_SCOPES);
const NORM_CLASS_SET = new Set(NORM_CLASSES);
const SCOPE_PREFIX_SET = new Set(SCOPE_PREFIXES);
const ACTION_RISK_SET = new Set(ACTION_RISK_MODES);

const SCOPE_ID_RE = /^([a-z]+):([a-zA-Z0-9._:@/-]{1,128})$/;

function schemaError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

export function validateScopeId(raw) {
  const s = String(raw ?? '').trim();
  const m = SCOPE_ID_RE.exec(s);
  if (!m) {
    throw schemaError('ERR_INVALID_SCOPE_ID', `Malformed scope id "${s}" (expected "<prefix>:<id>")`);
  }
  const [, prefix, id] = m;
  if (!SCOPE_PREFIX_SET.has(prefix)) {
    throw schemaError('ERR_UNKNOWN_SCOPE_PREFIX', `Unknown scope prefix "${prefix}"`);
  }
  if (/[\r\n\0\s]/.test(id) || id.includes('..')) {
    throw schemaError('ERR_INVALID_SCOPE_ID', `Unsafe scope id "${s}"`);
  }
  return { raw: `${prefix}:${id}`, prefix, id };
}

export function normalizeScopeList(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw schemaError('ERR_EMPTY_SCOPES', 'At least one typed scope id is required (fail closed)');
  }
  const uniq = new Set();
  for (const s of scopes) {
    uniq.add(validateScopeId(s).raw);
  }
  return Object.freeze([...uniq].sort());
}

export function validateNode(input) {
  if (!input || typeof input !== 'object') {
    throw schemaError('ERR_INVALID_NODE', 'Node must be an object');
  }
  const nodeId = String(input.nodeId || '').trim();
  if (!nodeId || nodeId.length > 160 || /[\r\n\0]/.test(nodeId)) {
    throw schemaError('ERR_INVALID_NODE_ID', 'nodeId is required (<= 160 chars, single-line)');
  }
  const kind = String(input.kind || '').trim();
  if (!NODE_KIND_SET.has(kind)) {
    throw schemaError('ERR_UNKNOWN_NODE_KIND', `Unknown node kind "${kind}" (must be one of 19 canonical kinds)`);
  }
  const workspaceId = String(input.workspaceId || '').trim();
  if (!workspaceId) {
    throw schemaError('ERR_WORKSPACE_ID_REQUIRED', 'workspaceId is required');
  }
  const scopes = normalizeScopeList(input.scopes);
  const canonicalName = String(input.canonicalName || input.title || '').trim();
  if (!canonicalName) {
    throw schemaError('ERR_NODE_NAME_REQUIRED', 'canonicalName is required');
  }
  const aliases = Array.isArray(input.aliases)
    ? [...new Set(input.aliases.map((a) => String(a || '').trim()).filter(Boolean))]
    : [];
  const externalKeys = Array.isArray(input.externalKeys)
    ? [...new Set(input.externalKeys.map((k) => String(k || '').trim()).filter(Boolean))]
    : [];

  return {
    nodeId,
    workspaceId,
    kind,
    canonicalName,
    aliases,
    externalKeys,
    scopes: [...scopes],
    metadata: input.metadata && typeof input.metadata === 'object' ? { ...input.metadata } : {},
  };
}

export function validateClaim(input) {
  if (!input || typeof input !== 'object') {
    throw schemaError('ERR_INVALID_CLAIM', 'Claim must be an object');
  }
  const claimId = String(input.claimId || '').trim();
  if (!claimId || claimId.length > 160 || /[\r\n\0]/.test(claimId)) {
    throw schemaError('ERR_INVALID_CLAIM_ID', 'claimId is required');
  }
  const workspaceId = String(input.workspaceId || '').trim();
  if (!workspaceId) {
    throw schemaError('ERR_WORKSPACE_ID_REQUIRED', 'workspaceId is required');
  }
  const subjectNodeId = String(input.subjectNodeId || '').trim();
  if (!subjectNodeId) {
    throw schemaError('ERR_SUBJECT_NODE_REQUIRED', 'subjectNodeId is required');
  }
  const predicate = String(input.predicate || '').trim();
  if (!predicate || !/^[a-z][a-z0-9_.:-]{1,95}$/.test(predicate)) {
    throw schemaError('ERR_INVALID_PREDICATE', `Invalid predicate "${predicate}"`);
  }
  const plane = String(input.plane || '').trim();
  if (!PLANE_SET.has(plane)) {
    throw schemaError('ERR_UNKNOWN_EPISTEMIC_PLANE', `Unknown epistemic plane "${plane}"`);
  }
  const status = String(input.status || 'active').trim();
  if (!STATUS_SET.has(status)) {
    throw schemaError('ERR_UNKNOWN_CLAIM_STATUS', `Unknown claim status "${status}"`);
  }
  const confidenceTier = String(input.confidenceTier || 'observation').trim();
  if (!CONF_TIER_SET.has(confidenceTier)) {
    throw schemaError('ERR_UNKNOWN_CONFIDENCE_TIER', `Unknown confidenceTier "${confidenceTier}"`);
  }
  const trustTier = String(input.trustTier || 'untrusted_external').trim();
  if (!TRUST_TIER_SET.has(trustTier)) {
    throw schemaError('ERR_UNKNOWN_TRUST_TIER', `Unknown trustTier "${trustTier}"`);
  }
  const clockTier = String(input.clockTier || 'episodic').trim();
  if (!CLOCK_TIER_SET.has(clockTier)) {
    throw schemaError('ERR_UNKNOWN_CLOCK_TIER', `Unknown clockTier "${clockTier}"`);
  }
  const speechAct = String(input.speechAct || 'assertion').trim();
  if (!SPEECH_ACT_SET.has(speechAct)) {
    throw schemaError('ERR_UNKNOWN_SPEECH_ACT', `Unknown speechAct "${speechAct}"`);
  }
  const quantifierScope = String(input.quantifierScope || 'conditional').trim();
  if (!QUANTIFIER_SET.has(quantifierScope)) {
    throw schemaError('ERR_UNKNOWN_QUANTIFIER_SCOPE', `Unknown quantifierScope "${quantifierScope}"`);
  }
  const normClass = String(input.normClass || 'routine').trim();
  if (!NORM_CLASS_SET.has(normClass)) {
    throw schemaError('ERR_UNKNOWN_NORM_CLASS', `Unknown normClass "${normClass}"`);
  }

  const originGen = input.originGen == null ? 0 : Math.floor(Number(input.originGen));
  if (!Number.isInteger(originGen) || originGen < 0) {
    throw schemaError('ERR_INVALID_ORIGIN_GEN', 'originGen must be a non-negative integer');
  }
  if (originGen > MAX_ORIGIN_GENERATION) {
    throw schemaError(
      'ERR_ORIGIN_GEN_LIMIT',
      `originGen ${originGen} exceeds maximum ${MAX_ORIGIN_GENERATION} (recursive synthetic summary blocked)`,
    );
  }

  const lineageDepth = input.lineageDepth == null ? 0 : Math.floor(Number(input.lineageDepth));
  if (!Number.isInteger(lineageDepth) || lineageDepth < 0 || lineageDepth > MAX_LINEAGE_DAG_DEPTH) {
    throw schemaError(
      'ERR_LINEAGE_DEPTH_LIMIT',
      `lineageDepth ${lineageDepth} out of bounds [0, ${MAX_LINEAGE_DAG_DEPTH}]`,
    );
  }

  const validFromMs = Number(input.validFromMs);
  if (!Number.isSafeInteger(validFromMs)) {
    throw schemaError('ERR_INVALID_VALID_FROM_MS', 'validFromMs must be a safe integer (epoch ms)');
  }
  const validToMs = input.validToMs == null ? null : Number(input.validToMs);
  if (validToMs !== null && (!Number.isSafeInteger(validToMs) || validToMs <= validFromMs)) {
    throw schemaError('ERR_INVALID_VALID_TO_MS', 'validToMs must be null or strictly greater than validFromMs');
  }

  const knownFromMs = input.knownFromMs == null ? validFromMs : Number(input.knownFromMs);
  if (!Number.isSafeInteger(knownFromMs)) {
    throw schemaError('ERR_INVALID_KNOWN_FROM_MS', 'knownFromMs must be a safe integer');
  }
  const knownToMs = input.knownToMs == null ? null : Number(input.knownToMs);
  if (knownToMs !== null && (!Number.isSafeInteger(knownToMs) || knownToMs < knownFromMs)) {
    throw schemaError('ERR_INVALID_KNOWN_TO_MS', 'knownToMs must be null or >= knownFromMs');
  }

  const foresightUntilMs = input.foresightUntilMs == null ? null : Number(input.foresightUntilMs);
  if (foresightUntilMs !== null && !Number.isSafeInteger(foresightUntilMs)) {
    throw schemaError('ERR_INVALID_FORESIGHT_MS', 'foresightUntilMs must be null or a safe integer');
  }

  const scopes = normalizeScopeList(input.scopes);
  const rootEventIds = Array.isArray(input.rootEventIds)
    ? [...new Set(input.rootEventIds.map((x) => String(x || '').trim()).filter(Boolean))]
    : [];
  const independenceKeys = Array.isArray(input.independenceKeys)
    ? [...new Set(input.independenceKeys.map((x) => String(x || '').trim()).filter(Boolean))]
    : [];

  const qUtility = input.qUtility == null ? 0.5 : Number(input.qUtility);
  if (!Number.isFinite(qUtility) || qUtility < 0 || qUtility > 1) {
    throw schemaError('ERR_INVALID_Q_UTILITY', 'qUtility must be in [0, 1]');
  }

  const confidence = input.confidence == null ? 0.5 : Number(input.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw schemaError('ERR_INVALID_CONFIDENCE', 'confidence must be in [0, 1]');
  }

  const statement = String(input.statement ?? '').trim();
  if (!statement) {
    throw schemaError('ERR_CLAIM_STATEMENT_REQUIRED', 'statement is required');
  }

  const issuerKind = String(input.issuerKind || 'member').trim().toLowerCase();
  const issuerId = String(input.issuerId || '').trim();
  if (!issuerId) {
    throw schemaError('ERR_ISSUER_ID_REQUIRED', 'issuerId is required');
  }

  return {
    claimId,
    workspaceId,
    subjectNodeId,
    predicate,
    objectNodeId: input.objectNodeId ? String(input.objectNodeId).trim() : null,
    statement,
    valueCanonical: String(input.valueCanonical ?? statement).trim(),
    slotHmac: input.slotHmac ? String(input.slotHmac).trim() : null,
    plane,
    status,
    confidenceTier,
    confidence,
    trustTier,
    clockTier,
    speechAct,
    quantifierScope,
    normClass,
    originGen,
    lineageDepth,
    issuerKind,
    issuerId,
    validFromMs,
    validToMs,
    knownFromMs,
    knownToMs,
    foresightUntilMs,
    scopes: [...scopes],
    rootEventIds,
    independenceKeys,
    taintRootCount: Math.max(0, Math.floor(Number(input.taintRootCount || 0))),
    qUtility,
    isLive: input.isLive !== undefined ? Boolean(input.isLive) : status === 'active',
    shareableTemplate: Boolean(input.shareableTemplate),
    metadata: input.metadata && typeof input.metadata === 'object' ? { ...input.metadata } : {},
  };
}

export function validateActionSchema(input) {
  if (!input || typeof input !== 'object') {
    throw schemaError('ERR_INVALID_ACTION', 'Action definition must be an object');
  }
  const actionId = String(input.actionId || '').trim();
  if (!actionId || !/^[a-z0-9][a-z0-9._:-]{1,95}$/i.test(actionId)) {
    throw schemaError('ERR_INVALID_ACTION_ID', `Invalid actionId "${actionId}"`);
  }
  const riskMode = String(input.riskMode || '').trim();
  if (!ACTION_RISK_SET.has(riskMode)) {
    throw schemaError('ERR_INVALID_ACTION_RISK_MODE', `Invalid riskMode "${riskMode}"`);
  }
  const requiredScopes = normalizeScopeList(input.requiredScopes);
  const idempotencyRequired = input.idempotencyRequired !== false;
  return {
    actionId,
    title: String(input.title || actionId).trim(),
    riskMode,
    requiredScopes: [...requiredScopes],
    idempotencyRequired,
    mutating: riskMode !== 'read_only',
    appNodeId: input.appNodeId ? String(input.appNodeId).trim() : null,
  };
}

/**
 * Deterministic keyed HMAC for write-time slot conflict detection.
 * Two claims targeting the same (workspace, subject, predicate, qualifier) share the exact same `slotHmac`.
 */
export function computeSlotHmac(hmacKey, {
  workspaceId,
  subjectNodeId,
  predicate,
  slotQualifier = '',
} = {}) {
  const keyBuf = Buffer.isBuffer(hmacKey) ? hmacKey : Buffer.from(String(hmacKey ?? ''), 'utf8');
  if (keyBuf.length < 16) {
    throw schemaError('ERR_SLOT_HMAC_KEY_TOO_SHORT', 'slotHmac key must be at least 16 bytes');
  }
  const ws = String(workspaceId || '').trim();
  const sub = String(subjectNodeId || '').trim();
  const pred = String(predicate || '').trim().toLowerCase();
  const qual = foldUnicodeText(String(slotQualifier || ''));
  if (!ws || !sub || !pred) {
    throw schemaError('ERR_SLOT_HMAC_ARGS_REQUIRED', 'workspaceId, subjectNodeId, and predicate are required');
  }
  return crypto
    .createHmac('sha256', keyBuf)
    .update(`scroll-wkg-slot/1:${ws}:${sub}:${pred}:${qual}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}
