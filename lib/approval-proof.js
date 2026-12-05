// SCROLL 2.32 -- `scroll-approval-proof/v1`: a signed, portable human-approval decision receipt.
// Zero runtime dependencies, ZERO filesystem/network I/O, pure ASCII source (Node >= 20).
//
// One approval, many relying parties: a host that already collected a human decision issues a
// proof; any other SCROLL host verifies it with a PURE function and records the approval as
// satisfied, instead of asking the same person to approve the same work twice.
//
// The verifier owns nothing: the CALLER supplies the trust keys, the clock, the policy context
// (audience, hard locks, accepted policy versions, required levels) and the replay guard.
// A proof is evidence of a decision, never an execution key: short-lived execution credentials
// stay with the relying party's own gate.
import crypto from 'node:crypto';
import { canonicalizeJcs, isSha256Ref } from './canonical-json.js';

export const APPROVAL_PROOF_SCHEMA = 'scroll-approval-proof/v1';
export const APPROVAL_PROOF_ALG = 'Ed25519';
export const APPROVAL_PROOF_SIGNING_PREFIX = `${APPROVAL_PROOF_SCHEMA}\n`;
export const APPROVAL_PROOF_DEFAULT_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const APPROVAL_PROOF_DEFAULT_CLOCK_SKEW_MS = 60_000;
export const APPROVAL_PROOF_MAX_CLOCK_SKEW_MS = 300_000;

export const APPROVAL_PROOF_FIELDS = Object.freeze([
  'v',
  'alg',
  'kid',
  'issuer',
  'proofId',
  'tenantId',
  'action',
  'operationId',
  'recordVersion',
  'policyVersion',
  'contentHash',
  'commandHash',
  'levels',
  'audience',
  'issuedAtMs',
  'expiresAtMs',
  'sig',
]);

export const APPROVAL_PROOF_LEVEL_FIELDS = Object.freeze(['level', 'role', 'approverId', 'decidedAtMs']);

/** Verification result codes, in the order the verifier checks them. */
export const APPROVAL_PROOF_CODES = Object.freeze({
  VALID: 'PROOF_VALID',
  VERIFIER_MISCONFIGURED: 'ERR_PROOF_VERIFIER_MISCONFIGURED',
  MALFORMED: 'ERR_PROOF_MALFORMED',
  UNKNOWN_FIELD: 'ERR_PROOF_UNKNOWN_FIELD',
  SCHEMA_UNSUPPORTED: 'ERR_PROOF_SCHEMA_UNSUPPORTED',
  ALG_UNSUPPORTED: 'ERR_PROOF_ALG_UNSUPPORTED',
  KEY_UNTRUSTED: 'ERR_PROOF_KEY_UNTRUSTED',
  SIGNATURE_INVALID: 'ERR_PROOF_SIGNATURE_INVALID',
  TENANT_MISMATCH: 'ERR_PROOF_TENANT_MISMATCH',
  AUDIENCE_MISMATCH: 'ERR_PROOF_AUDIENCE_MISMATCH',
  NOT_YET_VALID: 'ERR_PROOF_NOT_YET_VALID',
  EXPIRED: 'ERR_PROOF_EXPIRED',
  TTL_TOO_LONG: 'ERR_PROOF_TTL_TOO_LONG',
  POLICY_VERSION_REJECTED: 'ERR_PROOF_POLICY_VERSION_REJECTED',
  INSUFFICIENT_LEVELS: 'ERR_PROOF_INSUFFICIENT_LEVELS',
  REQUIRED_ROLE_MISSING: 'ERR_PROOF_REQUIRED_ROLE_MISSING',
  L3_LOCKED: 'ERR_PROOF_L3_LOCKED',
  ACTION_MISMATCH: 'ERR_PROOF_ACTION_MISMATCH',
  CONTENT_HASH_MISMATCH: 'ERR_PROOF_CONTENT_HASH_MISMATCH',
  COMMAND_HASH_MISMATCH: 'ERR_PROOF_COMMAND_HASH_MISMATCH',
  OPERATION_MISMATCH: 'ERR_PROOF_OPERATION_MISMATCH',
  RECORD_VERSION_MISMATCH: 'ERR_PROOF_RECORD_VERSION_MISMATCH',
  REPLAYED: 'ERR_PROOF_REPLAYED',
});

