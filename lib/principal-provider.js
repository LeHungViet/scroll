// SCROLL 2.25 -- sec 54 Cross-Surface Principal Identity, Tenant-Scoped Owner-Proof Gate & Scoped OTP Linking (`PrincipalProvider`).
// Zero-dep, pure ASCII, Node >= 20.
//
// Maps verified external surface identities (web, telegram, zalo, slack, messenger, voice, w24)
// onto a canonical `principalId` so the same verified user shares DM memory across surfaces,
// while strictly isolating unlinked/external senders, scoping multi-tenant bindings by tenantId + workspaceScope,
// verifying cryptographic owner proofs via `ownerProofVerifier`, enforcing fail-closed Strict 1-1 Owner DM checks,
// and providing 1-time OTP linking strictly for non-owner principals without global OTP DoS or existence oracles.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PRINCIPAL_STORE_SCHEMA = 'scroll-principal-store/v1';

const VALID_ROLES = new Set(['owner', 'internal', 'member']);
export const STRICT_OWNER_PROOF_METHODS = Object.freeze([
  'owner_session',
  'owner_challenge',
  'w24_owner_challenge',
  'telegram_owner_allowlist',
  'signed_attestation',
]);
const STRICT_OWNER_PROOF_SET = new Set(STRICT_OWNER_PROOF_METHODS);
const CHALLENGE_REQUIRED_METHODS = new Set(['owner_challenge', 'w24_owner_challenge', 'signed_attestation']);
const OTP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normSurface(surface) {
  return String(surface || 'web').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'web';
}

function normExtId(externalId) {
  const s = String(externalId ?? '').trim();
  if (!s || s === '*' || /[\r\n\0]/.test(s)) {
    throw new Error('ERR_INVALID_EXTERNAL_ID');
  }
  return s;
}

function normPrincipalId(principalId) {
  const s = String(principalId ?? '').trim();
  if (!s || s === '*' || /[\r\n\0\s]/.test(s)) {
    throw new Error('ERR_INVALID_PRINCIPAL_ID');
  }
  return s;
}

function normWorkspaceScope(scope) {
  if (scope == null) return null;
  const s = String(scope).trim();
  if (!s || s === '*' || /[\r\n\0]/.test(s)) return null;
  return s;
}

function normTenantId(tenantId) {
  if (tenantId == null) return null;
  const s = String(tenantId).trim();
  if (!s || s === '*' || /[\r\n\0\s]/.test(s)) return null;
  return s;
}

function bindingKey(surface, externalId, tenantId = null) {
  const base = `${normSurface(surface)}:${normExtId(externalId)}`;
  const tid = normTenantId(tenantId);
  return tid ? `${tid}::${base}` : base;
}

function generateOtpCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += OTP_ALPHABET[bytes[i] % OTP_ALPHABET.length];
  }
  return out;
}

function hashOtpCode(code, salt) {
  return crypto.createHmac('sha256', String(salt)).update(String(code || '').trim().toUpperCase(), 'utf8').digest('hex');
}

function writeAtomicJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function createMemoryChallengeStore() {
  const map = new Map();
  return {
    get: (id) => map.get(id),
    set: (id, value) => map.set(id, value),
    delete: (id) => map.delete(id),
    values: () => map.values(),
    entries: () => map.entries(),
  };
}

