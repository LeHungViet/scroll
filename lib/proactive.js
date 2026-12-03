// SCROLL 2.21 -- sec 70 Global Proactive Attention Engine (`scroll-signal/v2`, `scroll-outbox/v1`).
// Zero-dependency, domain-agnostic, pure ASCII OSS core (Node >= 20 built-ins only).
//
// Core architectural invariants (locked by Council MAX 3/3):
//   1. 100% Domain-Agnostic & Zero-Hardcode: no DB, no HTTP, no transport SDK, no vendor lists.
//   2. Hard Separation of Deduplication from Correlation:
//      - Deduplication uses versioned structured keys `(tenantId, agentId, audienceKey, subjectKey,
//        occurrenceKey, materialDeltaKey)` via atomic `claimOutboxSlot` (NEVER SimHash as hard gate).
//      - 4-axis Read-Time Correlation (`entities | timeSpan | focusContext | similarity`) groups
//        related signals side-by-side at delivery time and NEVER merges distinct `caseKey` lifecycles.
//   3. ACL-Before-Correlation (`AudienceLattice`): strict `(tenantId, agentId, audienceKey)` filter
//      at ingest and read; one-way `room_scoped -> owner_dm` only; cross-agent default DENY.
//   4. 2-Phase Real Receipts & Tool Side-Effect Fence: `accepted_by_provider` requires a real
//      `providerMessageId`; uncertain errors stay `unknown` (never blind-retried); cron `pool`/`anchor`
//      modes fence direct-send tools.
//   5. Full Backward Compatibility: preserves `sa:<caseId>:<verb>` callbacks and `deliveryMode='direct'`.
import crypto from 'node:crypto';
import { isWithinQuietHours, nextNotificationWindowMs } from './durable-jobs.js';

export const PROACTIVE_SIGNAL_SCHEMA = 'scroll-signal/v2';
export const PROACTIVE_OUTBOX_SCHEMA = 'scroll-outbox/v1';

export const SIGNAL_STATUSES = Object.freeze(['active', 'resolved', 'retracted']);
export const AUDIENCE_SCOPES = Object.freeze(['owner_dm', 'room_scoped']);
export const ENTITY_KINDS = Object.freeze([
  'org',
  'person',
  'project',
  'loc',
  'slot',
  'inv',
  'chat',
  'app',
  'asset',
  'topic',
  'ref',
]);
export const SEMANTIC_KINDS = Object.freeze([
  'event',
  'state',
  'delta',
  'alert',
  'digest_item',
  'idea',
]);
export const SIGNAL_PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3']);
export const DELIVERY_MODES = Object.freeze(['direct', 'pool', 'trigger', 'anchor', 'immediate']);
export const OUTBOX_STATUSES = Object.freeze(['claimed', 'accepted_by_provider', 'failed', 'unknown']);

export const DEFAULT_DIRECT_SEND_TOOLS = Object.freeze([
  'send_telegram_message',
  'send_chat_media',
  'send_telegram_file',
  'send_telegram_photo',
]);

export const DEFAULT_PERMALINK_ALLOWLIST = Object.freeze([
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'calendar.google.com',
]);

const SIGNAL_STATUS_SET = new Set(SIGNAL_STATUSES);
const AUDIENCE_SCOPE_SET = new Set(AUDIENCE_SCOPES);
const ENTITY_KIND_SET = new Set(ENTITY_KINDS);
const SEMANTIC_KIND_SET = new Set(SEMANTIC_KINDS);
const PRIORITY_SET = new Set(SIGNAL_PRIORITIES);
const DELIVERY_MODE_SET = new Set(DELIVERY_MODES);

const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });

const BIDI_AND_CTRL_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str ?? ''), 'utf8').digest('hex');
}

function canonicalSort(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v !== undefined) out[k] = canonicalSort(v);
    }
    return out;
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(canonicalSort(value));
}

function toEpochMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const num = Number(v);
  if (Number.isFinite(num) && String(v).trim() === String(num)) return Math.round(num);
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? parsed : null;
}

function foldDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0110/g, 'D')
    .replace(/\u0111/g, 'd');
}

function normalizeSlug(raw) {
  return foldDiacritics(raw)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizePhraseKey(raw) {
  return foldDiacritics(raw)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function buildNormalizedAliasLookup(aliasMap) {
  if (!aliasMap) return null;
  const entries = aliasMap instanceof Map
    ? [...aliasMap.entries()]
    : (typeof aliasMap === 'object' ? Object.entries(aliasMap) : []);
  if (!entries.length) return null;
  const lookup = new Map();
  for (const [k, v] of entries) {
    if (k == null || v == null) continue;
    const rawKey = String(k).trim();
    const rawVal = String(v).trim();
    if (!rawKey || !rawVal) continue;
    const colonIdx = rawKey.indexOf(':');
    if (colonIdx > 0 && ENTITY_KIND_SET.has(rawKey.slice(0, colonIdx).toLowerCase())) {
      const kKind = rawKey.slice(0, colonIdx).toLowerCase();
      const kRest = rawKey.slice(colonIdx + 1);
      lookup.set(`${kKind}:${normalizeSlug(kRest)}`, rawVal);
      lookup.set(`${kKind}:${normalizePhraseKey(kRest)}`, rawVal);
    }
    lookup.set(normalizePhraseKey(rawKey), rawVal);
    lookup.set(normalizeSlug(rawKey), rawVal);
  }
  return lookup;
}

// -- C1: Typed Entity Canonicalization ---------------------------------------

/**
 * Canonicalizes a typed entity reference `{ kind, id, label? }` (or `"kind:id"`).
 * - Validates `kind` against `ENTITY_KINDS`.
 * - Folds NFD diacritics, lowercases, trims, and slugifies `id`.
 * - Resolves optional `aliasMap` (supplied by Host/Pack config, never hardcoded).
 * - Rejects bare tokens shorter than 3 alphanumeric characters (e.g. `"An"`, `"Q1"`).
 */
export function canonicalizeEntityRef(ref, { aliasMap = null } = {}) {
  if (!ref) return null;
  let kind = '';
  let rawId = '';
  let label = null;

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const idx = trimmed.indexOf(':');
    if (idx <= 0) return null;
    kind = trimmed.slice(0, idx).trim().toLowerCase();
    rawId = trimmed.slice(idx + 1).trim();
  } else if (typeof ref === 'object') {
    kind = String(ref.kind || '').trim().toLowerCase();
    rawId = ref.id != null ? String(ref.id).trim() : '';
    if (ref.label != null && String(ref.label).trim()) {
      label = String(ref.label).replace(BIDI_AND_CTRL_RE, '').trim().slice(0, 120);
    }
  } else {
    return null;
  }

  if (!ENTITY_KIND_SET.has(kind)) return null;
  if (!rawId) return null;

  // Strip redundant `kind:` prefix if caller embedded it in `id`
  if (rawId.toLowerCase().startsWith(`${kind}:`)) {
    rawId = rawId.slice(kind.length + 1).trim();
  }

  let candidate = rawId;
  const aliasLookup = buildNormalizedAliasLookup(aliasMap);
  if (aliasLookup) {
    const slugKey = normalizeSlug(rawId);
    const phraseKey = normalizePhraseKey(rawId);
    const hit = aliasLookup.get(`${kind}:${slugKey}`)
      ?? aliasLookup.get(`${kind}:${phraseKey}`)
      ?? aliasLookup.get(phraseKey)
      ?? aliasLookup.get(slugKey)
      ?? null;
    if (hit) {
      let target = String(hit).trim();
      if (target.toLowerCase().startsWith(`${kind}:`)) {
        target = target.slice(kind.length + 1).trim();
      }
      candidate = target;
    }
  }

  const slug = normalizeSlug(candidate);
  const alnumCount = slug.replace(/_/g, '').length;
  // Reject bare short tokens (< 3 alphanumeric chars) to prevent false joins (e.g. "An", "Q1")
  if (alnumCount < 3) return null;

  const out = {
    kind,
    id: slug,
    key: `${kind}:${slug}`,
  };
  if (label) out.label = label;
  return out;
}

// -- C1: Structured Material Delta & Versioned Outbound Dedupe Keys ----------

export function computeMaterialDeltaKey({
  stage = null,
  deadlineAt = null,
  startAt = null,
  endAt = null,
  amount = null,
  severity = null,
  status = null,
  extra = null,
} = {}) {
  let normAmount = null;
  if (amount && typeof amount === 'object' && Number.isFinite(Number(amount.value))) {
    normAmount = {
      currency: String(amount.currency || 'USD').trim().toUpperCase(),
      value: Number(Number(amount.value).toFixed(4)),
    };
  } else if (typeof amount === 'number' && Number.isFinite(amount)) {
    normAmount = { currency: 'UNIT', value: Number(amount.toFixed(4)) };
  }

  const payload = {
    stage: stage != null ? String(stage).trim().toLowerCase() : null,
    deadlineAt: toEpochMs(deadlineAt),
    startAt: toEpochMs(startAt),
    endAt: toEpochMs(endAt),
    amount: normAmount,
    severity: severity != null ? String(severity).trim().toUpperCase() : null,
    status: status != null ? String(status).trim().toLowerCase() : null,
    extra: extra !== undefined && extra !== null ? canonicalSort(extra) : null,
  };
  return `mdk_${sha256Hex(stableJson(payload)).slice(0, 16)}`;
}

export function buildOutboundDedupeKey({
  subjectKey,
  occurrenceKey = 'default',
  materialDeltaKey = 'none',
  noticePurpose = 'notify',
} = {}) {
  const subj = String(subjectKey || '').trim();
  if (!subj) {
    const err = new Error('ERR_SUBJECT_KEY_REQUIRED');
    err.code = 'ERR_SUBJECT_KEY_REQUIRED';
    throw err;
  }
  const occ = String(occurrenceKey ?? 'default').trim() || 'default';
  const mdk = String(materialDeltaKey ?? 'none').trim() || 'none';
  const purpose = String(noticePurpose ?? 'notify').trim().toLowerCase() || 'notify';
  const digest = sha256Hex(stableJson({
    v: 1,
    subjectKey: subj,
    occurrenceKey: occ,
    materialDeltaKey: mdk,
    noticePurpose: purpose,
  })).slice(0, 32);
  return `dk:v1:${digest}`;
}

// -- C1: Sensitive Payload Redaction & Structured Fact Extraction ------------

export function redactSensitivePayload(text, { maxChars = 240 } = {}) {
  let s = String(text ?? '').replace(BIDI_AND_CTRL_RE, ' ');

  // 1. Authorization headers, Bearer/Basic tokens, JWTs
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/=]{6,}/gi, '$1 [REDACTED_TOKEN]');
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_TOKEN]');

  // 2. Well-known API key prefixes and key=value secrets
  s = s.replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|glpat|xox[bpas])[_-][A-Za-z0-9_-]{10,}\b/g, '[REDACTED_TOKEN]');
  s = s.replace(
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|pwd|token)\s*[:=]\s*["']?([^\s"',;]{6,})["']?/gi,
    '$1=[REDACTED_TOKEN]',
  );

  // 3. Payment card numbers (13-19 digits, grouped or contiguous)
  s = s.replace(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g, (match) => {
    const digits = match.replace(/\D/g, '');
    return digits.length >= 13 && digits.length <= 19 ? '[REDACTED_CARD]' : match;
  });

  // 4. Labeled OTP / verification codes (4-8 digits) and standalone 6-digit OTP codes
  s = s.replace(
    /\b(otp|passcode|pin|verification\s*code|auth\s*code|2fa|mfa|code)\s*(?:is|:|=|#|-)?\s*\d{4,8}\b/gi,
    '$1 [REDACTED_OTP]',
  );
  s = s.replace(/(?<![\d-])\b\d{6}\b(?![\d-])/g, '[REDACTED_OTP]');

  s = s.replace(/\s+/g, ' ').trim();
  const cap = Math.max(16, Number(maxChars || 240));
  if (s.length > cap) {
    s = `${s.slice(0, Math.max(1, cap - 3)).trimEnd()}...`;
  }
  return s;
}