const C = APPROVAL_PROOF_CODES;
const FIELD_SET = new Set(APPROVAL_PROOF_FIELDS);
const LEVEL_FIELD_SET = new Set(APPROVAL_PROOF_LEVEL_FIELDS);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;
const ACTION_RE = /^[a-z0-9][a-z0-9_.:-]{0,127}$/;
const B64URL_SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const B64URL_KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_LEVELS = 16;
const MAX_AUDIENCE = 32;
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isId(v, max = 200) {
  return typeof v === 'string' && v.length <= max && ID_RE.test(v);
}

function isSafeInt(v, min = 0) {
  return Number.isSafeInteger(v) && v >= min;
}

function fail(code, reason, extra = {}) {
  return Object.freeze({ ok: false, code, reason, ...extra });
}

/** Canonical action form shared with the Ops kernel: lowercase, `[a-z0-9_.:-]`, <= 128 chars. */
export function canonicalApprovalAction(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
}

/**
 * Structural validation of a proof object (no crypto, no policy). Unknown fields are rejected,
 * never ignored (SPEC sec 28 corollary: fail closed on input you do not understand).
 */
export function validateApprovalProofShape(proof, { requireSignature = true } = {}) {
  if (!isPlainObject(proof)) return fail(C.MALFORMED, 'Proof must be a JSON object.');
  const rejected = Object.keys(proof).filter((k) => !FIELD_SET.has(k));
  if (rejected.length) return fail(C.UNKNOWN_FIELD, 'Proof carries fields this verifier does not understand.', { rejected });
  if (proof.v !== APPROVAL_PROOF_SCHEMA) return fail(C.SCHEMA_UNSUPPORTED, `Expected v="${APPROVAL_PROOF_SCHEMA}".`);
  if (proof.alg !== APPROVAL_PROOF_ALG) return fail(C.ALG_UNSUPPORTED, `Only alg="${APPROVAL_PROOF_ALG}" is accepted.`);

  const problems = [];
  for (const [field, max] of [['kid', 128], ['issuer', 200], ['proofId', 128], ['tenantId', 128], ['operationId', 200], ['recordVersion', 64], ['policyVersion', 64]]) {
    if (!isId(proof[field], max)) problems.push(field);
  }
  if (typeof proof.action !== 'string' || !ACTION_RE.test(proof.action)) problems.push('action');
  if (!isSha256Ref(proof.contentHash)) problems.push('contentHash');
  if (!isSha256Ref(proof.commandHash)) problems.push('commandHash');
  if (!isSafeInt(proof.issuedAtMs, 1)) problems.push('issuedAtMs');
  if (!isSafeInt(proof.expiresAtMs, 1) || !(proof.expiresAtMs > proof.issuedAtMs)) problems.push('expiresAtMs');

  if (!Array.isArray(proof.audience) || proof.audience.length < 1 || proof.audience.length > MAX_AUDIENCE
    || !proof.audience.every((a) => isId(a, 200)) || new Set(proof.audience).size !== proof.audience.length) {
    problems.push('audience');
  }

  if (!Array.isArray(proof.levels) || proof.levels.length < 1 || proof.levels.length > MAX_LEVELS) {
    problems.push('levels');
  } else {
    const approvers = new Set();
    proof.levels.forEach((lvl, idx) => {
      if (!isPlainObject(lvl) || Object.keys(lvl).some((k) => !LEVEL_FIELD_SET.has(k))) {
        problems.push(`levels[${idx}]`);
        return;
      }
      if (!Number.isSafeInteger(lvl.level) || lvl.level < 1 || lvl.level > MAX_LEVELS) problems.push(`levels[${idx}].level`);
      if (!isId(lvl.role, 64)) problems.push(`levels[${idx}].role`);
      if (!isId(lvl.approverId, 200)) problems.push(`levels[${idx}].approverId`);
      if (!isSafeInt(lvl.decidedAtMs, 1)) problems.push(`levels[${idx}].decidedAtMs`);
      if (approvers.has(lvl.approverId)) problems.push(`levels[${idx}].approverId:duplicate`);
      approvers.add(lvl.approverId);
    });
  }

  if (requireSignature && (typeof proof.sig !== 'string' || !B64URL_SIG_RE.test(proof.sig))) problems.push('sig');
  if (problems.length) return fail(C.MALFORMED, 'Proof fields are missing or invalid.', { fields: problems });
  return Object.freeze({ ok: true });
}

