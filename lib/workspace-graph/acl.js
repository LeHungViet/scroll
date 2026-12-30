// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` Intersection ACL, ScopeKey & Label Join Lattice.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Core security invariants:
// 1. Intersection ACL: a record with scopes S is readable ONLY if the caller possesses EVERY s in S.
// 2. DENY overrides ALLOW across nested group hierarchies:
//      effective = (allow \ deny) ∩ ⋂(parentAllow \ parentDeny)
// 3. ScopeKey-partitioned entity resolution: aliases NEVER merge across distinct scope sets
//    (eliminates cross-room entity existence leaks).
// 4. Label join (`joinLabels`): strictly narrows visibility (union of required scopes),
//    propagates worst trust/taint, unions transitive rootEventIds, and increments originGen.
import {
  MAX_ORIGIN_GENERATION,
  TRUST_TIER_RANK,
  normalizeScopeList,
  validateScopeId,
} from './schema.js';

function aclError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Deterministic canonical ScopeKey used to partition entity resolution & alias tables.
 * Two entities in different scope sets MUST resolve independently unless explicitly bridged.
 */
export function scopeKeyForResolution(scopes) {
  const norm = normalizeScopeList(scopes);
  return norm.join('&');
}

/**
 * Resolves effective caller scopes with DENY-overrides-ALLOW and nested parent group intersection.
 *
 * Formula:
 *   effective = (allow \ deny) ∩ ⋂_{chain in parentChains} (chain.allow \ chain.deny)
 *
 * If `parentChains` is empty, effective = (allow \ deny).
 */
export function resolveEffectiveMemberScopes({
  allow = [],
  deny = [],
  parentChains = [],
} = {}) {
  const denySet = new Set();
  for (const s of deny || []) {
    denySet.add(validateScopeId(s).raw);
  }
  let effective = new Set();
  for (const s of allow || []) {
    const raw = validateScopeId(s).raw;
    if (!denySet.has(raw)) effective.add(raw);
  }

  for (const chain of parentChains || []) {
    if (!chain || typeof chain !== 'object') continue;
    const pDeny = new Set((chain.deny || []).map((s) => validateScopeId(s).raw));
    const pAllow = new Set(
      (chain.allow || []).map((s) => validateScopeId(s).raw).filter((s) => !pDeny.has(s)),
    );
    const next = new Set();
    for (const s of effective) {
      if (pAllow.has(s) && !pDeny.has(s)) next.add(s);
    }
    effective = next;
  }

  return Object.freeze([...effective].sort());
}

/**
 * Monotonic Intersection ACL check (fail-closed):
 * - Record MUST have >= 1 scope.
 * - Caller MUST hold EVERY scope in `recordScopes`.
 * - Live reads exclude forgotten, quarantined, retracted, and caller-muted records.
 */
export function canReadScopedRecord({
  callerScopes = [],
  recordScopes = [],
  recordStatus = 'active',
  isLive = true,
  isMutedByCaller = false,
  includeHistorical = false,
  allowShadow = false,
} = {}) {
  if (!Array.isArray(recordScopes) || recordScopes.length === 0) return false;
  if (!Array.isArray(callerScopes) || callerScopes.length === 0) return false;
  if (isMutedByCaller) return false;
  if (recordStatus === 'forgotten' || recordStatus === 'quarantined') return false;
  if (!includeHistorical) {
    if (recordStatus === 'retracted' || recordStatus === 'superseded') return false;
    if (recordStatus === 'shadow' && !allowShadow) return false;
    if (!isLive && !(allowShadow && recordStatus === 'shadow')) return false;
  }

  const callerSet = new Set();
  for (const s of callerScopes) {
    try {
      callerSet.add(validateScopeId(s).raw);
    } catch {
      return false;
    }
  }
  for (const req of recordScopes) {
    let norm;
    try {
      norm = validateScopeId(req).raw;
    } catch {
      return false;
    }
    if (!callerSet.has(norm)) return false;
  }
  return true;
}

/**
 * Security-label join when synthesizing a derived claim from multiple source claims/events:
 * - Required scopes = UNION(A.scopes, B.scopes) -> strictly narrows who can read the result!
 * - Trust tier = MIN(A.trustTier, B.trustTier) -> cannot launder untrusted input into admin trust!
 * - Root events = UNION(A.rootEventIds, B.rootEventIds) -> transitive lineage for Quarantine-before-Rederive!
 * - Taint root count = SUM/UNION of untrusted roots.
 * - Origin generation = MAX(A.originGen, B.originGen) + 1 (throws ERR_ORIGIN_GEN_LIMIT if > 1).
 */