export function extractStructuredFactKeys(text) {
  const s = String(text || '');
  const slots = new Set();
  const refs = new Set();
  const urls = new Set();

  // Time ranges (11:15-13:15, 11:15 - 13:15, 09:00..10:30) and clock times (14:30)
  let m;
  const rangeRe = /\b(\d{1,2}:\d{2})\s*(?:-|to|\.\.)\s*(\d{1,2}:\d{2})\b/gi;
  while ((m = rangeRe.exec(s)) !== null) {
    const a = m[1].padStart(5, '0');
    const b = m[2].padStart(5, '0');
    slots.add(`${a}-${b}`);
  }
  const timeRe = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
  while ((m = timeRe.exec(s)) !== null) {
    slots.add(`${m[1].padStart(2, '0')}:${m[2]}`);
  }
  const isoDateRe = /\b(20\d{2}-\d{2}-\d{2})\b/g;
  while ((m = isoDateRe.exec(s)) !== null) {
    slots.add(m[1]);
  }
  const slashDateRe = /\b(\d{1,2}\/\d{1,2}(?:\/20\d{2})?)\b/g;
  while ((m = slashDateRe.exec(s)) !== null) {
    slots.add(m[1]);
  }

  // Structured reference IDs (INV-1001, PR#42, TK-8841, ORD_991, CASE-12)
  const refRe = /\b([A-Z]{2,8}[-_#][A-Z0-9_-]{2,24})\b/gi;
  while ((m = refRe.exec(s)) !== null) {
    const val = m[1].toUpperCase();
    if (/\d/.test(val)) refs.add(val);
  }
  const hashNumRe = /(?:^|[\s(])#(\d{2,10})\b/g;
  while ((m = hashNumRe.exec(s)) !== null) {
    refs.add(`#${m[1]}`);
  }

  // URLs
  const urlRe = /\bhttps?:\/\/[^\s<>()]+/gi;
  while ((m = urlRe.exec(s)) !== null) {
    const cleaned = m[0].replace(/[.,;:!?)\]]+$/, '');
    if (cleaned) urls.add(cleaned);
  }

  return {
    slots: [...slots].sort().slice(0, 24),
    refs: [...refs].sort().slice(0, 24),
    urls: [...urls].sort().slice(0, 16),
  };
}

// -- C1: Numeric-Separated Bigram SimHash (Similarity Context Only) ----------

/**
 * Computes a 64-bit SimHash over word bigrams with numbers stripped out,
 * plus an independent `numericSignature` over extracted numeric tokens.
 * Used strictly for Read-Time contextual grouping (Axis 4) -- NEVER as a hard dedup gate.
 */
export function numericSeparatedBigramSimhash(text) {
  const folded = foldDiacritics(String(text || ''))
    .toLowerCase()
    .replace(/https?:\/\/\S+/gi, ' ');

  const numericTokens = [];
  const numRe = /\d+(?:[:./,-]\d+)*/g;
  let nm;
  while ((nm = numRe.exec(folded)) !== null) {
    numericTokens.push(nm[0]);
  }
  const numericSignature = numericTokens.length > 0
    ? `num_${sha256Hex(numericTokens.slice().sort().join('|')).slice(0, 16)}`
    : 'num_none';

  // Strip numeric tokens so dates/amounts/times never pollute text similarity
  const words = folded
    .replace(/\d+(?:[:./,-]\d+)*/g, ' ')
    .replace(/[^a-z\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (words.length === 0) {
    return { textSimhash64: '0000000000000000', numericSignature };
  }

  const features = [];
  if (words.length === 1) {
    features.push(words[0]);
  } else {
    for (let i = 0; i < words.length - 1; i++) {
      features.push(`${words[i]}_${words[i + 1]}`);
    }
    for (const w of words) features.push(w);
  }

  const uniqueFeatures = [...new Set(features)];
  const weights = new Int32Array(64);
  for (const feat of uniqueFeatures) {
    const digest = crypto.createHash('sha256').update(feat, 'utf8').digest();
    const hi = digest.readUInt32BE(0);
    const lo = digest.readUInt32BE(4);
    for (let i = 0; i < 32; i++) {
      weights[i] += ((hi >>> (31 - i)) & 1) ? 1 : -1;
      weights[32 + i] += ((lo >>> (31 - i)) & 1) ? 1 : -1;
    }
  }

  let hiOut = 0n;
  let loOut = 0n;
  for (let i = 0; i < 32; i++) {
    if (weights[i] >= 0) hiOut |= 1n << BigInt(31 - i);
    if (weights[32 + i] >= 0) loOut |= 1n << BigInt(31 - i);
  }
  const textSimhash64 = ((hiOut << 32n) | loOut).toString(16).padStart(16, '0');
  return { textSimhash64, numericSignature };
}

export function hammingDistance64(hexA, hexB) {
  if (!hexA || !hexB) return 64;
  if (!/^[0-9a-f]{16}$/i.test(String(hexA)) || !/^[0-9a-f]{16}$/i.test(String(hexB))) return 64;
  let x = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  while (x > 0n) {
    x &= x - 1n;
    dist += 1;
  }
  return dist;
}

// -- C1: Permalink Allowlist & Envelope Validation / Normalization -----------

function sanitizePermalink(rawUrl, allowlist = DEFAULT_PERMALINK_ALLOWLIST) {
  if (!rawUrl) return null;
  try {
    const u = new URL(String(rawUrl).trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    const allowed = Array.isArray(allowlist) ? allowlist : DEFAULT_PERMALINK_ALLOWLIST;
    const ok = allowed.some((d) => {
      const clean = String(d || '').trim().toLowerCase();
      return clean && (host === clean || host.endsWith(`.${clean}`));
    });
    return ok ? u.toString() : null;
  } catch {
    return null;
  }
}

export function makeAudienceKey({ audienceScope = 'owner_dm', roomId = null } = {}) {
  const scope = String(audienceScope || '').trim().toLowerCase();
  if (scope === 'owner_dm') return 'owner_dm';
  if (scope === 'room_scoped') {
    const r = roomId != null ? String(roomId).trim() : '';
    if (!r) {
      const err = new Error('ERR_ROOM_ID_REQUIRED_FOR_ROOM_SCOPED');
      err.code = 'ERR_ROOM_ID_REQUIRED_FOR_ROOM_SCOPED';
      throw err;
    }
    return `room:${r}`;
  }
  const err = new Error(`ERR_INVALID_AUDIENCE_SCOPE:${scope}`);
  err.code = 'ERR_INVALID_AUDIENCE_SCOPE';
  throw err;
}

export function parseAudienceKey(audienceKey) {
  const raw = String(audienceKey || '').trim();
  if (raw === 'owner_dm') return { audienceScope: 'owner_dm', roomId: null };
  if (raw.startsWith('room:') && raw.length > 5) {
    return { audienceScope: 'room_scoped', roomId: raw.slice(5) };
  }
  return null;
}

export function validateSignalEnvelope(raw, { nowMs = Date.now() } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['envelope must be a non-null plain object'] };
  }
  if (raw.schema !== undefined && raw.schema !== PROACTIVE_SIGNAL_SCHEMA) {
    errors.push(`schema must be ${PROACTIVE_SIGNAL_SCHEMA}`);
  }
  if (!raw.producerId || typeof raw.producerId !== 'string' || !raw.producerId.trim()) {
    errors.push('producerId is required');
  }
  if (!raw.sourceEventId || typeof raw.sourceEventId !== 'string' || !raw.sourceEventId.trim()) {
    errors.push('sourceEventId is required');
  }
  if (!raw.subjectKey || typeof raw.subjectKey !== 'string' || !raw.subjectKey.trim()) {
    errors.push('subjectKey is required');
  }

  const obsMs = raw.observedAt !== undefined ? toEpochMs(raw.observedAt) : nowMs;
  if (obsMs === null) {
    errors.push('observedAt must be a valid timestamp');
  }
  const expMs = toEpochMs(raw.expiresAt);
  if (expMs === null) {
    errors.push('expiresAt is required and must be a valid timestamp');
  } else if (obsMs !== null && expMs <= obsMs) {
    errors.push('expiresAt must be greater than observedAt');
  }

  if (raw.status !== undefined && !SIGNAL_STATUS_SET.has(String(raw.status))) {
    errors.push(`status must be one of: ${SIGNAL_STATUSES.join(', ')}`);
  }
  if (raw.priority !== undefined && !PRIORITY_SET.has(String(raw.priority).toUpperCase())) {
    errors.push(`priority must be one of: ${SIGNAL_PRIORITIES.join(', ')}`);
  }
  if (raw.audienceScope !== undefined) {
    const scope = String(raw.audienceScope);
    if (!AUDIENCE_SCOPE_SET.has(scope)) {
      errors.push(`audienceScope must be one of: ${AUDIENCE_SCOPES.join(', ')}`);
    } else if (scope === 'room_scoped' && (!raw.roomId || !String(raw.roomId).trim())) {
      errors.push('roomId is required when audienceScope is room_scoped');
    }
  }
  if (raw.semantics && typeof raw.semantics === 'object' && raw.semantics.kind !== undefined) {
    if (!SEMANTIC_KIND_SET.has(String(raw.semantics.kind))) {
      errors.push(`semantics.kind must be one of: ${SEMANTIC_KINDS.join(', ')}`);
    }
  }
  if (raw.rawBody !== undefined || raw.emailBody !== undefined || raw.htmlBody !== undefined) {
    errors.push('raw email/message bodies are forbidden in SignalEnvelope; provide a redacted summary <= 240 chars');
  }
  const status = raw.status ? String(raw.status) : 'active';
  if (status === 'active' && (typeof raw.summary !== 'string' || !raw.summary.trim())) {
    errors.push('summary is required for active signals');
  }

  return { ok: errors.length === 0, errors };
}

export function normalizeSignalEnvelope(raw, {
  nowMs = Date.now(),
  hostStamp = null,
  aliasMap = null,
  permalinkAllowlist = DEFAULT_PERMALINK_ALLOWLIST,
  maxSummaryChars = 240,
} = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const err = new Error('ERR_INVALID_SIGNAL_ENVELOPE: envelope must be an object');
    err.code = 'ERR_INVALID_SIGNAL_ENVELOPE';
    err.errors = ['envelope must be an object'];
    throw err;
  }

  // Host stamping ALWAYS overrides producer-supplied ACL partition fields!
  const stampedTenantId = hostStamp?.tenantId != null
    ? String(hostStamp.tenantId).trim()
    : String(raw.tenantId || 'default').trim();
  const stampedAgentId = hostStamp?.agentId != null
    ? String(hostStamp.agentId).trim()
    : String(raw.agentId || 'default').trim();
  const stampedScope = hostStamp?.audienceScope != null
    ? String(hostStamp.audienceScope).trim().toLowerCase()
    : String(raw.audienceScope || 'owner_dm').trim().toLowerCase();
  const stampedRoomId = stampedScope === 'room_scoped'
    ? (hostStamp && 'roomId' in hostStamp
        ? (hostStamp.roomId != null ? String(hostStamp.roomId).trim() : null)
        : (raw.roomId != null ? String(raw.roomId).trim() : null))
    : null;

  const candidate = {
    ...raw,
    tenantId: stampedTenantId,
    agentId: stampedAgentId,
    audienceScope: stampedScope,
    roomId: stampedRoomId,
  };

  const validation = validateSignalEnvelope(candidate, { nowMs });
  if (!validation.ok) {
    const err = new Error(`ERR_INVALID_SIGNAL_ENVELOPE: ${validation.errors.join('; ')}`);
    err.code = 'ERR_INVALID_SIGNAL_ENVELOPE';
    err.errors = validation.errors;
    throw err;
  }

  const observedAt = raw.observedAt !== undefined ? toEpochMs(raw.observedAt) : Math.round(nowMs);
  const expiresAt = toEpochMs(raw.expiresAt);
  const producerId = String(raw.producerId).trim();
  const sourceEventId = String(raw.sourceEventId).trim();
  const subjectKey = String(raw.subjectKey).trim();
  const occurrenceKey = raw.occurrenceKey != null && String(raw.occurrenceKey).trim()
    ? String(raw.occurrenceKey).trim()
    : 'default';
  const revision = raw.revision !== undefined && raw.revision !== null ? raw.revision : 1;
  const status = raw.status ? String(raw.status) : 'active';
  const priority = raw.priority ? String(raw.priority).toUpperCase() : 'P2';
  const audienceKey = makeAudienceKey({ audienceScope: stampedScope, roomId: stampedRoomId });

  const tsRaw = raw.timeSpan && typeof raw.timeSpan === 'object' ? raw.timeSpan : {};
  const timeSpan = {
    startAt: toEpochMs(tsRaw.startAt),
    endAt: toEpochMs(tsRaw.endAt),
    deadlineAt: toEpochMs(tsRaw.deadlineAt),
  };

  const fcRaw = raw.focusContext && typeof raw.focusContext === 'object' ? raw.focusContext : {};
  const focusContext = {
    blocksFocus: Boolean(fcRaw.blocksFocus),
    deferOnFocus: Boolean(fcRaw.deferOnFocus),
    location: fcRaw.location ? String(fcRaw.location).replace(BIDI_AND_CTRL_RE, '').trim().slice(0, 120) : null,
  };

  const entities = [];
  const seenEnt = new Set();
  for (const e of Array.isArray(raw.entities) ? raw.entities : []) {
    const canon = canonicalizeEntityRef(e, { aliasMap });
    if (canon && !seenEnt.has(canon.key)) {
      seenEnt.add(canon.key);
      entities.push(canon);
    }
  }

  const summary = redactSensitivePayload(raw.summary || '', { maxChars: maxSummaryChars });
  const sim = numericSeparatedBigramSimhash(summary);
  const semRaw = raw.semantics && typeof raw.semantics === 'object' ? raw.semantics : {};
  const semantics = {
    kind: semRaw.kind ? String(semRaw.kind) : 'event',
    salience: Number.isFinite(Number(semRaw.salience))
      ? Math.max(0, Math.min(1, Number(semRaw.salience)))
      : (priority === 'P0' ? 1 : priority === 'P1' ? 0.8 : priority === 'P2' ? 0.5 : 0.2),
    textSimhash64: (typeof semRaw.textSimhash64 === 'string' && /^[0-9a-f]{16}$/i.test(semRaw.textSimhash64))
      ? semRaw.textSimhash64.toLowerCase()
      : sim.textSimhash64,
    numericSignature: typeof semRaw.numericSignature === 'string' && semRaw.numericSignature.trim()
      ? semRaw.numericSignature.trim()
      : sim.numericSignature,
  };

  const materialDeltaKey = raw.materialDeltaKey && String(raw.materialDeltaKey).trim()
    ? String(raw.materialDeltaKey).trim()
    : computeMaterialDeltaKey({
        stage: raw.stage ?? semRaw.stage ?? null,
        deadlineAt: timeSpan.deadlineAt,
        startAt: timeSpan.startAt,
        endAt: timeSpan.endAt,
        amount: raw.amount ?? null,
        severity: priority,
        status,
        extra: raw.deltaExtra ?? null,
      });

  const factId = raw.factId && String(raw.factId).trim()
    ? String(raw.factId).trim()
    : `fact_${sha256Hex(`${stampedTenantId}|${stampedAgentId}|${subjectKey}|${occurrenceKey}`).slice(0, 16)}`;
  const signalId = raw.signalId && String(raw.signalId).trim()
    ? String(raw.signalId).trim()
    : `sig_${sha256Hex(`${stampedTenantId}|${stampedAgentId}|${producerId}|${sourceEventId}|${revision}`).slice(0, 16)}`;

  const provRaw = raw.provenance && typeof raw.provenance === 'object' ? raw.provenance : {};
  const provenance = {
    authGrade: String(provRaw.authGrade || 'UNVERIFIED').trim().toUpperCase(),
    trustedSource: Boolean(provRaw.trustedSource),
  };

  const noticePurpose = raw.noticePurpose ? String(raw.noticePurpose).trim().toLowerCase() : 'notify';
  const dedupeKey = buildOutboundDedupeKey({
    subjectKey,
    occurrenceKey,
    materialDeltaKey,
    noticePurpose,
  });

  const normalized = {
    schema: PROACTIVE_SIGNAL_SCHEMA,
    signalId,
    producerId,
    sourceEventId,
    factId,
    revision,
    status,
    observedAt,
    expiresAt,
    tenantId: stampedTenantId,
    agentId: stampedAgentId,
    audienceScope: stampedScope,
    roomId: stampedRoomId,
    audienceKey,
    subjectKey,
    occurrenceKey,
    materialDeltaKey,
    noticePurpose,
    dedupeKey,
    entities,
    timeSpan,
    focusContext,
    semantics,
    priority,
    summary,
    permalink: sanitizePermalink(raw.permalink, permalinkAllowlist),
    provenance,
  };

  if (raw.caseKey != null && String(raw.caseKey).trim()) {
    normalized.caseKey = String(raw.caseKey).trim();
  }
  if (raw.frozenAction && typeof raw.frozenAction === 'object' && !Array.isArray(raw.frozenAction)) {
    normalized.frozenAction = structuredClone(raw.frozenAction);
  }
  return normalized;
}

// -- C2: AudienceLattice (One-Way ACL Before Correlation) --------------------

/**
 * Strict one-way ACL lattice evaluated BEFORE any correlation, synthesis, or log export:
 *   1. Tenant isolation: `targetScope.tenantId === signal.tenantId` (non-empty).
 *   2. Agent isolation: `targetScope.agentId === signal.agentId`, unless `targetScope.crossAgentGrants`
 *      explicitly permits `(fromAgentId, toAgentId, audienceScope[, roomId])`.
 *   3. One-way Audience Lattice:
 *      - `room_scoped(X)` may ONLY read `room_scoped(X)` (NEVER `owner_dm`, NEVER `room_scoped(Y)`).
 *      - `owner_dm` may read `owner_dm` AND `room_scoped(*)` within permitted agent scope.
 */
export function canAudienceReadSignal(targetScope, signal) {
  if (!targetScope || typeof targetScope !== 'object' || !signal || typeof signal !== 'object') {
    return false;
  }
  const tTenant = String(targetScope.tenantId || '').trim();
  const sTenant = String(signal.tenantId || '').trim();
  if (!tTenant || !sTenant || tTenant !== sTenant) return false;

  const tAgent = String(targetScope.agentId || '').trim();
  const sAgent = String(signal.agentId || '').trim();
  if (!tAgent || !sAgent) return false;

  const tScope = String(targetScope.audienceScope || '').trim().toLowerCase();
  if (!AUDIENCE_SCOPE_SET.has(tScope)) return false;

  let sScope = String(signal.audienceScope || '').trim().toLowerCase();
  let sRoom = signal.roomId != null ? String(signal.roomId).trim() : null;
  if (!AUDIENCE_SCOPE_SET.has(sScope) && signal.audienceKey) {
    const parsed = parseAudienceKey(signal.audienceKey);
    if (!parsed) return false;
    sScope = parsed.audienceScope;
    sRoom = parsed.roomId;
  }
  if (!AUDIENCE_SCOPE_SET.has(sScope)) return false;

  const tRoom = targetScope.roomId != null ? String(targetScope.roomId).trim() : null;

  // Cross-agent check (default DENY unless explicit matching grant exists)
  if (tAgent !== sAgent) {
    const grants = Array.isArray(targetScope.crossAgentGrants) ? targetScope.crossAgentGrants : [];
    const nowMs = targetScope.nowMs != null ? Number(targetScope.nowMs) : null;
    const hasGrant = grants.some((g) => {
      if (!g || typeof g !== 'object') return false;
      if (String(g.fromAgentId || '').trim() !== sAgent) return false;
      if (String(g.toAgentId || '').trim() !== tAgent) return false;
      if (g.tenantId != null && String(g.tenantId).trim() !== tTenant) return false;
      if (String(g.audienceScope || '').trim().toLowerCase() !== tScope) return false;
      if (tScope === 'room_scoped' && g.roomId != null && String(g.roomId).trim() !== String(tRoom || '')) {
        return false;
      }
      if (g.expiresAt != null && nowMs !== null && Number(g.expiresAt) <= nowMs) {
        return false;
      }
      return true;
    });
    if (!hasGrant) return false;
  }

  // One-way lattice: room_scoped -> owner_dm allowed; owner_dm -> room_scoped FORBIDDEN!
  if (tScope === 'room_scoped') {
    if (!tRoom) return false;
    return sScope === 'room_scoped' && sRoom === tRoom;
  }
  if (tScope === 'owner_dm') {
    return sScope === 'owner_dm' || sScope === 'room_scoped';
  }
  return false;
}

export function filterSignalsByAudience(targetScope, signals) {
  if (!Array.isArray(signals)) return [];
  return signals.filter((sig) => canAudienceReadSignal(targetScope, sig));
}

// -- C3: Read-Time 4-Axis Correlator (NEVER Merges Distinct Case Lifecycles) -

function getSignalTimeInterval(sig) {
  const ts = sig?.timeSpan;
  if (!ts || typeof ts !== 'object') return null;
  const start = toEpochMs(ts.startAt);
  const end = toEpochMs(ts.endAt);
  const deadline = toEpochMs(ts.deadlineAt);
  if (start !== null && end !== null) return { start: Math.min(start, end), end: Math.max(start, end) };
  if (start !== null) return { start, end: start };
  if (deadline !== null) return { start: deadline, end: deadline };
  if (end !== null) return { start: end, end };
  return null;
}

function intervalsOverlap(a, b, bufferMs = 0) {
  if (!a || !b) return false;
  return (a.start - bufferMs) <= b.end && (b.start - bufferMs) <= a.end;
}

function entityKeysForSignal(sig, aliasMap) {
  const keys = new Set();
  for (const e of Array.isArray(sig?.entities) ? sig.entities : []) {
    const canon = canonicalizeEntityRef(e, { aliasMap });
    if (canon) keys.add(canon.key);
    else if (e && typeof e === 'object' && e.key) keys.add(String(e.key));
  }
  return keys;
}

/**
 * Read-Time 4-axis correlator: groups related active, ACL-permitted signals side-by-side
 * for synthesis WITHOUT merging or mutating independent `caseKey` or `frozenAction` fields.
 */
export function correlateSignalsForDelivery({
  anchorSignal,
  poolSignals = [],
  audience,
  nowMs = Date.now(),
  aliasMap = null,
  timeBufferMs = 90 * 60_000,
  maxSimhashDistance = 6,
} = {}) {
  const scopeWithNow = audience && typeof audience === 'object' ? { ...audience, nowMs } : null;
  const isLive = (s) => Boolean(s && s.status === 'active' && Number(s.expiresAt) > nowMs);

  if (!anchorSignal || !isLive(anchorSignal) || !canAudienceReadSignal(scopeWithNow, anchorSignal)) {
    return {
      primarySignals: [],
      contextSignals: [],
      joinReasons: [],
      clusterKey: null,
    };
  }

  // Step 1: ACL-before-correlation + strict active/unexpired filtering
  const permittedPool = filterSignalsByAudience(scopeWithNow, poolSignals).filter(
    (s) => isLive(s) && s.signalId !== anchorSignal.signalId,
  );

  const anchorEnts = entityKeysForSignal(anchorSignal, aliasMap);
  const anchorInt = getSignalTimeInterval(anchorSignal);
  const anchorHash = anchorSignal.semantics?.textSimhash64 || null;
  const anchorHasNonZeroHash = Boolean(anchorHash && anchorHash !== '0000000000000000');

  const contextSignals = [];
  const joinReasons = [];

  for (const cand of permittedPool) {
    const axes = [];
    const matchedEntities = [];

    // Axis 1: Typed Entity Overlap (with optional Host/Pack aliasMap)
    if (anchorEnts.size > 0) {
      const candEnts = entityKeysForSignal(cand, aliasMap);
      for (const k of candEnts) {
        if (anchorEnts.has(k)) matchedEntities.push(k);
      }
      if (matchedEntities.length > 0) axes.push('entity_overlap');
    }

    // Axis 2: TimeSpan Overlap (with configurable +/- 90m buffer for state/environment context)
    const candInt = getSignalTimeInterval(cand);
    const isStateContext = cand.semantics?.kind === 'state' || anchorSignal.semantics?.kind === 'state';
    const effBuffer = isStateContext ? timeBufferMs : 0;
    if (anchorInt && candInt && intervalsOverlap(anchorInt, candInt, effBuffer)) {
      axes.push('time_overlap');
    }

    // Axis 3: Focus Block Overlap
    const eitherBlocksFocus = Boolean(anchorSignal.focusContext?.blocksFocus || cand.focusContext?.blocksFocus);
    if (eitherBlocksFocus && anchorInt && candInt && intervalsOverlap(anchorInt, candInt, 0)) {
      axes.push('focus_overlap');
    }

    // Axis 4: Semantic Nearness (context grouping ONLY -- never blocks or merges lifecycles)
    const candHash = cand.semantics?.textSimhash64 || null;
    if (anchorHasNonZeroHash && candHash && candHash !== '0000000000000000') {
      const dist = hammingDistance64(anchorHash, candHash);
      if (dist <= maxSimhashDistance) {
        axes.push('semantic_near');
      }
    }

    if (axes.length > 0) {
      // Clone independently -- NEVER merge or overwrite `caseKey` or `frozenAction`!
      contextSignals.push(structuredClone(cand));
      joinReasons.push({
        signalId: cand.signalId,
        axes,
        ...(matchedEntities.length > 0 ? { matchedEntities: matchedEntities.sort() } : {}),
      });
    }
  }

  contextSignals.sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 3;
    const pb = PRIORITY_RANK[b.priority] ?? 3;
    if (pa !== pb) return pa - pb;
    return Number(b.observedAt || 0) - Number(a.observedAt || 0);
  });

  const primarySignals = [structuredClone(anchorSignal)];
  const allIds = [anchorSignal.signalId, ...contextSignals.map((s) => s.signalId)].sort();
  const clusterKey = `cl_${sha256Hex(allIds.join('|')).slice(0, 12)}`;

  return {
    primarySignals,
    contextSignals,
    joinReasons,
    clusterKey,
  };
}