export function createPrincipalProvider({
  storePath = null,
  ownerPrincipalId = null,
  initialLinks = [],
  tenantId: defaultTenantIdOpt = null,
  tenantScoped = false,
  requireOwnerProof = null,
  strictHumanCount = null,
  requireChallengeId = null,
  strictOwnerProofVerifier = null,
  ownerProofVerifier = null,
  challengeStore = null,
  maxRedeemFailuresPerWindow = 5,
  redeemWindowMs = 15 * 60_000,
  now = () => new Date(),
} = {}) {
  const absStore = storePath ? path.resolve(String(storePath)) : null;
  const ownerId = ownerPrincipalId ? normPrincipalId(ownerPrincipalId) : null;
  const defaultTenantId = normTenantId(defaultTenantIdOpt);
  const isTenantScoped = Boolean(tenantScoped || defaultTenantId);
  const strictOwnerProofDefault = requireOwnerProof != null ? Boolean(requireOwnerProof) : isTenantScoped;
  const strictHumanCountDefault = strictHumanCount != null ? Boolean(strictHumanCount) : isTenantScoped;
  const requireChallengeIdDefault = requireChallengeId != null ? Boolean(requireChallengeId) : isTenantScoped;
  const enforceOwnerProofVerifier = strictOwnerProofVerifier != null ? Boolean(strictOwnerProofVerifier) : isTenantScoped;

  let state = {
    schema: PRINCIPAL_STORE_SCHEMA,
    ownerPrincipalId: ownerId,
    links: {},
  };

  // Pluggable ephemeral 1-time OTP link challenge store (never grants owner role)
  const linkChallenges = challengeStore || createMemoryChallengeStore();
  const challengeIssueHistory = new Map();
  const redeemerFailureHistory = new Map();

  if (absStore && fs.existsSync(absStore)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(absStore, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.links && typeof parsed.links === 'object') {
        state = {
          schema: PRINCIPAL_STORE_SCHEMA,
          ownerPrincipalId: ownerId || parsed.ownerPrincipalId || null,
          links: { ...parsed.links },
        };
      }
    } catch { /* start clean if unreadable */ }
  }

  function persist() {
    if (!absStore) return;
    writeAtomicJson(absStore, state);
  }

  function resolveEffectiveTenant(tenantId) {
    const tid = normTenantId(tenantId) || defaultTenantId;
    if (isTenantScoped && !tid) {
      const err = new Error('ERR_TENANT_ID_REQUIRED');
      err.code = 'ERR_TENANT_ID_REQUIRED';
      throw err;
    }
    return tid;
  }

  function linkIdentity({
    principalId,
    surface,
    externalId,
    tenantId = null,
    role = null,
    verifiedBy = 'owner',
    proofVerified = false,
    proof = null,
    requireProof = null,
    workspaceScope = null,
    label = null,
    force = false,
  } = {}) {
    const pid = normPrincipalId(principalId);
    const surf = normSurface(surface);
    const ext = normExtId(externalId);
    const tid = resolveEffectiveTenant(tenantId);
    const reqScope = normWorkspaceScope(workspaceScope);
    const key = bindingKey(surf, ext, tid);
    const existing = state.links[key];

    // Existence-oracle safe: NEVER embed existing.principalId or key in error message.
    if (existing && existing.principalId !== pid && !force) {
      const err = new Error('ERR_IDENTITY_ALREADY_BOUND');
      err.code = 'ERR_IDENTITY_ALREADY_BOUND';
      throw err;
    }

    const effectiveRole = role
      ? (VALID_ROLES.has(String(role)) ? String(role) : 'member')
      : (state.ownerPrincipalId && pid === state.ownerPrincipalId ? 'owner' : 'internal');

    const targetsOwner = Boolean(
      effectiveRole === 'owner'
      || (state.ownerPrincipalId && pid === state.ownerPrincipalId),
    );
    const enforceProof = requireProof != null ? Boolean(requireProof) : strictOwnerProofDefault;
    const method = String(verifiedBy || 'owner').trim();

    let effectiveProofVerified = false;
    let proofMode = 'none';

    if (targetsOwner && enforceProof) {
      if (!STRICT_OWNER_PROOF_SET.has(method)) {
        const err = new Error(`ERR_OWNER_PROOF_REQUIRED:${method}`);
        err.code = 'ERR_OWNER_PROOF_REQUIRED';
        throw err;
      }
      if (typeof ownerProofVerifier === 'function') {
        const verified = ownerProofVerifier({
          method,
          proof,
          principalId: pid,
          surface: surf,
          externalId: ext,
          tenantId: tid,
          workspaceScope: reqScope,
        });
        if (verified !== true) {
          const err = new Error(`ERR_OWNER_CHALLENGE_UNVERIFIED:${method}`);
          err.code = 'ERR_OWNER_CHALLENGE_UNVERIFIED';
          throw err;
        }
        effectiveProofVerified = true;
        proofMode = 'verifier';
      } else {
        if (enforceOwnerProofVerifier) {
          const err = new Error('ERR_OWNER_VERIFIER_REQUIRED');
          err.code = 'ERR_OWNER_VERIFIER_REQUIRED';
          throw err;
        }
        if (CHALLENGE_REQUIRED_METHODS.has(method) && proofVerified !== true) {
          const err = new Error(`ERR_OWNER_CHALLENGE_UNVERIFIED:${method}`);
          err.code = 'ERR_OWNER_CHALLENGE_UNVERIFIED';
          throw err;
        }
        effectiveProofVerified = Boolean(proofVerified || !CHALLENGE_REQUIRED_METHODS.has(method));
        proofMode = 'caller_asserted';
      }
    } else {
      effectiveProofVerified = Boolean(proofVerified || !CHALLENGE_REQUIRED_METHODS.has(method));
      proofMode = proofVerified ? 'caller_asserted' : 'not_required';
    }

    const record = {
      key,
      tenantId: tid,
      principalId: pid,
      surface: surf,
      externalId: ext,
      role: effectiveRole,
      verifiedBy: method,
      proofVerified: effectiveProofVerified,
      proofMode,
      verifiedAt: now().toISOString(),
      workspaceScope: reqScope,
      label: label ? String(label).trim() : null,
    };
    state.links[key] = record;
    persist();
    return { ...record };
  }

  function unlinkIdentity({ surface, externalId, tenantId = null } = {}) {
    const tid = resolveEffectiveTenant(tenantId);
    const key = bindingKey(surface, externalId, tid);
    if (!Object.prototype.hasOwnProperty.call(state.links, key)) {
      return { removed: false, key };
    }
    delete state.links[key];
    persist();
    return { removed: true, key };
  }

  function unlinkByPredicate(predicate) {
    if (typeof predicate !== 'function') return { removedCount: 0, keys: [] };
    const removedKeys = [];
    for (const [k, rec] of Object.entries(state.links)) {
      if (predicate({ ...rec })) {
        delete state.links[k];
        removedKeys.push(k);
      }
    }
    if (removedKeys.length > 0) persist();
    return { removedCount: removedKeys.length, keys: removedKeys };
  }

  function hasBindingsFor(principalId, surface = null, { tenantId = null } = {}) {
    const target = normPrincipalId(principalId);
    const surf = surface ? normSurface(surface) : null;
    const tid = normTenantId(tenantId) || defaultTenantId;
    for (const rec of Object.values(state.links)) {
      if (rec.principalId !== target) continue;
      if (surf && rec.surface !== surf) continue;
      if (tid && rec.tenantId !== tid) continue;
      return true;
    }
    return false;
  }

  function getPrincipal({ surface, externalId, tenantId = null } = {}) {
    if (externalId == null || String(externalId).trim() === '') return null;
    const tid = normTenantId(tenantId) || defaultTenantId;
    if (isTenantScoped && !tid) return null;
    const key = bindingKey(surface, externalId, tid);
    const rec = state.links[key];
    return rec ? { ...rec } : null;
  }

  function listIdentities(principalId = null, { tenantId = null } = {}) {
    const tid = normTenantId(tenantId) || defaultTenantId;
    let all = Object.values(state.links).map((r) => ({ ...r }));
    if (tid) all = all.filter((r) => r.tenantId === tid);
    if (!principalId) return all;
    const target = normPrincipalId(principalId);
    return all.filter((r) => r.principalId === target);
  }

  function pruneLinkChallenges(nowMs) {
    for (const [cid, ch] of linkChallenges.entries()) {
      if (ch.used || ch.expiresAtMs <= nowMs || ch.attempts >= ch.maxAttempts) {
        linkChallenges.delete(cid);
      }
    }
  }

  function createLinkChallenge({
    principalId,
    issuerSurface,
    issuerExternalId,
    tenantId = null,
    targetSurface = null,
    workspaceScope = null,
    ttlMs = 5 * 60_000,
    maxAttempts = 3,
    maxPerWindow = 5,
    windowMs = 15 * 60_000,
  } = {}) {
    const pid = normPrincipalId(principalId);
    const tid = resolveEffectiveTenant(tenantId);
    // Hard invariant: OTP cross-surface linking can NEVER target or escalate to ownerPrincipalId
    if (state.ownerPrincipalId && pid === state.ownerPrincipalId) {
      const err = new Error('ERR_OTP_LINK_OWNER_FORBIDDEN');
      err.code = 'ERR_OTP_LINK_OWNER_FORBIDDEN';
      throw err;
    }
    const existingOwnerBind = Object.values(state.links).some(
      (r) => r.principalId === pid && r.role === 'owner' && (!tid || r.tenantId === tid),
    );
    if (existingOwnerBind) {
      const err = new Error('ERR_OTP_LINK_OWNER_FORBIDDEN');
      err.code = 'ERR_OTP_LINK_OWNER_FORBIDDEN';
      throw err;
    }

    const nowMs = now().getTime();
    pruneLinkChallenges(nowMs);

    const rateKey = tid ? `${tid}::${pid}` : pid;
    const hist = (challengeIssueHistory.get(rateKey) || []).filter((ts) => nowMs - ts < windowMs);
    if (hist.length >= Math.max(1, Number(maxPerWindow || 5))) {
      const err = new Error('ERR_OTP_RATE_LIMITED');
      err.code = 'ERR_OTP_RATE_LIMITED';
      throw err;
    }
    hist.push(nowMs);
    challengeIssueHistory.set(rateKey, hist);

    const code = generateOtpCode(6);
    const salt = crypto.randomBytes(16).toString('hex');
    const challengeId = `otp_${crypto.randomBytes(8).toString('hex')}`;
    const effTtl = Math.max(10_000, Math.min(30 * 60_000, Number(ttlMs || 5 * 60_000)));
    const expiresAtMs = nowMs + effTtl;

    linkChallenges.set(challengeId, {
      challengeId,
      tenantId: tid,
      principalId: pid,
      issuerSurface: normSurface(issuerSurface),
      issuerExternalId: normExtId(issuerExternalId),
      targetSurface: targetSurface ? normSurface(targetSurface) : null,
      workspaceScope: normWorkspaceScope(workspaceScope),
      salt,
      codeHash: hashOtpCode(code, salt),
      attempts: 0,
      maxAttempts: Math.max(1, Math.min(10, Number(maxAttempts || 3))),
      used: false,
      createdAtMs: nowMs,
      expiresAtMs,
    });

    return {
      challengeId,
      code,
      tenantId: tid,
      principalId: pid,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
    };
  }

  function redeemLinkChallenge({
    challengeId = null,
    code,
    surface,
    externalId,
    tenantId = null,
    workspaceScope = null,
    label = null,
  } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanCode) {
      return { ok: false, error: 'ERR_OTP_INVALID' };
    }
    const surf = normSurface(surface);
    const ext = normExtId(externalId);
    const tid = normTenantId(tenantId) || defaultTenantId;
    if (isTenantScoped && !tid) {
      return { ok: false, error: 'ERR_TENANT_ID_REQUIRED' };
    }
    const reqScope = normWorkspaceScope(workspaceScope);
    const nowMs = now().getTime();
    pruneLinkChallenges(nowMs);

    const cid = challengeId != null ? String(challengeId).trim() : '';
    if (requireChallengeIdDefault && !cid) {
      return { ok: false, error: 'ERR_OTP_CHALLENGE_ID_REQUIRED' };
    }

    // Per-redeemer brute-force throttle (never burns unrelated principals' challenges!)
    const redeemerKey = `${tid || ''}:${surf}:${ext}`;
    const failures = (redeemerFailureHistory.get(redeemerKey) || []).filter((ts) => nowMs - ts < redeemWindowMs);
    if (failures.length >= Math.max(1, Number(maxRedeemFailuresPerWindow || 5))) {
      return { ok: false, error: 'ERR_OTP_RATE_LIMITED' };
    }

    let matched = null;
    if (cid) {
      const ch = linkChallenges.get(cid);
      if (ch && !ch.used && ch.expiresAtMs > nowMs && ch.attempts < ch.maxAttempts) {
        const tenantOk = !ch.tenantId || ch.tenantId === tid;
        const surfOk = !ch.targetSurface || ch.targetSurface === surf;
        const scopeOk = !ch.workspaceScope || (reqScope && ch.workspaceScope === reqScope);
        if (tenantOk && surfOk && scopeOk) {
          const candidateHash = hashOtpCode(cleanCode, ch.salt);
          const a = Buffer.from(candidateHash, 'hex');
          const b = Buffer.from(ch.codeHash, 'hex');
          if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
            matched = ch;
          } else {
            // Only increment attempts on the explicitly targeted challengeId!
            ch.attempts += 1;
            linkChallenges.set(cid, ch);
          }
        }
      }
    } else {
      // Legacy lookup without challengeId: NEVER increment attempts on unrelated open challenges (fixes global OTP DoS).
      for (const ch of linkChallenges.values()) {
        if (ch.used || ch.expiresAtMs <= nowMs) continue;
        if (ch.attempts >= ch.maxAttempts) continue;
        if (ch.tenantId && ch.tenantId !== tid) continue;
        if (ch.targetSurface && ch.targetSurface !== surf) continue;
        if (ch.workspaceScope && reqScope && ch.workspaceScope !== reqScope) continue;
        if (ch.workspaceScope && !reqScope) continue;

        const candidateHash = hashOtpCode(cleanCode, ch.salt);
        const a = Buffer.from(candidateHash, 'hex');
        const b = Buffer.from(ch.codeHash, 'hex');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          matched = ch;
          break;
        }
      }
    }

    pruneLinkChallenges(nowMs);
    if (!matched) {
      failures.push(nowMs);
      redeemerFailureHistory.set(redeemerKey, failures);
      return { ok: false, error: 'ERR_OTP_INVALID_OR_EXPIRED' };
    }

    // Defense-in-depth: never allow OTP redemption to bind onto ownerPrincipalId
    if (state.ownerPrincipalId && matched.principalId === state.ownerPrincipalId) {
      matched.used = true;
      linkChallenges.delete(matched.challengeId);
      return { ok: false, error: 'ERR_OTP_LINK_OWNER_FORBIDDEN' };
    }

    // Prevent hijacking an identity already bound to owner or another principal
    const existing = getPrincipal({ surface: surf, externalId: ext, tenantId: tid });
    if (existing && existing.principalId !== matched.principalId) {
      matched.attempts += 1;
      linkChallenges.set(matched.challengeId, matched);
      return { ok: false, error: 'ERR_IDENTITY_ALREADY_BOUND' };
    }

    matched.used = true;
    linkChallenges.delete(matched.challengeId);
    redeemerFailureHistory.delete(redeemerKey);

    const record = linkIdentity({
      principalId: matched.principalId,
      surface: surf,
      externalId: ext,
      tenantId: tid,
      role: 'member',
      verifiedBy: 'otp_dm_link',
      proofVerified: true,
      requireProof: false,
      workspaceScope: reqScope || matched.workspaceScope,
      label,
      force: false,
    });
    return { ok: true, principalId: matched.principalId, record };
  }

  function resolveTurnIdentity({
    surface = 'web',
    senderId,
    senderName = null,
    tenantId = null,
    roomId = null,
    isGroup = false,
    humanCount = null,
    workspaceScope = null,
    strictHumanCount: strictHumanCountCall = null,
  } = {}) {
    const surf = normSurface(surface);
    const rawSender = String(senderId ?? '').trim();
    const tid = normTenantId(tenantId) || defaultTenantId;
    const scope = normWorkspaceScope(workspaceScope);
    const parsedHumanCount = humanCount != null && Number.isFinite(Number(humanCount))
      ? Math.max(0, Math.floor(Number(humanCount)))
      : null;
    const isMultiHuman = parsedHumanCount != null && parsedHumanCount > 1;
    const effectiveIsGroup = Boolean(isGroup || isMultiHuman);
    const enforceStrictHuman = strictHumanCountCall != null ? Boolean(strictHumanCountCall) : strictHumanCountDefault;

    const rawBinding = rawSender ? getPrincipal({ surface: surf, externalId: rawSender, tenantId: tid }) : null;

    // Workspace-scope isolation: if binding is pinned to a workspaceScope, request MUST match it!
    // Prevents Owner of Workspace A from escalating inside Workspace B.
    const scopeMismatch = Boolean(
      rawBinding
      && rawBinding.workspaceScope
      && (!scope || rawBinding.workspaceScope !== scope),
    );
    const binding = scopeMismatch ? null : rawBinding;

    if (binding) {
      const isOwner = Boolean(
        binding.role === 'owner'
        || (state.ownerPrincipalId && binding.principalId === state.ownerPrincipalId),
      );
      const trust = isOwner ? 'owner' : (binding.role === 'internal' ? 'internal' : 'external');
      const singleHumanVerified = enforceStrictHuman
        ? parsedHumanCount === 1
        : (parsedHumanCount == null || parsedHumanCount === 1);
      const isStrictOwnerDm = Boolean(!effectiveIsGroup && isOwner && singleHumanVerified);
      const allowOwnerCapsule = isStrictOwnerDm;
      const allowCrossSurface = Boolean(!effectiveIsGroup && singleHumanVerified);
      return {
        linked: true,
        tenantId: tid,
        surface: surf,
        principalId: binding.principalId,
        role: binding.role,
        isOwner,
        trust,
        memoryUserId: binding.principalId,
        crossSurfaceUser: allowCrossSurface,
        memoryChannel: allowCrossSurface ? 'unified' : surf,
        roomId: roomId != null ? String(roomId) : null,
        workspaceScope: scope,
        scopeMismatch: false,
        humanCount: parsedHumanCount,
        isGroup: effectiveIsGroup,
        isStrictOwnerDm,
        allowOwnerCapsule,
        effectiveSender: {
          id: binding.principalId,
          channelId: `${surf}:${rawSender}`,
          name: senderName || binding.label || binding.principalId,
          isOwner,
        },
      };
    }

    // Strictly isolated unlinked/external identity -- never collides across surfaces, tenants, or with owner
    const tenantPrefix = tid ? `${tid}_` : '';
    const isolatedId = rawSender ? `ext_${tenantPrefix}${surf}_${rawSender}` : `ext_${tenantPrefix}${surf}_anonymous`;
    return {
      linked: false,
      tenantId: tid,
      surface: surf,
      principalId: null,
      role: 'external',
      isOwner: false,
      trust: 'external',
      memoryUserId: isolatedId,
      crossSurfaceUser: false,
      memoryChannel: surf,
      roomId: roomId != null ? String(roomId) : null,
      workspaceScope: scope,
      scopeMismatch,
      humanCount: parsedHumanCount,
      isGroup: effectiveIsGroup,
      isStrictOwnerDm: false,
      allowOwnerCapsule: false,
      effectiveSender: {
        id: isolatedId,
        channelId: `${surf}:${rawSender || 'anonymous'}`,
        name: senderName || null,
        isOwner: false,
      },
    };
  }

  for (const link of Array.isArray(initialLinks) ? initialLinks : []) {
    if (link && link.principalId && link.surface && link.externalId) {
      linkIdentity({ ...link, force: true, requireProof: false });
    }
  }

  return {
    get ownerPrincipalId() { return state.ownerPrincipalId; },
    get tenantId() { return defaultTenantId; },
    linkIdentity,
    unlinkIdentity,
    unlinkByPredicate,
    hasBindingsFor,
    getPrincipal,
    listIdentities,
    createLinkChallenge,
    redeemLinkChallenge,
    resolveTurnIdentity,
  };
}