/** Exact bytes an issuer signs and a verifier checks: prefix + RFC 8785 JSON of the proof minus `sig`. */
export function approvalProofSigningInput(proof) {
  const unsigned = {};
  for (const k of Object.keys(proof || {})) {
    if (k !== 'sig') unsigned[k] = proof[k];
  }
  return Buffer.from(`${APPROVAL_PROOF_SIGNING_PREFIX}${canonicalizeJcs(unsigned)}`, 'utf8');
}

/** Accepts a KeyObject, PEM, Ed25519 JWK `{kty:'OKP',crv:'Ed25519',x}` or raw 32-byte base64url `x`. */
export function importApprovalPublicKey(input) {
  if (input && typeof input === 'object' && typeof input.asymmetricKeyType === 'string') {
    if (input.type === 'public' && input.asymmetricKeyType === 'ed25519') return input;
    if (input.type === 'private' && input.asymmetricKeyType === 'ed25519') return crypto.createPublicKey(input);
    throw new Error('ERR_PROOF_KEY_FORMAT: KeyObject must be Ed25519');
  }
  let raw = null;
  if (typeof input === 'string' && input.includes('-----BEGIN')) {
    const key = crypto.createPublicKey(input);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('ERR_PROOF_KEY_FORMAT: PEM key must be Ed25519');
    return key;
  }
  if (typeof input === 'string') raw = input;
  else if (isPlainObject(input) && input.kty === 'OKP' && input.crv === 'Ed25519') raw = input.x;
  if (typeof raw !== 'string' || !B64URL_KEY_RE.test(raw)) {
    throw new Error('ERR_PROOF_KEY_FORMAT: expected an Ed25519 public key (PEM, JWK or 32-byte base64url)');
  }
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== 32) throw new Error('ERR_PROOF_KEY_FORMAT: Ed25519 public key must be 32 bytes');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, bytes]), format: 'der', type: 'spki' });
}

/** Accepts a KeyObject, PEM, Ed25519 JWK with `d`, or `{ seed: <32-byte base64url> }`. */
export function importApprovalPrivateKey(input) {
  if (input && typeof input === 'object' && typeof input.asymmetricKeyType === 'string') {
    if (input.type === 'private' && input.asymmetricKeyType === 'ed25519') return input;
    throw new Error('ERR_PROOF_KEY_FORMAT: private KeyObject must be Ed25519');
  }
  if (typeof input === 'string' && input.includes('-----BEGIN')) {
    const key = crypto.createPrivateKey(input);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('ERR_PROOF_KEY_FORMAT: PEM key must be Ed25519');
    return key;
  }
  let seed = null;
  if (isPlainObject(input) && typeof input.seed === 'string') seed = input.seed;
  else if (isPlainObject(input) && input.kty === 'OKP' && input.crv === 'Ed25519' && typeof input.d === 'string') seed = input.d;
  if (typeof seed !== 'string' || !B64URL_KEY_RE.test(seed)) {
    throw new Error('ERR_PROOF_KEY_FORMAT: expected an Ed25519 private key (PEM, JWK with d, or { seed })');
  }
  const bytes = Buffer.from(seed, 'base64url');
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, bytes]), format: 'der', type: 'pkcs8' });
}

/** Raw 32-byte public key of an Ed25519 key, as base64url (the JWK `x`). */
export function exportApprovalPublicKeyX(key) {
  const pub = importApprovalPublicKey(key);
  return pub.export({ format: 'jwk' }).x;
}

/**
 * Issuer side: validates the unsigned fields and returns a new, frozen, signed proof.
 * Ed25519 is deterministic, so the same key and fields always produce the same signature.
 */