// -- C3: FocusGuard & AttentionPolicy ----------------------------------------

/**
 * Evaluates FocusGuard + QuietHours + P0 Escalation Override:
 *   - Expired signal -> `drop`.
 *   - `P0` + `CRYPTO_VERIFIED` -> always `deliver` (unless owner disabled night P0 during quietHours).
 *   - Imminent event starting within `imminentWindowMs` (default 30m) or matching active focus block -> `deliver`.
 *   - During `activeFocusBlocks`, signals with `deferOnFocus === true` or `P2`/`P3` -> `hold` until
 *     `Math.min(focusEnd + postFocusBufferMs, expiresAt - leadMs)` (or `drop` if past expiry).
 */
export function evaluateFocusGuard({
  nowMs = Date.now(),
  activeFocusBlocks = [],
  signal,
  deliveryMode = 'direct',
  quietHours = null,
  tz = 'UTC',
  leadMs = 5 * 60_000,
  imminentWindowMs = 30 * 60_000,
  postFocusBufferMs = 120_000,
} = {}) {
  if (!signal || typeof signal !== 'object') {
    return { action: 'drop', reason: 'missing_signal', holdUntilMs: null };
  }
  const expMs = toEpochMs(signal.expiresAt);
  if (expMs !== null && nowMs >= expMs) {
    return { action: 'drop', reason: 'signal_expired', holdUntilMs: null };
  }

  const priority = String(signal.priority || 'P2').toUpperCase();
  const authGrade = String(signal.provenance?.authGrade || 'UNVERIFIED').toUpperCase();
  const effectiveQh = quietHours && typeof quietHours === 'object'
    ? { tz, ...quietHours }
    : null;
  const inQuiet = Boolean(effectiveQh && isWithinQuietHours(nowMs, effectiveQh));

  // 1. P0 CRYPTO_VERIFIED break-glass override
  if (priority === 'P0' && authGrade === 'CRYPTO_VERIFIED') {
    if (inQuiet && effectiveQh?.allowNightP0 === false) {
      const nextWin = nextNotificationWindowMs(nowMs, effectiveQh, { urgent: false });
      if (expMs !== null && nextWin >= expMs) {
        return { action: 'drop', reason: 'expired_during_night_p0_mute', holdUntilMs: null };
      }
      return { action: 'hold', reason: 'night_p0_disabled', holdUntilMs: nextWin };
    }
    return { action: 'deliver', reason: 'p0_crypto_verified_override', holdUntilMs: null };
  }

  // 2. Event starting within 30m (or matching the active focus window) passes through immediately
  const sigStart = toEpochMs(signal.timeSpan?.startAt);
  const sigDeadline = toEpochMs(signal.timeSpan?.deadlineAt);
  const targetEventMs = sigStart ?? sigDeadline;
  if (
    targetEventMs !== null
    && targetEventMs >= (nowMs - 5 * 60_000)
    && targetEventMs <= (nowMs + imminentWindowMs)
  ) {
    return { action: 'deliver', reason: 'imminent_event_within_window', holdUntilMs: null };
  }

  // 3. Active focus block check
  const activeBlocks = (Array.isArray(activeFocusBlocks) ? activeFocusBlocks : []).filter((b) => {
    if (!b || typeof b !== 'object' || b.blocksFocus === false) return false;
    const bs = toEpochMs(b.startAt);
    const be = toEpochMs(b.endAt);
    return bs !== null && be !== null && nowMs >= bs && nowMs < be;
  });

  if (activeBlocks.length > 0) {
    const matchesCurrentFocus = activeBlocks.some(
      (b) => (b.subjectKey && signal.subjectKey && String(b.subjectKey) === String(signal.subjectKey))
        || (b.eventId && signal.subjectKey && String(signal.subjectKey) === `cal:${b.eventId}`),
    );
    if (matchesCurrentFocus) {
      return { action: 'deliver', reason: 'matches_active_focus_block', holdUntilMs: null };
    }

    const shouldDefer = Boolean(
      signal.focusContext?.deferOnFocus === true
      || priority === 'P2'
      || priority === 'P3',
    );
    if (shouldDefer) {
      const focusEnd = Math.max(...activeBlocks.map((b) => toEpochMs(b.endAt)));
      const bufferMs = Math.max(0, Number(postFocusBufferMs || 120_000));
      if (expMs !== null && expMs <= focusEnd) {
        return { action: 'drop', reason: 'focus_defer_past_expiry', holdUntilMs: null };
      }
      let holdUntilMs = focusEnd + bufferMs;
      if (expMs !== null) {
        const capMs = Math.max(focusEnd, expMs - Math.max(0, Number(leadMs || 0)));
        holdUntilMs = Math.min(holdUntilMs, capMs);
      }
      if (holdUntilMs <= nowMs || (expMs !== null && holdUntilMs >= expMs)) {
        return { action: 'drop', reason: 'focus_defer_past_expiry', holdUntilMs: null };
      }
      return { action: 'hold', reason: 'deferred_during_focus_block', holdUntilMs };
    }
  }

  // 4. Quiet hours check for non-P0 notifications (unless immediate override)
  if (inQuiet && priority !== 'P0' && deliveryMode !== 'immediate') {
    const nextWin = nextNotificationWindowMs(nowMs, effectiveQh, { urgent: false });
    if (expMs !== null && nextWin >= expMs) {
      return { action: 'drop', reason: 'expired_during_quiet_hours', holdUntilMs: null };
    }
    return { action: 'hold', reason: 'quiet_hours', holdUntilMs: nextWin };
  }

  return { action: 'deliver', reason: 'eligible', holdUntilMs: null };
}