export function joinLabels(inputs = [], { incrementOriginGen = true } = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw aclError('ERR_JOIN_LABELS_EMPTY', 'joinLabels requires at least one input label');
  }
  const scopes = new Set();
  const rootEventIds = new Set();
  const taintRoots = new Set();
  let minTrustRank = Infinity;
  let minTrustTier = 'system_verified';
  let maxOriginGen = 0;
  let maxLineageDepth = 0;

  for (const item of inputs) {
    if (!item || typeof item !== 'object') {
      throw aclError('ERR_JOIN_LABEL_INVALID', 'Each label input must be an object');
    }
    for (const s of normalizeScopeList(item.scopes)) scopes.add(s);
    const rank = TRUST_TIER_RANK[item.trustTier];
    if (rank === undefined) {
      throw aclError('ERR_UNKNOWN_TRUST_TIER', `Unknown trustTier "${item.trustTier}"`);
    }
    if (rank < minTrustRank) {
      minTrustRank = rank;
      minTrustTier = item.trustTier;
    }
    for (const eid of item.rootEventIds || []) {
      const clean = String(eid || '').trim();
      if (clean) rootEventIds.add(clean);
    }
    for (const tid of item.taintRootIds || []) {
      const clean = String(tid || '').trim();
      if (clean) taintRoots.add(clean);
    }
    if (item.trustTier === 'untrusted_external') {
      for (const eid of item.rootEventIds || []) {
        const clean = String(eid || '').trim();
        if (clean) taintRoots.add(clean);
      }
    }
    const og = Math.max(0, Math.floor(Number(item.originGen || 0)));
    if (og > maxOriginGen) maxOriginGen = og;
    const ld = Math.max(0, Math.floor(Number(item.lineageDepth || 0)));
    if (ld > maxLineageDepth) maxLineageDepth = ld;
  }

  const nextOriginGen = incrementOriginGen ? maxOriginGen + 1 : maxOriginGen;
  if (nextOriginGen > MAX_ORIGIN_GENERATION) {
    throw aclError(
      'ERR_ORIGIN_GEN_LIMIT',
      `Derived originGen ${nextOriginGen} exceeds ${MAX_ORIGIN_GENERATION} (summary-of-summary collapse blocked)`,
    );
  }

  return {
    scopes: [...scopes].sort(),
    trustTier: minTrustTier,
    rootEventIds: [...rootEventIds].sort(),
    taintRootIds: [...taintRoots].sort(),
    taintRootCount: taintRoots.size,
    originGen: nextOriginGen,
    lineageDepth: maxLineageDepth + 1,
  };
}

/**
 * Evaluates whether a caller may invoke a Kinetic Action node.
 * Enforces Intersection ACL on `action.requiredScopes`, risk mode, and idempotency key for mutations.
 */
export function checkActionExecutionPolicy({
  action,
  callerScopes = [],
  callerTrustTier = 'untrusted_external',
  hasHumanConfirm = false,
  idempotencyKey = null,
} = {}) {
  if (!action || typeof action !== 'object') {
    return { allowed: false, code: 'ERR_ACTION_REQUIRED' };
  }
  const hasScopes = canReadScopedRecord({
    callerScopes,
    recordScopes: action.requiredScopes || [],
    recordStatus: 'active',
    isLive: true,
  });
  if (!hasScopes) {
    return { allowed: false, code: 'ERR_ACTION_SCOPE_DENIED' };
  }
  const rank = TRUST_TIER_RANK[callerTrustTier];
  if (rank === undefined) {
    return { allowed: false, code: 'ERR_UNKNOWN_TRUST_TIER' };
  }
  if (action.mutating && rank < TRUST_TIER_RANK.member) {
    return { allowed: false, code: 'ERR_ACTION_TRUST_DENIED' };
  }
  if (action.mutating && action.idempotencyRequired && !String(idempotencyKey || '').trim()) {
    return { allowed: false, code: 'ERR_ACTION_IDEMPOTENCY_KEY_REQUIRED' };
  }
  if (action.riskMode === 'human_confirm' && !hasHumanConfirm) {
    return { allowed: false, requiresHumanConfirm: true, code: 'ERR_ACTION_HUMAN_CONFIRM_REQUIRED' };
  }
  return { allowed: true, requiresHumanConfirm: false, code: 'OK' };
}