export function signApprovalProof(fields, { privateKey } = {}) {
  const unsigned = { ...(isPlainObject(fields) ? fields : {}), v: APPROVAL_PROOF_SCHEMA, alg: APPROVAL_PROOF_ALG };
  delete unsigned.sig;
  const shape = validateApprovalProofShape(unsigned, { requireSignature: false });
  if (!shape.ok) {
    const err = new Error(`${shape.code}: ${shape.reason}${shape.fields ? ` (${shape.fields.join(', ')})` : ''}${shape.rejected ? ` (${shape.rejected.join(', ')})` : ''}`);
    err.code = shape.code;
    throw err;
  }
  const key = importApprovalPrivateKey(privateKey);
  const sig = crypto.sign(null, approvalProofSigningInput(unsigned), key).toString('base64url');
  return Object.freeze({ ...unsigned, sig });
}

function normalizeTrustedKeys(list) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (!isPlainObject(entry) || !isId(entry.kid, 128) || !isId(entry.issuer, 200)) continue;
    let key;
    try {
      key = importApprovalPublicKey(entry.publicKey);
    } catch {
      continue;
    }
    out.push({
      kid: entry.kid,
      issuer: entry.issuer,
      key,
      tenants: Array.isArray(entry.tenants) ? entry.tenants.map(String) : null,
      notBeforeMs: Number.isSafeInteger(entry.notBeforeMs) ? entry.notBeforeMs : null,
      notAfterMs: Number.isSafeInteger(entry.notAfterMs) ? entry.notAfterMs : null,
    });
  }
  return out;
}

function toList(value) {
  if (value instanceof Set) return [...value];
  return Array.isArray(value) ? value : [];
}

/**
 * Pure verifier. Never reads a clock, a file or the network: everything it trusts is passed in.
 *
 * @param {object} proof
 * @param {object} ctx
 * @param {Array}  ctx.trustedKeys  `[{ kid, issuer, publicKey, tenants?, notBeforeMs?, notAfterMs? }]`
 * @param {number} ctx.nowMs        caller's clock (epoch ms)
 * @param {object} ctx.policy       `{ audience, acceptedPolicyVersions?, minLevels?, requiredRoles?,
 *                                     hardLocked?, hardLockedActions?, maxTtlMs?, clockSkewMs? }`
 * @param {object} ctx.expect       the ticket being satisfied: `{ tenantId, action, contentHash,
 *                                     commandHash, operationId?, recordVersion? }`
 * @param {object} ctx.replay       `{ seenProofIds }` or `{ isReplay(proofId) }` -- REQUIRED
 */