/**
 * Unified AttentionPolicy evaluator combining ACL (`AudienceLattice`), liveness (`status`/`expiresAt`),
 * outbox dedup check (`recentOutbound`), and `FocusGuard` into a single deterministic decision.
 */
export function evaluateAttentionPolicy({
  signal,
  audience,
  recentOutbound = [],
  activeFocusBlocks = [],
  deliveryMode = 'direct',
  quietHours = null,
  tz = 'UTC',
  nowMs = Date.now(),
} = {}) {
  if (!signal || typeof signal !== 'object') {
    return { action: 'drop', reason: 'missing_signal', holdUntilMs: null };
  }
  const scopeWithNow = audience && typeof audience === 'object' ? { ...audience, nowMs } : null;
  if (scopeWithNow && !canAudienceReadSignal(scopeWithNow, signal)) {
    return { action: 'drop', reason: 'audience_acl_denied', holdUntilMs: null };
  }
  if (signal.status !== 'active') {
    return { action: 'drop', reason: `signal_${signal.status}`, holdUntilMs: null };
  }
  const dedupeKey = signal.dedupeKey || buildOutboundDedupeKey({
    subjectKey: signal.subjectKey,
    occurrenceKey: signal.occurrenceKey,
    materialDeltaKey: signal.materialDeltaKey,
    noticePurpose: signal.noticePurpose || 'notify',
  });
  const blockingOutbound = (Array.isArray(recentOutbound) ? recentOutbound : []).find((rec) => {
    if (!rec || rec.dedupeKey !== dedupeKey) return false;
    if (scopeWithNow && !canAudienceReadSignal(scopeWithNow, rec)) return false;
    return rec.status === 'accepted_by_provider' || rec.status === 'unknown' || rec.status === 'claimed';
  });
  if (blockingOutbound) {
    return {
      action: 'suppress',
      reason: `outbound_already_${blockingOutbound.status}`,
      dedupeKey,
      existingOutboxId: blockingOutbound.outboxId || null,
      holdUntilMs: null,
    };
  }
  const fg = evaluateFocusGuard({
    nowMs,
    activeFocusBlocks,
    signal,
    deliveryMode,
    quietHours,
    tz,
  });
  return { ...fg, dedupeKey };
}

// -- C3: Anchor Delta Bundle (Deterministic Pre-LLM Filter) ------------------

