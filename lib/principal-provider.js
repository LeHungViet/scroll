// SCROLL 2.22 -- sec 54 Cross-Surface Principal Identity, Owner-Proof Gate & OTP Linking (`PrincipalProvider`).
// Zero-dep, pure ASCII, Node >= 20.
//
// Maps verified external surface identities (web, telegram, zalo, slack, messenger, voice, w24)
// onto a canonical `principalId` so the same verified user shares DM memory across surfaces,
// while strictly isolating unlinked/external senders, requiring verified owner proof before
// binding any external surface onto `ownerPrincipalId`, enforcing Strict 1-1 Owner DM checks,
// and providing 1-time OTP linking strictly for non-owner principals.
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
    throw new Error(`ERR_INVALID_EXTERNAL_ID:${s}`);
  }
  return s;
}

function normPrincipalId(principalId) {
  const s = String(principalId ?? '').trim();
  if (!s || s === '*' || /[\r\n\0\s]/.test(s)) {
    throw new Error(`ERR_INVALID_PRINCIPAL_ID:${s}`);
  }
  return s;
}

function normWorkspaceScope(scope) {
  if (scope == null) return null;
  const s = String(scope).trim();
  if (!s || s === '*' || /[\r\n\0]/.test(s)) return null;
  return s;
}