export function verifyApprovalProof(proof, {
  trustedKeys = null,
  nowMs = null,
  policy = null,
  expect = null,
  replay = null,
} = {}) {
  // 0. The caller must supply every input the verifier relies on (fail closed).
  const pol = isPlainObject(policy) ? policy : null;
  const exp = isPlainObject(expect) ? expect : null;
  const misconfig = [];
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) misconfig.push('nowMs');
  if (!pol || !isId(pol.audience, 200)) misconfig.push('policy.audience');
  if (!exp) misconfig.push('expect');
  else {
    if (!isId(exp.tenantId, 128)) misconfig.push('expect.tenantId');
    if (!canonicalApprovalAction(exp.action)) misconfig.push('expect.action');
    if (!isSha256Ref(exp.contentHash)) misconfig.push('expect.contentHash');
    if (!isSha256Ref(exp.commandHash)) misconfig.push('expect.commandHash');
  }
  const hasReplayGuard = isPlainObject(replay)
    && (typeof replay.isReplay === 'function' || Array.isArray(replay.seenProofIds) || replay.seenProofIds instanceof Set);
  if (!hasReplayGuard) misconfig.push('replay');
  const keys = normalizeTrustedKeys(trustedKeys);
  if (!keys.length) misconfig.push('trustedKeys');
  if (misconfig.length) {
    return fail(C.VERIFIER_MISCONFIGURED, 'Verifier context is incomplete; refusing to decide.', { fields: misconfig });
  }

  // 1. Structure.
  const shape = validateApprovalProofShape(proof);
  if (!shape.ok) return shape;

  const base = { proofId: proof.proofId, issuer: proof.issuer, kid: proof.kid };

  // 2. Trusted key for (issuer, kid), valid now, allowed for this tenant.
  const key = keys.find((k) => k.kid === proof.kid && k.issuer === proof.issuer);
  if (!key) return fail(C.KEY_UNTRUSTED, 'No trusted key for this issuer and kid.', base);
  if ((key.notBeforeMs !== null && nowMs < key.notBeforeMs) || (key.notAfterMs !== null && nowMs > key.notAfterMs)) {
    return fail(C.KEY_UNTRUSTED, 'Trusted key is outside its validity window.', base);
  }
  if (key.tenants && !key.tenants.includes(proof.tenantId)) {
    return fail(C.KEY_UNTRUSTED, 'Trusted key is not allowed to sign for this tenant.', base);
  }

  // 3. Signature over the canonical bytes.
  let sigOk = false;
  try {
    sigOk = crypto.verify(null, approvalProofSigningInput(proof), key.key, Buffer.from(proof.sig, 'base64url'));
  } catch {
    sigOk = false;
  }
  if (!sigOk) return fail(C.SIGNATURE_INVALID, 'Signature does not match the proof contents.', base);

  // 4. Scope.
  if (proof.tenantId !== exp.tenantId) return fail(C.TENANT_MISMATCH, 'Proof was issued for another tenant.', base);
  if (!proof.audience.includes(pol.audience)) return fail(C.AUDIENCE_MISMATCH, 'This verifier is not in the proof audience.', base);

  // 5. Time (caller's clock, bounded skew).
  const skew = Math.max(0, Math.min(APPROVAL_PROOF_MAX_CLOCK_SKEW_MS,
    Number.isSafeInteger(pol.clockSkewMs) ? pol.clockSkewMs : APPROVAL_PROOF_DEFAULT_CLOCK_SKEW_MS));
  const maxTtl = Number.isSafeInteger(pol.maxTtlMs) && pol.maxTtlMs > 0 ? pol.maxTtlMs : APPROVAL_PROOF_DEFAULT_MAX_TTL_MS;
  if (nowMs + skew < proof.issuedAtMs) return fail(C.NOT_YET_VALID, 'Proof is issued in the future.', base);
  if (nowMs >= proof.expiresAtMs) return fail(C.EXPIRED, 'Proof has expired.', base);
  if (proof.expiresAtMs - proof.issuedAtMs > maxTtl) return fail(C.TTL_TOO_LONG, 'Proof lifetime exceeds the accepted maximum.', base);

  // 6. Policy.
  const versions = toList(pol.acceptedPolicyVersions).map(String);
  if (versions.length && !versions.includes(proof.policyVersion)) {
    return fail(C.POLICY_VERSION_REJECTED, 'Proof was decided under a policy version this verifier does not accept.', base);
  }
  const distinctLevels = new Set(proof.levels.map((l) => l.level)).size;
  const minLevels = Number.isSafeInteger(pol.minLevels) && pol.minLevels > 0 ? pol.minLevels : 1;
  if (distinctLevels < minLevels) {
    return fail(C.INSUFFICIENT_LEVELS, `Proof carries ${distinctLevels} approval level(s); ${minLevels} required.`, base);
  }
  const roles = new Set(proof.levels.map((l) => l.role));
  const missingRoles = toList(pol.requiredRoles).map(String).filter((r) => !roles.has(r));
  if (missingRoles.length) return fail(C.REQUIRED_ROLE_MISSING, 'Required approver roles are missing.', { ...base, missingRoles });

  // 7. Hard-locked (L3) work is never satisfied by an external proof.
  const action = canonicalApprovalAction(exp.action);
  const locked = toList(pol.hardLockedActions).map(canonicalApprovalAction);
  if (pol.hardLocked === true || locked.includes(action) || locked.includes(proof.action)) {
    return fail(C.L3_LOCKED, 'This work is hard-locked; it needs a direct human sign-off at the relying party.', base);
  }

  // 8. Binding to exactly this ticket.
  if (proof.action !== action) return fail(C.ACTION_MISMATCH, 'Proof approves a different action.', base);
  if (proof.contentHash !== exp.contentHash) return fail(C.CONTENT_HASH_MISMATCH, 'Proof approves different content.', base);
  if (proof.commandHash !== exp.commandHash) return fail(C.COMMAND_HASH_MISMATCH, 'Proof approves a different command.', base);
  if (exp.operationId !== undefined && exp.operationId !== null && proof.operationId !== String(exp.operationId)) {
    return fail(C.OPERATION_MISMATCH, 'Proof approves a different operation.', base);
  }
  if (exp.recordVersion !== undefined && exp.recordVersion !== null && proof.recordVersion !== String(exp.recordVersion)) {
    return fail(C.RECORD_VERSION_MISMATCH, 'The record changed since the decision was made.', base);
  }

  // 9. Replay (caller's memory of consumed proofs).
  const replayed = typeof replay.isReplay === 'function'
    ? replay.isReplay(proof.proofId) === true
    : toList(replay.seenProofIds).includes(proof.proofId);
  if (replayed) return fail(C.REPLAYED, 'This proof was already consumed.', base);

  const approvers = proof.levels.map((l) => l.approverId);
  return Object.freeze({
    ok: true,
    code: C.VALID,
    reason: 'Proof is authentic, in scope, in time and bound to this ticket.',
    ...base,
    tenantId: proof.tenantId,
    action: proof.action,
    operationId: proof.operationId,
    policyVersion: proof.policyVersion,
    contentHash: proof.contentHash,
    commandHash: proof.commandHash,
    levels: Object.freeze(proof.levels.map((l) => Object.freeze({ ...l }))),
    approvers: Object.freeze(approvers),
    decidedAtMs: Math.max(...proof.levels.map((l) => l.decidedAtMs)),
    expiresAtMs: proof.expiresAtMs,
    satisfiesApproval: true,
    isExecutionKey: false,
  });
}