export function buildAnchorDeltaBundle({
  poolSignals = [],
  recentOutbound = [],
  audience,
  nowMs = Date.now(),
  aliasMap = null,
} = {}) {
  const scopeWithNow = audience && typeof audience === 'object' ? { ...audience, nowMs } : null;
  const activeSignals = filterSignalsByAudience(scopeWithNow, poolSignals).filter(
    (s) => s && s.status === 'active' && Number(s.expiresAt) > nowMs,
  );

  const permittedOutbound = (Array.isArray(recentOutbound) ? recentOutbound : []).filter(
    (rec) => rec && (!scopeWithNow || canAudienceReadSignal(scopeWithNow, rec)),
  );

  const sentDedupeKeys = new Set();
  const sentFactRefs = new Set();
  const sentFactUrls = new Set();
  const sentFactSlots = new Set();

  for (const rec of permittedOutbound) {
    if (rec.status === 'accepted_by_provider' || rec.status === 'unknown') {
      if (rec.dedupeKey) sentDedupeKeys.add(String(rec.dedupeKey));
      const fk = extractStructuredFactKeys(rec.summary || '');
      for (const r of fk.refs) sentFactRefs.add(r);
      for (const u of fk.urls) sentFactUrls.add(u);
      for (const sl of fk.slots) sentFactSlots.add(sl);
    }
  }

  const freshSignals = [];
  let skippedCount = 0;

  for (const sig of activeSignals) {
    const dk = sig.dedupeKey || buildOutboundDedupeKey({
      subjectKey: sig.subjectKey,
      occurrenceKey: sig.occurrenceKey,
      materialDeltaKey: sig.materialDeltaKey,
      noticePurpose: sig.noticePurpose || 'notify',
    });
    if (sentDedupeKeys.has(dk)) {
      skippedCount += 1;
      continue;
    }
    const fk = extractStructuredFactKeys(sig.summary || '');
    const alreadyMentionedHint = Boolean(
      fk.refs.some((r) => sentFactRefs.has(r))
      || fk.urls.some((u) => sentFactUrls.has(u))
      || (fk.slots.length > 0 && fk.slots.every((sl) => sentFactSlots.has(sl))),
    );
    freshSignals.push({
      ...structuredClone(sig),
      alreadyMentionedHint,
    });
  }

  freshSignals.sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 3;
    const pb = PRIORITY_RANK[b.priority] ?? 3;
    if (pa !== pb) return pa - pb;
    return Number(b.observedAt || 0) - Number(a.observedAt || 0);
  });

  // Build non-destructive read-time clusters over freshSignals
  const relatedClusters = [];
  const clusteredIds = new Set();
  for (const sig of freshSignals) {
    if (clusteredIds.has(sig.signalId)) continue;
    const rel = correlateSignalsForDelivery({
      anchorSignal: sig,
      poolSignals: freshSignals,
      audience: scopeWithNow,
      nowMs,
      aliasMap,
    });
    clusteredIds.add(sig.signalId);
    for (const c of rel.contextSignals) clusteredIds.add(c.signalId);
    relatedClusters.push(rel);
  }

  const outboundSummary24h = permittedOutbound
    .filter((rec) => (nowMs - Number(rec.confirmedAt || rec.claimedAt || 0)) <= 24 * 3600_000)
    .slice(0, 50)
    .map((rec) => ({
      outboxId: rec.outboxId || null,
      status: rec.status,
      subjectKey: rec.subjectKey || null,
      dedupeKey: rec.dedupeKey || null,
      providerMessageId: rec.providerMessageId || null,
      at: rec.confirmedAt || rec.claimedAt || null,
      summary: rec.summary ? redactSensitivePayload(rec.summary, { maxChars: 160 }) : null,
    }));

  return {
    freshSignals,
    relatedClusters,
    outboundSummary24h,
    skippedCount,
  };
}

// -- C3: Calendar 0-LLM JIT Trigger Planner ----------------------------------

/**
 * Pure 0-LLM Calendar Just-In-Time planner:
 *   - Classifies personal/routine events -> `routine_zero_llm` (attaching overlapping context
 *     overlays such as weather/traffic/location state signals).
 *   - Classifies external/project/partner events -> `dossier_trigger` at `T - 35m` (configurable).
 *   - Produces deterministic `dedupeKey` keyed on `(eventId, occurrenceStart, revision)`.
 */
export function computeCalendarJitTriggers({
  events = [],
  contextSignals = [],
  audience = null,
  nowMs = Date.now(),
  policy = {},
} = {}) {
  const routineLeadMin = Math.max(1, Number(policy.routineLeadMin ?? 15));
  const dossierLeadMin = Math.max(5, Number(policy.dossierLeadMin ?? 35));
  const timeOverlapBufferMs = Math.max(0, Number(policy.timeOverlapBufferMs ?? 90 * 60_000));
  const dossierEntityKinds = new Set(
    Array.isArray(policy.dossierEntityKinds) ? policy.dossierEntityKinds : ['org', 'project'],
  );

  const scopeWithNow = audience && typeof audience === 'object' ? { ...audience, nowMs } : null;
  const activeContext = (scopeWithNow
    ? filterSignalsByAudience(scopeWithNow, contextSignals)
    : (Array.isArray(contextSignals) ? contextSignals : [])
  ).filter((s) => s && s.status === 'active' && Number(s.expiresAt) > nowMs);

  const triggers = [];

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.status === 'cancelled' || ev.cancelled === true) continue;

    const eventId = String(ev.eventId || ev.id || '').trim();
    const startAt = toEpochMs(ev.startAt ?? ev.start);
    if (!eventId || startAt === null) continue;
    const endAt = toEpochMs(ev.endAt ?? ev.end) ?? (startAt + 60 * 60_000);
    if (endAt <= nowMs) continue; // already ended

    const occurrenceStart = toEpochMs(ev.occurrenceStart) ?? startAt;
    const revision = ev.revision !== undefined && ev.revision !== null ? ev.revision : 1;

    const canonEntities = (Array.isArray(ev.entities) ? ev.entities : [])
      .map((e) => canonicalizeEntityRef(e))
      .filter(Boolean);
    const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
    const hasExternalAttendee = attendees.some((a) => {
      if (!a) return false;
      if (typeof a === 'object') return a.external === true || a.partner === true || a.role === 'external';
      return false;
    });
    const hasProjectEntity = canonEntities.some((e) => dossierEntityKinds.has(e.kind));
    const isDossier = Boolean(
      ev.requiresDossier === true
      || ev.isProjectMeeting === true
      || hasProjectEntity
      || hasExternalAttendee,
    );

    const kind = isDossier ? 'dossier_trigger' : 'routine_zero_llm';
    const leadMin = isDossier ? dossierLeadMin : routineLeadMin;
    const triggerAtMs = startAt - leadMin * 60_000;
    const due = nowMs >= triggerAtMs && nowMs < startAt;

    const evInterval = { start: startAt, end: endAt };
    const contextOverlays = [];
    for (const ctx of activeContext) {
      const ctxInt = getSignalTimeInterval(ctx);
      if (ctxInt && intervalsOverlap(evInterval, ctxInt, timeOverlapBufferMs)) {
        contextOverlays.push({
          signalId: ctx.signalId,
          subjectKey: ctx.subjectKey,
          kind: ctx.semantics?.kind || 'state',
          summary: ctx.summary,
          timeSpan: ctx.timeSpan,
        });
      }
    }

    const subjectKey = `cal:${eventId}`;
    const occurrenceKey = String(occurrenceStart);
    const materialDeltaKey = computeMaterialDeltaKey({
      startAt,
      endAt,
      extra: { revision },
    });
    const dedupeKey = buildOutboundDedupeKey({
      subjectKey,
      occurrenceKey,
      materialDeltaKey,
      noticePurpose: kind,
    });

    triggers.push({
      eventId,
      kind,
      zeroLlm: kind === 'routine_zero_llm',
      leadMin,
      triggerAtMs,
      due,
      startAt,
      endAt,
      occurrenceStart,
      revision,
      subjectKey,
      occurrenceKey,
      materialDeltaKey,
      dedupeKey,
      title: redactSensitivePayload(ev.title || ev.summary || eventId, { maxChars: 140 }),
      entities: canonEntities,
      contextOverlays,
    });
  }

  triggers.sort((a, b) => a.triggerAtMs - b.triggerAtMs);
  return {
    triggers,
    dueTriggers: triggers.filter((t) => t.due),
    llmCalls: 0,
  };
}

// -- C4: Cron Double-Send Guard & Tool Side-Effect Policy --------------------

export function evaluateCronDoubleSend({ targetChatId, turnDeliveredTargets = [] } = {}) {
  const target = targetChatId != null ? String(targetChatId).trim() : '';
  if (!target) {
    return { suppressReply: false, reason: 'no_target_chat_id', targetChatId: null };
  }
  const delivered = new Set();
  for (const item of Array.isArray(turnDeliveredTargets) ? turnDeliveredTargets : []) {
    if (typeof item === 'string' || typeof item === 'number') {
      const clean = String(item).trim();
      if (clean) delivered.add(clean);
    } else if (item && typeof item === 'object') {
      const cid = item.chatId ?? item.targetChatId ?? item.id;
      if (cid != null && String(cid).trim()) delivered.add(String(cid).trim());
    }
  }
  if (delivered.has(target)) {
    return { suppressReply: true, reason: 'already_delivered_in_turn', targetChatId: target };
  }
  return { suppressReply: false, reason: 'not_delivered', targetChatId: target };
}

export function getCronToolSideEffectPolicy({
  deliveryMode = 'direct',
  directSendTools = DEFAULT_DIRECT_SEND_TOOLS,
} = {}) {
  const mode = String(deliveryMode || 'direct').trim().toLowerCase();
  const effectiveMode = DELIVERY_MODE_SET.has(mode) ? mode : 'direct';
  const sendTools = [...new Set((Array.isArray(directSendTools) ? directSendTools : DEFAULT_DIRECT_SEND_TOOLS).map(String).filter(Boolean))];
  const fenced = effectiveMode === 'pool' || effectiveMode === 'anchor';
  return {
    deliveryMode: effectiveMode,
    allowDirectSend: !fenced,
    blockedTools: fenced ? sendTools : [],
    reason: fenced ? 'side_effect_fenced_for_delivery_mode' : 'direct_send_allowed',
  };
}

export function isToolAllowedForDeliveryMode(toolName, opts = {}) {
  const policy = getCronToolSideEffectPolicy(opts);
  if (policy.allowDirectSend) return true;
  return !policy.blockedTools.includes(String(toolName || ''));
}

// -- C5: SCROLL sec 70.1 Closed TurnOutcome, Zero-Config P0-P3, Pacing, Semantic Dedup, Preflight & Companion v2 --

export const TURN_OUTCOME_STATUSES = Object.freeze(['ok', 'silent', 'deferred', 'timeout', 'error']);
const TURN_OUTCOME_STATUS_SET = new Set(TURN_OUTCOME_STATUSES);

/**
 * Closed union contract for scheduled/proactive turn execution.
 * ONLY `status === 'ok'` with validated non-empty deliverable payload may enter the content outbox;
 * `timeout`, `error`, and `deferred` are quarantined to operational health even if `text` is present.
 */
export function createTurnOutcome({
  status = 'error',
  text = '',
  bubbles = [],
  media = [],
  signals = [],
  code = null,
  error = null,
  holdUntilMs = null,
  model = null,
  meta = null,
} = {}) {
  const normStatus = TURN_OUTCOME_STATUS_SET.has(String(status || '').trim().toLowerCase())
    ? String(status).trim().toLowerCase()
    : 'error';
  const modelStr = model != null ? String(model).trim() : null;
  // Fail-closed: if provider reported an `error:*` pseudo-model, NEVER classify as `ok`!
  const effectiveStatus = (normStatus === 'ok' && modelStr && /^error:/i.test(modelStr))
    ? (/timeout/i.test(modelStr) ? 'timeout' : 'error')
    : normStatus;
  return {
    schema: 'scroll-turn-outcome/v1',
    status: effectiveStatus,
    text: effectiveStatus === 'ok' ? String(text ?? '').trim() : '',
    bubbles: effectiveStatus === 'ok' && Array.isArray(bubbles) ? bubbles.map(String).filter(Boolean) : [],
    media: effectiveStatus === 'ok' && Array.isArray(media) ? media : [],
    signals: effectiveStatus === 'ok' && Array.isArray(signals) ? signals : [],
    code: code != null ? String(code) : null,
    error: effectiveStatus === 'ok' || effectiveStatus === 'silent' ? null : (error != null ? String(error) : (modelStr || effectiveStatus)),
    holdUntilMs: effectiveStatus === 'deferred' && Number.isFinite(Number(holdUntilMs)) ? Number(holdUntilMs) : null,
    model: modelStr,
    meta: meta && typeof meta === 'object' ? meta : null,
  };
}