function bindingKey(surface, externalId) {
  return `${normSurface(surface)}:${normExtId(externalId)}`;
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

export function createPrincipalProvider({
  storePath = null,
  ownerPrincipalId = null,
  initialLinks = [],
  requireOwnerProof = false,
  now = () => new Date(),
} = {}) {
  const absStore = storePath ? path.resolve(String(storePath)) : null;
  const ownerId = ownerPrincipalId ? normPrincipalId(ownerPrincipalId) : null;
  const strictOwnerProofDefault = Boolean(requireOwnerProof);

  let state = {
    schema: PRINCIPAL_STORE_SCHEMA,
    ownerPrincipalId: ownerId,
    links: {},
  };

  // Ephemeral in-memory 1-time OTP link challenges (never grants owner role)
  const linkChallenges = new Map();
  const challengeIssueHistory = new Map();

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

  function linkIdentity({
    principalId,
    surface,
    externalId,
    role = null,
    verifiedBy = 'owner',
    proofVerified = false,
    requireProof = null,
    workspaceScope = null,
    label = null,
    force = false,
  } = {}) {
    const pid = normPrincipalId(principalId);
    const surf = normSurface(surface);
    const ext = normExtId(externalId);
    const key = `${surf}:${ext}`;
    const existing = state.links[key];

    if (existing && existing.principalId !== pid && !force) {
      const err = new Error(`ERR_IDENTITY_ALREADY_BOUND:${key}->${existing.principalId}`);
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

    if (targetsOwner && enforceProof) {
      if (!STRICT_OWNER_PROOF_SET.has(method)) {
        const err = new Error(`ERR_OWNER_PROOF_REQUIRED:${method}`);
        err.code = 'ERR_OWNER_PROOF_REQUIRED';
        throw err;
      }
      if (CHALLENGE_REQUIRED_METHODS.has(method) && proofVerified !== true) {
        const err = new Error(`ERR_OWNER_CHALLENGE_UNVERIFIED:${method}`);
        err.code = 'ERR_OWNER_CHALLENGE_UNVERIFIED';
        throw err;
      }
    }

    const record = {
      key,
      principalId: pid,
      surface: surf,
      externalId: ext,
      role: effectiveRole,
      verifiedBy: method,
      proofVerified: Boolean(proofVerified || !CHALLENGE_REQUIRED_METHODS.has(method)),
      verifiedAt: now().toISOString(),
      workspaceScope: normWorkspaceScope(workspaceScope),
      label: label ? String(label).trim() : null,
    };
    state.links[key] = record;
    persist();
    return { ...record };
  }

  function unlinkIdentity({ surface, externalId } = {}) {
    const key = bindingKey(surface, externalId);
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

  function hasBindingsFor(principalId, surface = null) {
    const target = normPrincipalId(principalId);
    const surf = surface ? normSurface(surface) : null;
    for (const rec of Object.values(state.links)) {
      if (rec.principalId !== target) continue;
      if (surf && rec.surface !== surf) continue;
      return true;
    }
    return false;
  }

  function getPrincipal({ surface, externalId } = {}) {
    if (externalId == null || String(externalId).trim() === '') return null;
    const key = bindingKey(surface, externalId);
    const rec = state.links[key];
    return rec ? { ...rec } : null;
  }

  function listIdentities(principalId = null) {
    const all = Object.values(state.links).map((r) => ({ ...r }));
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
    targetSurface = null,
    workspaceScope = null,
    ttlMs = 5 * 60_000,
    maxAttempts = 3,
    maxPerWindow = 5,
    windowMs = 15 * 60_000,
  } = {}) {
    const pid = normPrincipalId(principalId);
    // Hard invariant: OTP cross-surface linking can NEVER target or escalate to ownerPrincipalId
    if (state.ownerPrincipalId && pid === state.ownerPrincipalId) {
      const err = new Error('ERR_OTP_LINK_OWNER_FORBIDDEN');
      err.code = 'ERR_OTP_LINK_OWNER_FORBIDDEN';
      throw err;
    }
    const existingOwnerBind = Object.values(state.links).some(
      (r) => r.principalId === pid && r.role === 'owner',
    );
    if (existingOwnerBind) {
      const err = new Error('ERR_OTP_LINK_OWNER_FORBIDDEN');
      err.code = 'ERR_OTP_LINK_OWNER_FORBIDDEN';
      throw err;
    }

    const nowMs = now().getTime();
    pruneLinkChallenges(nowMs);

    const hist = (challengeIssueHistory.get(pid) || []).filter((ts) => nowMs - ts < windowMs);
    if (hist.length >= Math.max(1, Number(maxPerWindow || 5))) {
      const err = new Error('ERR_OTP_RATE_LIMITED');
      err.code = 'ERR_OTP_RATE_LIMITED';
      throw err;
    }
    hist.push(nowMs);
    challengeIssueHistory.set(pid, hist);

    const code = generateOtpCode(6);
    const salt = crypto.randomBytes(16).toString('hex');
    const challengeId = `otp_${crypto.randomBytes(8).toString('hex')}`;
    const effTtl = Math.max(10_000, Math.min(30 * 60_000, Number(ttlMs || 5 * 60_000)));
    const expiresAtMs = nowMs + effTtl;

    linkChallenges.set(challengeId, {
      challengeId,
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
      principalId: pid,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
    };
  }

  function redeemLinkChallenge({
    code,
    surface,
    externalId,
    workspaceScope = null,
    label = null,
  } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanCode) {
      return { ok: false, error: 'ERR_OTP_INVALID' };
    }
    const surf = normSurface(surface);
    const ext = normExtId(externalId);
    const reqScope = normWorkspaceScope(workspaceScope);
    const nowMs = now().getTime();

    let matched = null;
    for (const ch of linkChallenges.values()) {
      if (ch.used || ch.expiresAtMs <= nowMs) continue;
      if (ch.attempts >= ch.maxAttempts) continue;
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
      ch.attempts += 1;
    }

    pruneLinkChallenges(nowMs);
    if (!matched) {
      return { ok: false, error: 'ERR_OTP_INVALID_OR_EXPIRED' };
    }

    // Defense-in-depth: never allow OTP redemption to bind onto ownerPrincipalId
    if (state.ownerPrincipalId && matched.principalId === state.ownerPrincipalId) {
      matched.used = true;
      linkChallenges.delete(matched.challengeId);
      return { ok: false, error: 'ERR_OTP_LINK_OWNER_FORBIDDEN' };
    }

    // Prevent hijacking an identity already bound to owner or another principal
    const existing = getPrincipal({ surface: surf, externalId: ext });
    if (existing && existing.principalId !== matched.principalId) {
      matched.attempts += 1;
      return { ok: false, error: 'ERR_IDENTITY_ALREADY_BOUND' };
    }

    matched.used = true;
    linkChallenges.delete(matched.challengeId);

    const record = linkIdentity({
      principalId: matched.principalId,
      surface: surf,
      externalId: ext,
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
    roomId = null,
    isGroup = false,
    humanCount = null,
    workspaceScope = null,
  } = {}) {
    const surf = normSurface(surface);
    const rawSender = String(senderId ?? '').trim();
    const binding = rawSender ? getPrincipal({ surface: surf, externalId: rawSender }) : null;
    const scope = normWorkspaceScope(workspaceScope);
    const parsedHumanCount = humanCount != null && Number.isFinite(Number(humanCount))
      ? Math.max(0, Math.floor(Number(humanCount)))
      : null;
    const isMultiHuman = parsedHumanCount != null && parsedHumanCount > 1;
    const effectiveIsGroup = Boolean(isGroup || isMultiHuman);

    if (binding) {
      const isOwner = Boolean(
        binding.role === 'owner'
        || (state.ownerPrincipalId && binding.principalId === state.ownerPrincipalId),
      );
      const trust = isOwner ? 'owner' : (binding.role === 'internal' ? 'internal' : 'external');
      const isStrictOwnerDm = Boolean(!effectiveIsGroup && isOwner && (parsedHumanCount == null || parsedHumanCount === 1));
      const allowOwnerCapsule = isStrictOwnerDm;
      const allowCrossSurface = Boolean(!effectiveIsGroup && (parsedHumanCount == null || parsedHumanCount === 1));
      return {
        linked: true,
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

    // Strictly isolated unlinked/external identity -- never collides across surfaces or with owner
    const isolatedId = rawSender ? `ext_${surf}_${rawSender}` : `ext_${surf}_anonymous`;
    return {
      linked: false,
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