/**
 * Runs shared `scroll-approval-proof/v1` vectors (the JSON file shipped in `vectors/`) against a
 * verifier. Any host in any language runs the same file and must get the same codes.
 */
export function runApprovalProofVectors(vectors, { verify = verifyApprovalProof, canonicalize = canonicalizeJcs, hash = null } = {}) {
  const results = [];
  const doc = isPlainObject(vectors) ? vectors : {};
  if (doc.schema !== `${APPROVAL_PROOF_SCHEMA}+vectors`) {
    return { ok: false, passed: 0, failed: 1, results: [{ name: 'schema', ok: false, detail: 'unexpected vectors schema' }] };
  }
  for (const c of Array.isArray(doc.jcs) ? doc.jcs : []) {
    let got = null;
    let gotHash = null;
    try {
      got = canonicalize(c.input);
      gotHash = hash ? hash(c.input) : null;
    } catch (err) {
      got = `THROW:${err.code || err.message}`;
    }
    const ok = got === c.canonical && (gotHash === null || gotHash === c.hash);
    results.push({ name: `jcs:${c.name}`, ok, expected: c.canonical, got });
  }
  const keysById = new Map((Array.isArray(doc.keys) ? doc.keys : []).map((k) => [k.name, k]));
  for (const c of Array.isArray(doc.cases) ? doc.cases : []) {
    const ctx = { ...doc.defaults, ...(c.context || {}) };
    const trustedKeys = (ctx.trustedKeys || []).map((tk) => ({
      kid: tk.kid,
      issuer: tk.issuer,
      publicKey: keysById.get(tk.key)?.publicKeyX,
      ...(tk.tenants ? { tenants: tk.tenants } : {}),
    }));
    const policy = { ...(doc.defaults?.policy || {}), ...(c.context?.policy || {}) };
    const expect = { ...(doc.defaults?.expect || {}), ...(c.context?.expect || {}) };
    const res = verify(c.proof, {
      trustedKeys,
      nowMs: ctx.nowMs,
      policy,
      expect,
      replay: { seenProofIds: ctx.seenProofIds || [] },
    });
    const ok = res.ok === c.expected.ok && res.code === c.expected.code;
    results.push({ name: c.name, ok, expected: c.expected.code, got: res.code });
  }
  const failed = results.filter((r) => !r.ok).length;
  return { ok: failed === 0 && results.length > 0, passed: results.length - failed, failed, results };
}