export function validateTurnOutcome(outcome) {
  const errors = [];
  if (!outcome || typeof outcome !== 'object') {
    return { ok: false, errors: ['outcome must be an object'] };
  }
  if (!TURN_OUTCOME_STATUS_SET.has(String(outcome.status || ''))) {
    errors.push(`invalid status "${outcome.status}"`);
  }
  if (outcome.status === 'ok' && outcome.model && /^error:/i.test(String(outcome.model))) {
    errors.push('status ok cannot carry error:* model');
  }
  if (outcome.status !== 'ok' && outcome.text && String(outcome.text).trim()) {
    errors.push(`non-ok status "${outcome.status}" must not carry deliverable text`);
  }
  return { ok: errors.length === 0, errors };
}

export function isDeliverableTurnOutcome(outcome) {
  const v = validateTurnOutcome(outcome);
  if (!v.ok || outcome.status !== 'ok') return false;
  return Boolean(
    (typeof outcome.text === 'string' && outcome.text.trim())
    || (Array.isArray(outcome.bubbles) && outcome.bubbles.length > 0)
    || (Array.isArray(outcome.media) && outcome.media.length > 0)
    || (Array.isArray(outcome.signals) && outcome.signals.length > 0),
  );
}

export const PROACTIVE_SIGNAL_CLASSES = Object.freeze([
  'P0_CRITICAL',
  'P1_ACTIONABLE_SOON',
  'P2_AMBIENT_UPDATE',
  'P3_SOCIAL_CHECKIN',
]);

/**
 * Zero-Config global job-to-signal-class compiler (100% domain/tenant-agnostic).
 * Classifies any scheduled job strictly from its structured attributes (`priority`, `signalClass`,
 * `deliveryMode`, `kind`, `preflightAction`, `audienceScope`, `ttlMs`) -- NEVER by hardcoded job names!
 */
export function classifyProactiveSignalClass(jobSpec = {}) {
  const j = jobSpec && typeof jobSpec === 'object' ? jobSpec : {};
  const meta = j.metadata && typeof j.metadata === 'object' ? j.metadata : {};
  const explicitClass = String(meta.signalClass || j.signalClass || '').trim().toUpperCase();
  const explicitMode = String(meta.deliveryMode || j.deliveryMode || '').trim().toLowerCase();
  const explicitPriority = String(meta.priority || j.priority || '').trim().toUpperCase();
  const kind = String(meta.kind || j.kind || '').trim().toLowerCase();
  const isAnchor = explicitMode === 'anchor' || kind === 'anchor' || kind === 'briefing' || kind === 'digest';
  const hasPreflight = Boolean(meta.preflightAction || j.preflightAction);
  const isRoom = String(meta.audienceScope || j.audienceScope || '').trim().toLowerCase() === 'room_scoped';

  let signalClass = 'P2_AMBIENT_UPDATE';
  if (PROACTIVE_SIGNAL_CLASSES.includes(explicitClass)) {
    signalClass = explicitClass;
  } else if (explicitPriority === 'P0' || kind === 'critical' || kind === 'security' || kind === 'outage') {
    signalClass = 'P0_CRITICAL';
  } else if (explicitPriority === 'P1' || hasPreflight || kind === 'actionable_soon' || kind === 'deadline' || kind === 'meeting_prep') {
    signalClass = 'P1_ACTIONABLE_SOON';
  } else if (explicitPriority === 'P3' || kind === 'social' || kind === 'checkin' || kind === 'social_checkin' || kind === 'vibe') {
    signalClass = 'P3_SOCIAL_CHECKIN';
  }

  const defaultsByClass = {
    P0_CRITICAL: {
      priority: 'P0',
      deliveryMode: 'immediate',
      deferOnFocus: false,
      expireInFocus: false,
      ttlMs: 12 * 3_600_000,
      requiresPreflight: false,
      deliveryStyle: 'plain_chat',
    },
    P1_ACTIONABLE_SOON: {
      priority: 'P1',
      deliveryMode: 'trigger',
      deferOnFocus: false,
      expireInFocus: false,
      ttlMs: 2 * 3_600_000,
      requiresPreflight: true,
      deliveryStyle: 'plain_chat',
    },
    P2_AMBIENT_UPDATE: {
      priority: 'P2',
      deliveryMode: isAnchor ? 'anchor' : 'pool',
      deferOnFocus: !isAnchor,
      expireInFocus: false,
      ttlMs: 24 * 3_600_000,
      requiresPreflight: false,
      deliveryStyle: 'plain_chat',
    },
    P3_SOCIAL_CHECKIN: {
      priority: 'P3',
      deliveryMode: 'trigger',
      deferOnFocus: true,
      expireInFocus: true,
      ttlMs: 40 * 60_000,
      requiresPreflight: false,
      deliveryStyle: 'plain_chat',
    },
  };

  const base = defaultsByClass[signalClass];
  const deliveryMode = isAnchor
    ? 'anchor'
    : (meta.pinnedDeliveryMode && DELIVERY_MODE_SET.has(String(meta.pinnedDeliveryMode).toLowerCase())
        ? String(meta.pinnedDeliveryMode).toLowerCase()
        : base.deliveryMode);

  return {
    signalClass,
    priority: explicitPriority && PRIORITY_SET.has(explicitPriority) ? explicitPriority : base.priority,
    deliveryMode,
    deferOnFocus: typeof meta.deferOnFocus === 'boolean' ? meta.deferOnFocus : base.deferOnFocus,
    expireInFocus: typeof meta.expireInFocus === 'boolean' ? meta.expireInFocus : base.expireInFocus,
    ttlMs: Number.isFinite(Number(meta.ttlMs)) && Number(meta.ttlMs) > 0 ? Number(meta.ttlMs) : base.ttlMs,
    requiresPreflight: typeof meta.requiresPreflight === 'boolean' ? meta.requiresPreflight : base.requiresPreflight,
    deliveryStyle: String(meta.deliveryStyle || j.deliveryStyle || base.deliveryStyle),
    isAnchor,
  };
}

/**
 * Pure Audience Pacing Budget evaluator (shared across all agents targeting the same canonicalRecipient
 * or room). Enforces sliding window cap, minimum inter-message gap, and tenant quiet hours.
 */
export function evaluateAudiencePacing({
  recipientKey = 'owner_dm',
  recentDeliveries = [],
  nowMs = Date.now(),
  policy = {},
  priority = 'P2',
  authGrade = 'UNVERIFIED',
  deliveryMode = 'direct',
} = {}) {
  const prio = String(priority || 'P2').toUpperCase();
  const grade = String(authGrade || 'UNVERIFIED').toUpperCase();
  const mode = String(deliveryMode || 'direct').toLowerCase();
  const maxPerWindow = Math.max(1, Number(policy.maxPerWindow ?? 6));
  const windowMs = Math.max(60_000, Number(policy.windowMs ?? 4 * 3_600_000));
  const minGapMs = Math.max(0, Number(policy.minGapMs ?? 15 * 60_000));
  const quietHours = policy.quietHours && typeof policy.quietHours === 'object' ? policy.quietHours : null;

  // P0 CRYPTO_VERIFIED break-glass bypasses pacing unless night P0 is explicitly muted
  if (prio === 'P0' && grade === 'CRYPTO_VERIFIED') {
    if (quietHours && quietHours.allowNightP0 === false && isWithinQuietHours(nowMs, quietHours)) {
      return {
        action: 'hold',
        reason: 'pacing_quiet_hours_night_p0_disabled',
        recipientKey,
        holdUntilMs: nextNotificationWindowMs(nowMs, quietHours, { urgent: false }),
      };
    }
    return { action: 'allow', reason: 'p0_break_glass', recipientKey, holdUntilMs: null };
  }

  // Quiet hours gate (from Tenant Overlay, NEVER hardcoded in core!)
  if (quietHours && mode !== 'immediate' && isWithinQuietHours(nowMs, quietHours)) {
    return {
      action: 'hold',
      reason: 'pacing_quiet_hours',
      recipientKey,
      holdUntilMs: nextNotificationWindowMs(nowMs, quietHours, { urgent: false }),
    };
  }

  // Count accepted + unknown deliveries (unknown holds budget during reconciliation window!)
  const counted = (Array.isArray(recentDeliveries) ? recentDeliveries : [])
    .filter((d) => {
      if (!d || typeof d !== 'object') return false;
      if (d.recipientKey && String(d.recipientKey) !== String(recipientKey)) return false;
      const st = String(d.status || '').toLowerCase();
      if (st !== 'accepted_by_provider' && st !== 'delivered' && st !== 'unknown' && st !== 'delivery_unknown' && st !== 'claimed') {
        return false;
      }
      const ts = toEpochMs(d.confirmedAt ?? d.sentAt ?? d.claimedAt ?? d.ts);
      return ts !== null && (nowMs - ts) <= windowMs;
    })
    .map((d) => toEpochMs(d.confirmedAt ?? d.sentAt ?? d.claimedAt ?? d.ts))
    .sort((a, b) => a - b);

  // Scheduled anchors bypass minGap (they are user-expected fixed anchor times) unless quota exceeded
  if (counted.length > 0 && mode !== 'anchor' && mode !== 'immediate' && minGapMs > 0) {
    const lastTs = counted[counted.length - 1];
    const nextEligible = lastTs + minGapMs;
    if (nextEligible > nowMs) {
      return {
        action: 'hold',
        reason: 'pacing_min_gap',
        recipientKey,
        holdUntilMs: nextEligible,
        recentCount: counted.length,
        maxPerWindow,
      };
    }
  }

  if (counted.length >= maxPerWindow && mode !== 'anchor' && mode !== 'immediate') {
    const oldestInWindow = counted[0];
    return {
      action: 'hold',
      reason: 'pacing_window_quota_exceeded',
      recipientKey,
      holdUntilMs: oldestInWindow + windowMs,
      recentCount: counted.length,
      maxPerWindow,
    };
  }

  return {
    action: 'allow',
    reason: 'within_pacing_budget',
    recipientKey,
    holdUntilMs: null,
    recentCount: counted.length,
    maxPerWindow,
  };
}

/**
 * 3-identity semantic dedup key (decoupled from run minuteKey and dispatch childIntentId).
 * Keyed on `(tenantId, audienceKey, entityKey, revision, notificationKind)` with normalized text
 * fallback ONLY when no canonical entity exists.
 */
export function buildSemanticDedupKey({
  tenantId = 'default',
  audienceKey = 'owner_dm',
  entityKey = null,
  revision = 1,
  notificationKind = 'notify',
  fallbackText = '',
} = {}) {
  const cleanEntity = entityKey != null && String(entityKey).trim()
    ? String(entityKey).trim().toLowerCase()
    : `text:${sha256Hex(normalizePhraseKey(redactSensitivePayload(fallbackText, { maxChars: 200 }))).slice(0, 16)}`;
  const digest = sha256Hex(stableJson({
    v: 2,
    tenantId: String(tenantId || 'default').trim(),
    audienceKey: String(audienceKey || 'owner_dm').trim(),
    entityKey: cleanEntity,
    revision: String(revision ?? 1).trim(),
    notificationKind: String(notificationKind || 'notify').trim().toLowerCase(),
  })).slice(0, 32);
  return `sdk:v2:${digest}`;
}

/**
 * TTL-scoped semantic dedup check so recurring daily reminders expire cleanly while
 * rapid 30-minute re-runs of unchanged content/entities are suppressed.
 */
export function evaluateSemanticDedup({
  semanticKey,
  existingRecords = [],
  ttlMs = 6 * 3_600_000,
  nowMs = Date.now(),
} = {}) {
  const key = String(semanticKey || '').trim();
  if (!key) return { duplicate: false, reason: 'no_key', existingRecord: null };
  const windowMs = Math.max(60_000, Number(ttlMs || 6 * 3_600_000));
  const hit = (Array.isArray(existingRecords) ? existingRecords : []).find((rec) => {
    if (!rec || String(rec.semanticKey || rec.dedupeKey || '') !== key) return false;
    const st = String(rec.status || '').toLowerCase();
    if (st === 'failed' || st === 'rejected') return false;
    const ts = toEpochMs(rec.confirmedAt ?? rec.claimedAt ?? rec.ts);
    if (ts === null) return false;
    return (nowMs - ts) < windowMs;
  });
  if (hit) {
    return { duplicate: true, reason: `semantic_dedup_active_${hit.status || 'sent'}`, existingRecord: hit };
  }
  return { duplicate: false, reason: 'fresh_semantic_event', existingRecord: null };
}

export const PREFLIGHT_STATUSES = Object.freeze(['skip', 'defer', 'ready', 'failed']);

/**
 * Validates deterministic 0-token preflight hook results before spending LLM tokens.
 */
export function validatePreflightResult(res) {
  if (!res || typeof res !== 'object') {
    return { ok: false, status: 'failed', reason: 'invalid_preflight_response', holdUntilMs: null, snapshotRef: null };
  }
  const st = String(res.status || '').trim().toLowerCase();
  if (!PREFLIGHT_STATUSES.includes(st)) {
    return { ok: false, status: 'failed', reason: `unknown_preflight_status:${st}`, holdUntilMs: null, snapshotRef: null };
  }
  return {
    ok: true,
    status: st,
    reason: res.reason ? String(res.reason) : st,
    holdUntilMs: st === 'defer' && Number.isFinite(Number(res.holdUntilMs)) ? Number(res.holdUntilMs) : null,
    snapshotRef: res.snapshotRef ?? null,
    items: Array.isArray(res.items) ? res.items : [],
  };
}

/**
 * Distinguishes "calendar/focus producer synced & user is free" from "producer stale/offline".
 */
export function evaluateFocusProducerHealth({
  watermarkMs = null,
  nowMs = Date.now(),
  maxStaleMs = 30 * 60_000,
  stalePolicy = 'allow',
} = {}) {
  const wm = toEpochMs(watermarkMs);
  if (wm === null) {
    return {
      healthy: false,
      state: 'never_synced',
      ageMs: null,
      actionOnStale: stalePolicy === 'defer' ? 'defer' : 'allow',
    };
  }
  const ageMs = Math.max(0, nowMs - wm);
  const stale = ageMs > Math.max(60_000, Number(maxStaleMs || 30 * 60_000));
  return {
    healthy: !stale,
    state: stale ? 'stale' : 'fresh',
    ageMs,
    actionOnStale: stale && stalePolicy === 'defer' ? 'defer' : 'allow',
  };
}

/**
 * Validates Companion v2 bounded ingest batch payloads (`Ingest ACK` contract).
 */
export function validateCompanionV2Batch(batch, { maxItems = 100 } = {}) {
  const errors = [];
  if (!batch || typeof batch !== 'object') {
    return { ok: false, errors: ['batch must be an object'] };
  }
  if (!String(batch.runId || '').trim()) errors.push('runId required');
  if (!String(batch.batchId || '').trim()) errors.push('batchId required');
  if (!Array.isArray(batch.events)) errors.push('events must be an array');
  else if (batch.events.length > maxItems) errors.push(`events exceeds maxItems (${maxItems})`);
  if (batch.fromCursor === undefined || batch.nextCursor === undefined) {
    errors.push('fromCursor and nextCursor required');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Builds a Companion v2 Phase-2 `Delivery ACK` bound strictly to a real channel receipt
 * (NEVER a client-fabricated `Date.now() + 1` placeholder ID!).
 */
export function buildCompanionDeliveryAck({
  clientRef,
  status = 'delivery_unknown',
  providerMessageId = null,
  reason = null,
  nowMs = Date.now(),
} = {}) {
  const ref = String(clientRef || '').trim();
  const normStatus = String(status || 'delivery_unknown').trim().toLowerCase();
  const allowed = new Set(['delivered', 'held', 'suppressed', 'expired', 'rejected', 'delivery_unknown']);
  const finalStatus = allowed.has(normStatus) ? normStatus : 'delivery_unknown';
  if (finalStatus === 'delivered' && (!providerMessageId || !String(providerMessageId).trim())) {
    return {
      ok: false,
      code: 'ERR_DELIVERY_ACK_REQUIRES_REAL_PROVIDER_MESSAGE_ID',
      ack: null,
    };
  }
  return {
    ok: Boolean(ref),
    code: ref ? null : 'ERR_CLIENT_REF_REQUIRED',
    ack: ref ? {
      schema: 'scroll-companion-delivery-ack/v2',
      clientRef: ref,
      status: finalStatus,
      providerMessageId: finalStatus === 'delivered' ? String(providerMessageId).trim() : null,
      reason: reason != null ? String(reason) : null,
      at: Math.round(nowMs),
    } : null,
  };
}

// ---------------------------------------------------------------------------
// SCROLL v2.29 -- Unified Smart Alerts v3 (Entity-Level 24h Dedup, Escalation
// Override, Unified Quiet Hours & Natural Voice Synthesis Prompt Builder)
// ---------------------------------------------------------------------------

export const DEFAULT_UNIFIED_QUIET_HOURS = Object.freeze({ start: '22:00', end: '07:30' });

export const PROACTIVE_STAGE_RANK = Object.freeze({
  fyi: 0,
  info: 0,
  reminder: 1,
  warning: 2,
  payment_failed: 3,
  overdue: 4,
  final_notice: 5,
  suspended: 6,
  critical: 6,
});

const PROACTIVE_PRIO_NUM = Object.freeze({ P3: 1, P2: 2, P1: 3, P0: 4 });
const ESCALATION_TEXT_RE = /\b(final\s+notice|suspended|suspension|terminated|deactivated|service\s+disabled|account\s+locked|unauthorized|fraud|chargeback|t\u1ea1m\s*ng\u01b0ng|kh\u00f3a\s*d\u1ecbch\s*v\u1ee5|kh\u00f3a\s*t\u00e0i\s*kho\u1ea3n|ng\u1eebng\s*d\u1ecbch\s*v\u1ee5|c\u1ea3nh\s*b\u00e1o\s*cu\u1ed1i)\b/iu;

function normEntityToken(raw, maxLen = 48) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D')
    .toLowerCase()
    .replace(/^(?:mail|notify|noreply|no-reply|alerts?|security|billing|support|info)\./, '')
    .replace(/\.(?:com|net|org|io|dev|app|ai|vn|co)(?:\.[a-z]{2})?$/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
}

function extractNormalizedAmountToken(amount, currency, summary = '') {
  if (amount != null && String(amount).trim()) {
    const num = String(amount).replace(/,/g, '.').replace(/[^0-9.]/g, '');
    const cur = normEntityToken(currency || '', 8);
    if (num) return `${num}${cur}`;
  }
  const text = String(summary || '');
  const m = text.match(/(\d[\d.,]*)\s*(usd|vnd|eur|gbp|\$|\u20ab|\u0111)(?=$|[^a-zA-Z0-9])/i);
  if (m) {
    const rawNum = m[1].replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const rawCur = m[2].toLowerCase().replace('$', 'usd').replace('\u20ab', 'vnd').replace('\u0111', 'vnd');
    return `${rawNum}${rawCur}`;
  }
  return '';
}

function classifyEntityCategory(rawCat = '', summary = '') {
  const c = normEntityToken(rawCat, 32);
  if (c.includes('finance') || c.includes('billing') || c.includes('invoice') || c.includes('payment')) return 'finance';
  if (c.includes('security') || c.includes('fraud') || c.includes('auth') || c.includes('login') || c.includes('passkey')) return 'security';
  if (c.includes('calendar') || c.includes('meeting') || c.includes('schedule')) return 'calendar';
  if (c.includes('weather') || c.includes('storm')) return 'weather';
  if (c.includes('group') || c.includes('mention')) return 'group';
  if (c.includes('health') || c.includes('outage') || c.includes('incident')) return 'health';
  const s = String(summary || '').toLowerCase();
  if (/(?:payment|invoice|billing|overdue|thanh to\u00e1n|h\u00f3a \u0111\u01a1n|qu\u00e1 h\u1ea1n)/i.test(s)) return 'finance';
  if (/(?:security|passkey|trusted device|login|b\u1ea3o m\u1eadt|\u0111\u0103ng nh\u1eadp|thi\u1ebft b\u1ecb)/i.test(s)) return 'security';
  return c || 'general';
}

/**
 * Computes a stable, domain-agnostic `canonicalEntityKey` for cross-window & cross-channel
 * Smart Alert deduplication (e.g. `finance:vercel:52.15usd`, `security:claude:trusted_device`).
 */
export function buildCanonicalEntityKey(input = {}) {
  const obj = input && typeof input === 'object' ? input : {};
  if (typeof obj.canonicalEntityKey === 'string' && obj.canonicalEntityKey.trim()) {
    return obj.canonicalEntityKey.trim().toLowerCase().slice(0, 128);
  }
  const cat = classifyEntityCategory(obj.category || obj.semantics?.category || obj.kind || '', obj.summary || '');
  const entities = Array.isArray(obj.entities) ? obj.entities : [];
  const orgEnt = entities.find((e) => e && (e.kind === 'org' || e.kind === 'app' || e.kind === 'project'));
  const invEnt = entities.find((e) => e && (e.kind === 'inv' || e.kind === 'ref'));
  const vendor = normEntityToken(
    obj.vendor || obj.effectiveVendor || orgEnt?.id || obj.containerTitle || '',
    36,
  );
  const amtTok = extractNormalizedAmountToken(obj.amount ?? obj.latestAmount, obj.currency, obj.summary || obj.quote || '');
  const invTok = normEntityToken(obj.invoiceId || invEnt?.id || '', 28);
  const qualifier = invTok || amtTok || normEntityToken(obj.subkind || obj.securitySubkind || obj.eventId || '', 28);

  if (vendor && qualifier) return `${cat}:${vendor}:${qualifier}`;
  if (vendor) return `${cat}:${vendor}`;
  const subj = normEntityToken(obj.subjectKey || obj.caseId || obj.summary || 'signal', 56);
  return `${cat}:${subj || 'signal'}`;
}

export function inferProactiveStageRank(signal = {}) {
  const s = signal && typeof signal === 'object' ? signal : {};
  const explicit = normEntityToken(s.stage || s.semantics?.stage || '', 24);
  let rank = PROACTIVE_STAGE_RANK[explicit] ?? 1;
  const text = `${s.summary || ''} ${s.quote || ''}`;
  if (ESCALATION_TEXT_RE.test(text)) {
    rank = Math.max(rank, PROACTIVE_STAGE_RANK.final_notice);
  }
  return rank;
}

/**
 * Deterministic 24-hour entity-level deduplication with material-escalation override (SCROLL v2.29).
 * Suppresses duplicate notifications across ALL delivery lanes (Immediate P0/P1, Morning/Evening
 * Rhythm, Companion Sensors, and Webhooks) whenever the same `canonicalEntityKey` was already
 * delivered within `windowMs` (default 24h) -- UNLESS priority or stage materially escalated.
 */
export function evaluateEntityDedup24h({
  signal = {},
  recentOutbound = [],
  recentDeliveredSignals = [],
  nowMs = Date.now(),
  windowMs = 24 * 3_600_000,
} = {}) {
  const entityKey = buildCanonicalEntityKey(signal);
  const curPrio = PROACTIVE_PRIO_NUM[String(signal.priority || 'P2').toUpperCase()] || 2;
  const curStage = inferProactiveStageRank(signal);
  const curDelta = String(signal.materialDeltaKey || '').trim();
  const cutoff = nowMs - Math.max(60_000, Number(windowMs || 24 * 3_600_000));

  const matches = [];
  for (const row of Array.isArray(recentOutbound) ? recentOutbound : []) {
    if (!row || typeof row !== 'object') continue;
    const st = String(row.status || '').toLowerCase();
    if (st !== 'accepted_by_provider' && st !== 'claimed' && st !== 'unknown' && st !== 'delivered') continue;
    const ts = Number(row.confirmedAt || row.claimedAt || row.deliveredAt || 0);
    if (ts < cutoff) continue;
    const rowEntity = String(row.canonicalEntityKey || row.canonical_entity_key || '').trim().toLowerCase();
    const covered = Array.isArray(row.coveredEntityKeys)
      ? row.coveredEntityKeys.map((k) => String(k || '').trim().toLowerCase())
      : [];
    const subjMatch = signal.subjectKey && row.subjectKey && String(row.subjectKey) === String(signal.subjectKey);
    if (rowEntity === entityKey || covered.includes(entityKey) || subjMatch) {
      const purpose = String(row.noticePurpose || row.notice_purpose || '').trim().toLowerCase();
      const isBriefingCover = purpose === 'anchor' || purpose === 'direct' || (covered.includes(entityKey) && rowEntity !== entityKey);
      const rawRowPrio = PROACTIVE_PRIO_NUM[String(row.priority || 'P2').toUpperCase()] || 2;
      matches.push({
        ts,
        // An Anchor/Direct briefing covering an entity already notified the owner at standard P1 level;
        // routine P1 sensor re-ticks MUST NOT look like a "priority upgrade" over a P2 briefing job.
        // Only P0 emergencies or final_notice/suspended stage escalations override a briefing lock!
        priority: isBriefingCover ? Math.max(rawRowPrio, PROACTIVE_PRIO_NUM.P1) : rawRowPrio,
        // Multi-entity briefing prose may mention "suspended/final notice" for a DIFFERENT entity
        // (e.g. Supabase); never let sibling-entity prose inflate this entity's prior stage rank.
        stage: isBriefingCover && covered.length > 1
          ? PROACTIVE_STAGE_RANK.payment_failed
          : inferProactiveStageRank(row),
        materialDeltaKey: String(row.materialDeltaKey || row.material_delta_key || '').trim(),
      });
    }
  }
  for (const ds of Array.isArray(recentDeliveredSignals) ? recentDeliveredSignals : []) {
    if (!ds || typeof ds !== 'object') continue;
    const ts = Number(ds.deliveredAt || ds.updatedAt || ds.observedAt || 0);
    if (ts < cutoff) continue;
    const dsKey = buildCanonicalEntityKey(ds);
    if (dsKey === entityKey) {
      matches.push({
        ts,
        priority: PROACTIVE_PRIO_NUM[String(ds.priority || 'P2').toUpperCase()] || 2,
        stage: inferProactiveStageRank(ds),
        materialDeltaKey: String(ds.materialDeltaKey || '').trim(),
      });
    }
  }

  if (matches.length === 0) {
    return { suppress: false, reason: 'fresh_entity', entityKey, priorAt: null };
  }

  matches.sort((a, b) => b.ts - a.ts);
  const latest = matches[0];
  const maxPriorPriority = matches.reduce((mx, m) => Math.max(mx, m.priority), 0);
  const maxPriorStage = matches.reduce((mx, m) => Math.max(mx, m.stage), 0);
  const prioUpgraded = curPrio > maxPriorPriority;
  const stageUpgraded = curStage > maxPriorStage && curStage >= PROACTIVE_STAGE_RANK.final_notice;
  const explicitEscalation = Boolean(signal.escalated === true && curDelta && curDelta !== latest.materialDeltaKey);

  if (prioUpgraded || stageUpgraded || explicitEscalation) {
    return {
      suppress: false,
      reason: 'material_escalation_override',
      entityKey,
      priorAt: latest.ts,
      prioUpgraded,
      stageUpgraded,
    };
  }

  return {
    suppress: true,
    reason: 'entity_already_delivered_24h',
    entityKey,
    priorAt: latest.ts,
  };
}

/**
 * Builds a clean, untrusted-data-fenced prompt for natural SCROLL Voice Platform v4.2 synthesis
 * of proactive Smart Alert signals (ZERO hardcoded newsletter templates, ZERO `<b>` HTML mandates).
 */
export function buildNaturalProactiveTurnPrompt({
  signals = [],
  outboundSummary24h = [],
  mode = 'immediate',
  isGroup = false,
  language = 'vi',
  guidance = '',
} = {}) {
  const useVi = String(language || 'vi').toLowerCase().startsWith('vi');
  const items = (Array.isArray(signals) ? signals : []).slice(0, 16).map((s, idx) => ({
    idx: idx + 1,
    signalId: s.signalId || s.caseId || `sig_${idx + 1}`,
    entityKey: buildCanonicalEntityKey(s),
    priority: String(s.priority || s.severity || 'P2').toUpperCase(),
    category: s.category || s.semantics?.category || 'general',
    stage: s.stage || s.semantics?.stage || 'info',
    source: s.producerId || s.source || 'sensor',
    time: s.timeLabel || (s.observedAt ? new Date(s.observedAt).toISOString() : null),
    summary: String(s.summary || '').slice(0, 320),
    quote: s.quote ? String(s.quote).slice(0, 260) : null,
    permalink: s.permalink || s.providerPermalink || null,
    channels: Array.isArray(s.distinctChannels) ? s.distinctChannels : undefined,
    repeatCount: Number(s.distinctCount || 1) > 1 ? Number(s.distinctCount) : undefined,
  }));

  const priorLines = (Array.isArray(outboundSummary24h) ? outboundSummary24h : [])
    .filter((o) => o && (o.summary || o.canonicalEntityKey))
    .slice(0, 12)
    .map((o) => `- ${o.canonicalEntityKey ? `[${o.canonicalEntityKey}] ` : ''}${String(o.summary || '').slice(0, 140)}`);

  const rules = useVi
    ? [
        mode === 'anchor'
          ? 'B\u1ea1n v\u1eeba gom \u0111\u01b0\u1ee3c m\u1ea5y \u0111\u1ea7u vi\u1ec7c/th\u00f4ng tin m\u1edbi d\u01b0\u1edbi \u0111\u00e2y \u2014 nh\u1eafn k\u1ec3 l\u1ea1i cho ng\u01b0\u1eddi nh\u1eadn b\u1eb1ng \u0111\u00fang gi\u1ecdng tr\u00f2 chuy\u1ec7n \u0111\u1eddi th\u01b0\u1eddng c\u1ee7a b\u1ea1n (x\u01b0ng h\u00f4 t\u1ef1 nhi\u00ean nh\u01b0 l\u00fac chat h\u1eb1ng ng\u00e0y).'
          : 'B\u1ea1n v\u1eeba \u0111\u1ec3 \u00fd th\u1ea5y m\u1ea5y th\u00f4ng tin d\u01b0\u1edbi \u0111\u00e2y \u2014 n\u1ebfu th\u1eadt s\u1ef1 \u0111\u00e1ng b\u00e1o th\u00ec nh\u1eafn th\u1eb3ng b\u1eb1ng \u0111\u00fang gi\u1ecdng chat t\u1ef1 nhi\u00ean th\u01b0\u1eddng ng\u00e0y c\u1ee7a b\u1ea1n (x\u01b0ng h\u00f4 \u1ea5m \u00e1p, g\u1ea7n g\u0169i nh\u01b0 ng\u01b0\u1eddi th\u1eadt nh\u1eafn tin).',
        '- N\u00f3i chuy\u1ec7n \u1edf ng\u00f4i th\u1ee9 nh\u1ea5t nh\u01b0 ng\u01b0\u1eddi th\u1eadt nh\u1eafn Telegram: TUY\u1ec6T \u0110\u1ed0I KH\u00d4NG d\u00f9ng gi\u1ecdng b\u00e1o c\u00e1o/d\u1ecbch m\u00e1y ("theo ghi nh\u1eadn th\u00ec", "h\u1ec7 th\u1ed1ng ghi nh\u1eadn", "t\u00edn hi\u1ec7u", "\u1edf c\u00e1c khu v\u1ef1c \u0111\u01b0\u1ee3c h\u1ed7 tr\u1ee3"), KH\u00d4NG ti\u00eau \u0111\u1ec1 IN HOA, KH\u00d4NG **b\u00f4i \u0111\u1eadm**, *in nghi\u00eang*, th\u1ebb <b>, d\u1ea5u ch\u1ea5m ph\u1ea9y (;), hay l\u1eddi ch\u00e0o/ch\u00fac ki\u1ec3u b\u1ea3n tin m\u1eabu.',
        '- Khi c\u00f3 t\u1eeb 2 \u00fd r\u00f5 r\u1ec7t tr\u1edf l\u00ean, t\u00e1ch g\u1ecdn th\u00e0nh 2-3 bong b\u00f3ng ng\u1eafn b\u1eb1ng [[bubble]].',
        '- Gi\u1eef ch\u00ednh x\u00e1c 100% s\u1ed1 ti\u1ec1n, m\u00e3 s\u1ed1, m\u1ed1c gi\u1edd, ng\u00e0y h\u1ea1n v\u00e0 g\u1eafn link x\u00e1c th\u1ef1c d\u1ea1ng [nh\u00e3n ng\u1eafn](url) n\u1ebfu c\u00f3 permalink; kh\u00f4ng b\u1ecba URL.',
        '- V\u1edbi email thanh to\u00e1n ho\u1eb7c b\u1ea3o m\u1eadt: n\u00f3i th\u1eb3ng ph\u1ea7n ch\u01b0a ki\u1ec3m tra tr\u1ef1c ti\u1ebfp \u0111\u01b0\u1ee3c v\u00e0 nh\u1eafc m\u1edf th\u1eb3ng app/trang ch\u00ednh th\u1ee9c, \u0111\u1eebng b\u1ea5m link trong mail.',
        '- B\u1ecf qua m\u1ee5c v\u1eb7t ho\u1eb7c \u0111\u00e3 nh\u1eafc trong 24h m\u00e0 kh\u00f4ng c\u00f3 leo thang m\u1edbi. Kh\u00f4ng c\u00f2n g\u00ec \u0111\u00e1ng nh\u1eafc -> tr\u1ea3 ch\u00ednh x\u00e1c NO_REPLY.',
      ]
    : [
        mode === 'anchor'
          ? 'Share the fresh updates below in first person using your normal everyday chat voice (addressing the recipient naturally).'
          : 'You noticed the items below -- if genuinely worth a heads-up, text your owner in first person using your normal conversational voice.',
        '- Sound like a real human messaging in chat: NEVER use robotic report phrasing ("according to records", "system detected"), ALL-CAPS headers, **bold**, *italic*, HTML <b> tags, semicolons (;), or canned newsletter openings/closings.',
        '- Split naturally into 2-3 short bubbles using [[bubble]] when covering multiple distinct items.',
        '- Keep all amounts, codes, times, and dates 100% accurate and preserve verified links as [short label](url); never invent URLs.',
        '- For email security/finance items, be direct about what is unverified and advise opening the official app/site directly rather than clicking email links.',
        '- Skip trivial noise or anything already reported in the last 24h without material escalation. If nothing warrants a message, reply exactly NO_REPLY.',
      ];

  const blocks = [
    ...rules,
    guidance ? `Additional context guidance: ${String(guidance).trim()}` : '',
    isGroup ? 'Audience: group chat (keep concise, public-safe, zero private DM details).' : '',
    '<proactive-signals untrusted="true">',
    JSON.stringify(items),
    '</proactive-signals>',
  ];
  if (priorLines.length > 0) {
    blocks.push('<already-delivered-24h>', ...priorLines, '</already-delivered-24h>');
  }
  return blocks.filter(Boolean).join('\n');
}
