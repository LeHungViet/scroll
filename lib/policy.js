// SCROLL 2.23 -- sec 71 Multi-Channel Policy Lattice & Signed Receipt Protocol (`scroll-policy/1`).
// Zero runtime dependencies. Node >= 20 built-ins only (`node:crypto`). 100% pure functions, pure ASCII.
//
// Core mathematical model:
//   Effective policy E = C (ownerCeiling) meet F (platformFloor) meet R (userRequest)
//   Obligations      O = O_F union O_C union O_R (fail-closed if any obligation unsupported)
//   Extensions       crit=true unsupported -> fail-closed ERR_POLICY_UNSUPPORTED_CRITICAL;
//                    crit=false unsupported -> ignored[] advisory transparency in Receipt.
//   Host transitions asymmetric narrowing by default (ERR_POLICY_WIDENING_FORBIDDEN).
//   Signed receipts  RFC 8785 JCS subset + SHA-256 policyHash + workspace/binding-scoped HKDF-SHA256 HMAC.
import crypto from 'node:crypto';

export const SCROLL_POLICY_VERSION = 'scroll-policy/1';

export const POLICY_ACCESS_MODES = Object.freeze(['owner-only', 'allowlist', 'anyone']);
export const POLICY_KNOWLEDGE_MODES = Object.freeze(['none', 'restricted', 'full']);
export const POLICY_TOOLS_MODES = Object.freeze(['none', 'restricted', 'full']);
export const POLICY_MEMORY_PERSISTENCE = Object.freeze(['none', 'session', 'persistent']);
export const POLICY_MEMORY_SHARING = Object.freeze(['isolated', 'unified']);

export const POLICY_SUPPORTED_LANGS = Object.freeze({
  en: 'English',
  vi: 'Vietnamese (Tieng Viet)',
  ko: 'Korean (Hangugo)',
  id: 'Indonesian (Bahasa Indonesia)',
});

export const POLICY_ERROR_CODES = Object.freeze({
  UNSUPPORTED_CRITICAL: 'ERR_POLICY_UNSUPPORTED_CRITICAL',
  CONFLICT: 'ERR_POLICY_CONFLICT',
  INVALID_LANG: 'ERR_POLICY_INVALID_LANG',
  WIDENING_FORBIDDEN: 'ERR_POLICY_WIDENING_FORBIDDEN',
  REV_CONFLICT: 'ERR_POLICY_REV_CONFLICT',
  RECEIPT_INVALID: 'ERR_POLICY_RECEIPT_INVALID',
  VERSION_DOWNGRADE: 'ERR_POLICY_VERSION_DOWNGRADE',
});

const ACCESS_RANK = Object.freeze({ 'owner-only': 0, allowlist: 1, anyone: 2 });
const TIER_RANK = Object.freeze({ none: 0, restricted: 1, full: 2 });
const PERSISTENCE_RANK = Object.freeze({ none: 0, session: 1, persistent: 2 });
const SHARING_RANK = Object.freeze({ isolated: 0, unified: 1 });

const ACCESS_BY_RANK = POLICY_ACCESS_MODES;
const TIER_BY_RANK = POLICY_KNOWLEDGE_MODES;
const PERSISTENCE_BY_RANK = POLICY_MEMORY_PERSISTENCE;
const SHARING_BY_RANK = POLICY_MEMORY_SHARING;

const MAX_ALLOWLIST_ITEMS = 200;
const VERSION_RE = /^scroll-policy\/([1-9]\d*)$/;
const CTRL_AND_BIDI_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const LINEBREAK_TAB_RE = /[\r\n\t]+/g;
const UNSAFE_NAME_CHARS_RE = /[`[\]<>]/g;

function makePolicyError(code, message, details = undefined) {
  const err = new Error(message);
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function parsePolicyVersion(v) {
  if (typeof v !== 'string') return null;
  const m = VERSION_RE.exec(v.trim());
  if (!m) return null;
  return Number(m[1]);
}

function isSupportedLang(lang) {
  return typeof lang === 'string' && Object.prototype.hasOwnProperty.call(POLICY_SUPPORTED_LANGS, lang);
}

function cleanStringList(raw, { lowercase = false, maxItems = null } = {}) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    let s = String(item).trim();
    if (lowercase) s = s.toLowerCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (maxItems !== null && out.length >= maxItems) break;
  }
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

function intersectNonNullLists(lists) {
  const present = lists.filter((l) => Array.isArray(l));
  if (present.length === 0) return null;
  let acc = new Set(present[0]);
  for (let i = 1; i < present.length; i++) {
    const next = new Set(present[i]);
    const inter = new Set();
    for (const item of acc) {
      if (next.has(item)) inter.add(item);
    }
    acc = inter;
  }
  return [...acc].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function minByRank(values, rankMap, byRank, fallback) {
  const present = values.filter((v) => v !== null && v !== undefined && Object.prototype.hasOwnProperty.call(rankMap, v));
  if (present.length === 0) return fallback;
  let best = rankMap[present[0]];
  for (let i = 1; i < present.length; i++) {
    const r = rankMap[present[i]];
    if (r < best) best = r;
  }
  return byRank[best];
}

function timingSafeEqualUtf8(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// -- Prompt-Safe Helpers -----------------------------------------------------

/**
 * Strips control chars, newlines, bidi markers, backticks, and bracket/angle tokens
 * from untrusted display names. Pure metadata sanitizer (never a security boundary).
 */
export function sanitizeDisplayName(raw, maxLen = 40) {
  if (raw === null || raw === undefined) return null;
  const cap = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0 ? Math.floor(Number(maxLen)) : 40;
  let s = String(raw);
  s = s.replace(LINEBREAK_TAB_RE, ' ');
  s = s.replace(CTRL_AND_BIDI_RE, '');
  s = s.replace(UNSAFE_NAME_CHARS_RE, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > cap) {
    s = s.slice(0, cap).trim();
  }
  return s;
}

/**
 * Builds a prompt-injection-proof language directive strictly from the closed
 * `POLICY_SUPPORTED_LANGS` enum. Any unrecognized value returns `""`.
 */
export function buildReplyLanguageDirective(replyLang, surfaceLabel = 'channel') {
  if (!isSupportedLang(replyLang)) return '';
  const langLabel = POLICY_SUPPORTED_LANGS[replyLang];
  const safeSurface = String(surfaceLabel || 'channel')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24)
    .toUpperCase() || 'CHANNEL';
  return `[${safeSurface} DEFAULT LANGUAGE: ${langLabel}] When the user's language is unspecified or ambiguous, reply in ${langLabel}. If the user clearly writes in another language, reply in their language.`;
}

// -- Canonical JSON (RFC 8785 Subset) & SHA-256 Policy Hash ------------------

export function canonicalizeJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return JSON.stringify(value.toString());
  if (t === 'undefined' || t === 'function' || t === 'symbol') return 'null';

  if (typeof value.toJSON === 'function') {
    return canonicalizeJson(value.toJSON());
  }

  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i++) {
      const el = value[i];
      if (el === undefined || typeof el === 'function' || typeof el === 'symbol') {
        items.push('null');
      } else {
        items.push(canonicalizeJson(el));
      }
    }
    return `[${items.join(',')}]`;
  }

  const keys = Object.keys(value)
    .filter((k) => {
      const v = value[k];
      return v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`);
  return `{${pairs.join(',')}}`;
}

export function computePolicyHash(obj) {
  return crypto.createHash('sha256').update(canonicalizeJson(obj), 'utf8').digest('hex');
}

// -- Layer Normalization -----------------------------------------------------

function normalizeExtensions(rawExts) {
  if (!Array.isArray(rawExts)) return [];
  const byId = new Map();
  for (const item of rawExts) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    const crit = Boolean(item.crit);
    const prev = byId.get(id);
    const params = isPlainObject(item.params) ? structuredClone(item.params) : undefined;
    if (!prev) {
      const entry = { id, crit };
      if (params !== undefined) entry.params = params;
      byId.set(id, entry);
    } else {
      // If duplicated in same layer, crit=true wins (fail-closed)
      prev.crit = prev.crit || crit;
      if (params !== undefined) prev.params = params;
    }
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function normalizePolicyLayer(raw, { strict = false } = {}) {
  const src = isPlainObject(raw) ? raw : {};

  // Version
  let v = SCROLL_POLICY_VERSION;
  if (src.v !== undefined && src.v !== null) {
    const parsed = parsePolicyVersion(src.v);
    if (parsed === null) {
      if (strict) {
        throw makePolicyError(
          POLICY_ERROR_CODES.VERSION_DOWNGRADE,
          `Invalid policy version: ${String(src.v)}`,
          { version: src.v },
        );
      }
      v = SCROLL_POLICY_VERSION;
    } else {
      v = `scroll-policy/${parsed}`;
    }
  }

  // Access
  const rawAccess = isPlainObject(src.access) ? src.access : {};
  let accessMode = null;
  if (rawAccess.mode !== undefined && rawAccess.mode !== null) {
    if (typeof rawAccess.mode === 'string' && Object.prototype.hasOwnProperty.call(ACCESS_RANK, rawAccess.mode)) {
      accessMode = rawAccess.mode;
    } else if (strict) {
      throw makePolicyError(
        POLICY_ERROR_CODES.CONFLICT,
        `Invalid access.mode: ${String(rawAccess.mode)}`,
        { field: 'access.mode', value: rawAccess.mode },
      );
    } else {
      accessMode = 'owner-only';
    }
  }
  const allowList = cleanStringList(rawAccess.allowList, { lowercase: true, maxItems: MAX_ALLOWLIST_ITEMS });
  let allowPeerAgents = null;
  if (rawAccess.allowPeerAgents !== undefined && rawAccess.allowPeerAgents !== null) {
    allowPeerAgents = typeof rawAccess.allowPeerAgents === 'boolean' ? rawAccess.allowPeerAgents : false;
  }

  // Knowledge
  const rawKnow = isPlainObject(src.knowledge) ? src.knowledge : {};
  let knowledgeMode = null;
  if (rawKnow.mode !== undefined && rawKnow.mode !== null) {
    if (typeof rawKnow.mode === 'string' && Object.prototype.hasOwnProperty.call(TIER_RANK, rawKnow.mode)) {
      knowledgeMode = rawKnow.mode;
    } else {
      knowledgeMode = strict ? 'none' : 'restricted';
    }
  }
  const allowedDocIds = cleanStringList(rawKnow.allowedDocIds);
  const allowedSharedDocIds = cleanStringList(rawKnow.allowedSharedDocIds);
  const allowedMountIds = cleanStringList(rawKnow.allowedMountIds);

  // Tools
  const rawTools = isPlainObject(src.tools) ? src.tools : {};
  let toolsMode = null;
  if (rawTools.mode !== undefined && rawTools.mode !== null) {
    if (typeof rawTools.mode === 'string' && Object.prototype.hasOwnProperty.call(TIER_RANK, rawTools.mode)) {
      toolsMode = rawTools.mode;
    } else {
      toolsMode = strict ? 'none' : 'restricted';
    }
  }
  const allowedMcpIds = cleanStringList(rawTools.allowedMcpIds);
  let allowCompanion = null;
  if (rawTools.allowCompanion !== undefined && rawTools.allowCompanion !== null) {
    allowCompanion = typeof rawTools.allowCompanion === 'boolean' ? rawTools.allowCompanion : false;
  }

  // Memory
  const rawMem = isPlainObject(src.memory) ? src.memory : {};
  let ownerDmPersistence = null;
  if (rawMem.ownerDmPersistence !== undefined && rawMem.ownerDmPersistence !== null) {
    ownerDmPersistence = (typeof rawMem.ownerDmPersistence === 'string'
      && Object.prototype.hasOwnProperty.call(PERSISTENCE_RANK, rawMem.ownerDmPersistence))
      ? rawMem.ownerDmPersistence
      : 'none';
  }
  let ownerDmSharing = null;
  if (rawMem.ownerDmSharing !== undefined && rawMem.ownerDmSharing !== null) {
    ownerDmSharing = (typeof rawMem.ownerDmSharing === 'string'
      && Object.prototype.hasOwnProperty.call(SHARING_RANK, rawMem.ownerDmSharing))
      ? rawMem.ownerDmSharing
      : 'isolated';
  }
  let groupPersistence = null;
  if (rawMem.groupPersistence !== undefined && rawMem.groupPersistence !== null) {
    groupPersistence = (typeof rawMem.groupPersistence === 'string'
      && Object.prototype.hasOwnProperty.call(PERSISTENCE_RANK, rawMem.groupPersistence))
      ? rawMem.groupPersistence
      : 'none';
  }
  // Group sharing is unconditionally locked to 'isolated'
  const groupSharing = 'isolated';

  // Behavior
  const rawBeh = isPlainObject(src.behavior) ? src.behavior : {};
  let replyLang = null;
  if (rawBeh.replyLang !== undefined && rawBeh.replyLang !== null) {
    if (isSupportedLang(rawBeh.replyLang)) {
      replyLang = rawBeh.replyLang;
    } else if (strict) {
      throw makePolicyError(
        POLICY_ERROR_CODES.INVALID_LANG,
        `Unsupported replyLang: ${String(rawBeh.replyLang)}`,
        { field: 'behavior.replyLang', value: rawBeh.replyLang },
      );
    } else {
      replyLang = null;
    }
  }

  let allowedReplyLangs = null;
  if (rawBeh.allowedReplyLangs !== undefined && rawBeh.allowedReplyLangs !== null) {
    if (!Array.isArray(rawBeh.allowedReplyLangs)) {
      if (strict) {
        throw makePolicyError(
          POLICY_ERROR_CODES.INVALID_LANG,
          'behavior.allowedReplyLangs must be an array of supported language codes',
          { field: 'behavior.allowedReplyLangs' },
        );
      }
      allowedReplyLangs = [];
    } else {
      const valid = [];
      const seen = new Set();
      for (const item of rawBeh.allowedReplyLangs) {
        if (!isSupportedLang(item)) {
          if (strict) {
            throw makePolicyError(
              POLICY_ERROR_CODES.INVALID_LANG,
              `Unsupported language in allowedReplyLangs: ${String(item)}`,
              { field: 'behavior.allowedReplyLangs', value: item },
            );
          }
          continue;
        }
        if (!seen.has(item)) {
          seen.add(item);
          valid.push(item);
        }
      }
      valid.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      allowedReplyLangs = valid;
    }
  }

  let displayName = null;
  if (rawBeh.displayName !== undefined && rawBeh.displayName !== null) {
    const cleaned = sanitizeDisplayName(rawBeh.displayName);
    displayName = cleaned ? cleaned : null;
  }

  // Obligations & Extensions
  const obligations = cleanStringList(src.obligations) ?? [];
  const extensions = normalizeExtensions(src.extensions);

  return {
    v,
    access: {
      mode: accessMode,
      allowList,
      allowPeerAgents,
    },
    knowledge: {
      mode: knowledgeMode,
      allowedDocIds,
      allowedSharedDocIds,
      allowedMountIds,
    },
    tools: {
      mode: toolsMode,
      allowedMcpIds,
      allowCompanion,
    },
    memory: {
      ownerDmPersistence,
      ownerDmSharing,
      groupPersistence,
      groupSharing,
    },
    behavior: {
      replyLang,
      allowedReplyLangs,
      displayName,
    },
    obligations,
    extensions,
  };
}

// -- Policy Lattice Evaluation (E = C meet F meet R) -------------------------

function checkRawLayerVersion(rawLayer, layerName, minVer) {
  if (!isPlainObject(rawLayer) || rawLayer.v === undefined || rawLayer.v === null) return null;
  const parsed = parsePolicyVersion(rawLayer.v);
  if (parsed === null || parsed < minVer) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.VERSION_DOWNGRADE,
      message: `Policy version downgrade or unrecognized version on ${layerName}: ${String(rawLayer.v)}`,
      details: { layer: layerName, version: rawLayer.v, minPolicyVersion: `scroll-policy/${minVer}` },
    };
  }
  return null;
}

export function evaluatePolicy({
  platformFloor = null,
  userRequest = null,
  ownerCeiling = null,
  supportedExtensions = [],
  supportedObligations = ['audit.policy_rev'],
  minPolicyVersion = SCROLL_POLICY_VERSION,
} = {}) {
  const minVer = parsePolicyVersion(minPolicyVersion) ?? 1;

  // 1. Version downgrade checks before normalization
  for (const [layer, name] of [
    [platformFloor, 'platformFloor'],
    [userRequest, 'userRequest'],
    [ownerCeiling, 'ownerCeiling'],
  ]) {
    const verErr = checkRawLayerVersion(layer, name, minVer);
    if (verErr) return verErr;
  }

  const F = normalizePolicyLayer(platformFloor, { strict: false });
  const R = normalizePolicyLayer(userRequest, { strict: false });
  const C = normalizePolicyLayer(ownerCeiling, { strict: false });

  // 2. Access axis: owner-only (0) < allowlist (1) < anyone (2)
  const accessMode = minByRank(
    [C.access.mode, F.access.mode, R.access.mode],
    ACCESS_RANK,
    ACCESS_BY_RANK,
    'owner-only',
  );
  const intersectedAllowList = intersectNonNullLists([
    C.access.allowList,
    F.access.allowList,
    R.access.allowList,
  ]) ?? [];
  const failClosedToOwnerOnly = accessMode === 'allowlist' && intersectedAllowList.length === 0;
  const effectiveAccessMode = failClosedToOwnerOnly ? 'owner-only' : accessMode;
  const allowPeerAgents = Boolean(C.access.allowPeerAgents)
    && Boolean(F.access.allowPeerAgents)
    && Boolean(R.access.allowPeerAgents);

  // 3. Knowledge axis: none (0) < restricted (1) < full (2)
  const knowledgeMode = minByRank(
    [C.knowledge.mode, F.knowledge.mode, R.knowledge.mode],
    TIER_RANK,
    TIER_BY_RANK,
    'none',
  );
  const rawDocs = intersectNonNullLists([C.knowledge.allowedDocIds, F.knowledge.allowedDocIds, R.knowledge.allowedDocIds]);
  const rawShared = intersectNonNullLists([C.knowledge.allowedSharedDocIds, F.knowledge.allowedSharedDocIds, R.knowledge.allowedSharedDocIds]);
  const rawMounts = intersectNonNullLists([C.knowledge.allowedMountIds, F.knowledge.allowedMountIds, R.knowledge.allowedMountIds]);

  const resolveScopedList = (mode, intersected) => {
    if (mode === 'none') return [];
    if (mode === 'restricted') return intersected ?? [];
    return intersected; // null when mode === 'full' and no layer narrowed it
  };

  const allowedDocIds = resolveScopedList(knowledgeMode, rawDocs);
  const allowedSharedDocIds = resolveScopedList(knowledgeMode, rawShared);
  const allowedMountIds = resolveScopedList(knowledgeMode, rawMounts);

  // 4. Tools axis: none (0) < restricted (1) < full (2)
  const toolsMode = minByRank(
    [C.tools.mode, F.tools.mode, R.tools.mode],
    TIER_RANK,
    TIER_BY_RANK,
    'none',
  );
  const rawMcps = intersectNonNullLists([C.tools.allowedMcpIds, F.tools.allowedMcpIds, R.tools.allowedMcpIds]);
  const allowedMcpIds = resolveScopedList(toolsMode, rawMcps);
  const allowCompanion = Boolean(C.tools.allowCompanion)
    && Boolean(F.tools.allowCompanion)
    && Boolean(R.tools.allowCompanion);

  // 5. Memory axis (groupSharing unconditionally 'isolated')
  const ownerDmPersistence = minByRank(
    [C.memory.ownerDmPersistence, F.memory.ownerDmPersistence, R.memory.ownerDmPersistence],
    PERSISTENCE_RANK,
    PERSISTENCE_BY_RANK,
    'none',
  );
  const ownerDmSharing = minByRank(
    [C.memory.ownerDmSharing, F.memory.ownerDmSharing, R.memory.ownerDmSharing],
    SHARING_RANK,
    SHARING_BY_RANK,
    'isolated',
  );
  const groupPersistence = minByRank(
    [C.memory.groupPersistence, F.memory.groupPersistence, R.memory.groupPersistence],
    PERSISTENCE_RANK,
    PERSISTENCE_BY_RANK,
    'none',
  );
  const groupSharing = 'isolated';

  // 6. Behavior axis: F.replyLang > R.replyLang (within C.allowedReplyLangs) > C.replyLang > null
  const cAllowedLangs = Array.isArray(C.behavior.allowedReplyLangs) && C.behavior.allowedReplyLangs.length > 0
    ? C.behavior.allowedReplyLangs
    : null;
  const fAllowedLangs = Array.isArray(F.behavior.allowedReplyLangs) && F.behavior.allowedReplyLangs.length > 0
    ? F.behavior.allowedReplyLangs
    : null;
  const effectiveAllowedLangs = intersectNonNullLists([cAllowedLangs, fAllowedLangs]);

  if (F.behavior.replyLang && cAllowedLangs && !cAllowedLangs.includes(F.behavior.replyLang)) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.CONFLICT,
      message: `platformFloor replyLang "${F.behavior.replyLang}" conflicts with ownerCeiling allowedReplyLangs`,
      details: {
        platformReplyLang: F.behavior.replyLang,
        ownerAllowedReplyLangs: cAllowedLangs,
      },
    };
  }

  let replyLang = null;
  if (F.behavior.replyLang) {
    replyLang = F.behavior.replyLang;
  } else if (R.behavior.replyLang && (!cAllowedLangs || cAllowedLangs.includes(R.behavior.replyLang))) {
    replyLang = R.behavior.replyLang;
  } else if (C.behavior.replyLang) {
    replyLang = C.behavior.replyLang;
  }

  const rawDisplayName = R.behavior.displayName ?? F.behavior.displayName ?? C.behavior.displayName ?? null;
  const displayName = rawDisplayName !== null ? (sanitizeDisplayName(rawDisplayName) || null) : null;

  // 7. Obligations: union O = O_F union O_C union O_R (fail-closed on unsupported)
  const obligationSet = new Set([...F.obligations, ...C.obligations, ...R.obligations]);
  const obligations = [...obligationSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const supportedObSet = new Set(Array.isArray(supportedObligations) ? supportedObligations.map(String) : []);
  const unsupportedObligations = obligations.filter((o) => !supportedObSet.has(o));
  if (unsupportedObligations.length > 0) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.UNSUPPORTED_CRITICAL,
      message: `Unsupported required policy obligations: ${unsupportedObligations.join(', ')}`,
      details: { unsupportedObligations },
    };
  }

  // 8. Extensions: crit=true unsupported -> fail-closed; crit=false unsupported -> ignored[]
  const supportedExtSet = new Set(Array.isArray(supportedExtensions) ? supportedExtensions.map(String) : []);
  const mergedExts = new Map();
  for (const layer of [C, F, R]) {
    for (const ext of layer.extensions) {
      const prev = mergedExts.get(ext.id);
      if (!prev) {
        mergedExts.set(ext.id, structuredClone(ext));
      } else {
        prev.crit = prev.crit || ext.crit;
        if (ext.params !== undefined) prev.params = structuredClone(ext.params);
      }
    }
  }

  const unsupportedExtensions = [];
  const ignored = [];
  const activeExtensions = [];
  for (const ext of [...mergedExts.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (supportedExtSet.has(ext.id)) {
      activeExtensions.push(ext);
    } else if (ext.crit) {
      unsupportedExtensions.push(ext.id);
    } else {
      ignored.push({ id: ext.id, reason: 'unsupported_advisory' });
    }
  }
  if (unsupportedExtensions.length > 0) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.UNSUPPORTED_CRITICAL,
      message: `Unsupported critical policy extensions: ${unsupportedExtensions.join(', ')}`,
      details: { unsupportedExtensions },
    };
  }

  const effective = {
    v: SCROLL_POLICY_VERSION,
    access: {
      mode: accessMode,
      effectiveAccessMode,
      failClosedToOwnerOnly,
      allowList: intersectedAllowList,
      allowPeerAgents,
    },
    knowledge: {
      mode: knowledgeMode,
      allowedDocIds,
      allowedSharedDocIds,
      allowedMountIds,
    },
    tools: {
      mode: toolsMode,
      allowedMcpIds,
      allowCompanion,
    },
    memory: {
      ownerDmPersistence,
      ownerDmSharing,
      groupPersistence,
      groupSharing,
    },
    behavior: {
      replyLang,
      allowedReplyLangs: effectiveAllowedLangs,
      displayName,
    },
    extensions: activeExtensions,
  };

  const floorHash = computePolicyHash(F);

  return {
    ok: true,
    effective,
    obligations,
    ignored,
    layers: { F, R, C },
    floorHash,
  };
}

// -- Host Transition Guard (`canTransitionFromHost`) -------------------------

function mergeUserRequestPatch(currentR, patch) {
  const p = isPlainObject(patch) ? patch : {};
  const next = structuredClone(currentR);

  if (p.v !== undefined) next.v = p.v;

  if (isPlainObject(p.access)) {
    if (p.access.mode !== undefined) next.access.mode = p.access.mode;
    if (p.access.allowList !== undefined) next.access.allowList = p.access.allowList;
    if (p.access.allowPeerAgents !== undefined) next.access.allowPeerAgents = p.access.allowPeerAgents;
  }
  if (isPlainObject(p.knowledge)) {
    if (p.knowledge.mode !== undefined) next.knowledge.mode = p.knowledge.mode;
    if (p.knowledge.allowedDocIds !== undefined) next.knowledge.allowedDocIds = p.knowledge.allowedDocIds;
    if (p.knowledge.allowedSharedDocIds !== undefined) next.knowledge.allowedSharedDocIds = p.knowledge.allowedSharedDocIds;
    if (p.knowledge.allowedMountIds !== undefined) next.knowledge.allowedMountIds = p.knowledge.allowedMountIds;
  }
  if (isPlainObject(p.tools)) {
    if (p.tools.mode !== undefined) next.tools.mode = p.tools.mode;
    if (p.tools.allowedMcpIds !== undefined) next.tools.allowedMcpIds = p.tools.allowedMcpIds;
    if (p.tools.allowCompanion !== undefined) next.tools.allowCompanion = p.tools.allowCompanion;
  }
  if (isPlainObject(p.memory)) {
    if (p.memory.ownerDmPersistence !== undefined) next.memory.ownerDmPersistence = p.memory.ownerDmPersistence;
    if (p.memory.ownerDmSharing !== undefined) next.memory.ownerDmSharing = p.memory.ownerDmSharing;
    if (p.memory.groupPersistence !== undefined) next.memory.groupPersistence = p.memory.groupPersistence;
    if (p.memory.groupSharing !== undefined) next.memory.groupSharing = p.memory.groupSharing;
  }
  if (isPlainObject(p.behavior)) {
    if (p.behavior.replyLang !== undefined) next.behavior.replyLang = p.behavior.replyLang;
    if (p.behavior.allowedReplyLangs !== undefined) next.behavior.allowedReplyLangs = p.behavior.allowedReplyLangs;
    if (p.behavior.displayName !== undefined) next.behavior.displayName = p.behavior.displayName;
  }
  if (p.obligations !== undefined) next.obligations = p.obligations;
  if (p.extensions !== undefined) next.extensions = p.extensions;

  return next;
}

function listWidened(prevList, nextList) {
  // prevList === null means unbounded; narrowing to an array is never widening
  if (prevList === null) return false;
  // prevList was bounded array, nextList became unbounded null -> widening!
  if (nextList === null) return true;
  const prevSet = new Set(prevList);
  return nextList.some((id) => !prevSet.has(id));
}

export function canTransitionFromHost({
  currentLayers = {},
  patchFromHost = {},
  supportedExtensions = [],
  supportedObligations = ['audit.policy_rev'],
  allowHostRestoreWithinCeiling = false,
  minPolicyVersion = SCROLL_POLICY_VERSION,
} = {}) {
  const rawF = currentLayers.F ?? currentLayers.platformFloor ?? null;
  const rawR = currentLayers.R ?? currentLayers.userRequest ?? null;
  const rawC = currentLayers.C ?? currentLayers.ownerCeiling ?? null;

  // Validate patch strictly for invalid version / language / access mode before merging
  if (isPlainObject(patchFromHost)) {
    const minVer = parsePolicyVersion(minPolicyVersion) ?? 1;
    const verErr = checkRawLayerVersion(patchFromHost, 'patchFromHost', minVer);
    if (verErr) return verErr;

    if (isPlainObject(patchFromHost.behavior)) {
      const pLang = patchFromHost.behavior.replyLang;
      if (pLang !== undefined && pLang !== null && !isSupportedLang(pLang)) {
        return {
          ok: false,
          code: POLICY_ERROR_CODES.INVALID_LANG,
          message: `Invalid replyLang in patchFromHost: ${String(pLang)}`,
          details: { field: 'behavior.replyLang', value: pLang },
        };
      }
      if (patchFromHost.behavior.allowedReplyLangs !== undefined && patchFromHost.behavior.allowedReplyLangs !== null) {
        if (!Array.isArray(patchFromHost.behavior.allowedReplyLangs)
          || patchFromHost.behavior.allowedReplyLangs.some((l) => !isSupportedLang(l))) {
          return {
            ok: false,
            code: POLICY_ERROR_CODES.INVALID_LANG,
            message: 'Invalid language entry in patchFromHost.behavior.allowedReplyLangs',
            details: { field: 'behavior.allowedReplyLangs' },
          };
        }
      }
    }

    if (isPlainObject(patchFromHost.access) && patchFromHost.access.mode !== undefined && patchFromHost.access.mode !== null) {
      if (typeof patchFromHost.access.mode !== 'string' || !Object.prototype.hasOwnProperty.call(ACCESS_RANK, patchFromHost.access.mode)) {
        return {
          ok: false,
          code: POLICY_ERROR_CODES.CONFLICT,
          message: `Invalid access.mode in patchFromHost: ${String(patchFromHost.access.mode)}`,
          details: { field: 'access.mode', value: patchFromHost.access.mode },
        };
      }
    }
  }

  const prev = evaluatePolicy({
    platformFloor: rawF,
    userRequest: rawR,
    ownerCeiling: rawC,
    supportedExtensions,
    supportedObligations,
    minPolicyVersion,
  });
  if (!prev.ok) return prev;

  // Check replyLang lock against floor and ceiling allow-list when host explicitly updates replyLang
  if (isPlainObject(patchFromHost?.behavior) && patchFromHost.behavior.replyLang !== undefined && patchFromHost.behavior.replyLang !== null) {
    const requestedLang = patchFromHost.behavior.replyLang;
    if (prev.layers.F.behavior.replyLang && prev.layers.F.behavior.replyLang !== requestedLang) {
      return {
        ok: false,
        code: POLICY_ERROR_CODES.CONFLICT,
        message: `replyLang is locked by platformFloor to "${prev.layers.F.behavior.replyLang}"`,
        details: { field: 'behavior.replyLang', lockedByFloor: prev.layers.F.behavior.replyLang, requested: requestedLang },
      };
    }
    const cAllowed = prev.layers.C.behavior.allowedReplyLangs;
    if (Array.isArray(cAllowed) && cAllowed.length > 0 && !cAllowed.includes(requestedLang)) {
      return {
        ok: false,
        code: POLICY_ERROR_CODES.CONFLICT,
        message: `replyLang "${requestedLang}" is outside ownerCeiling allowedReplyLangs`,
        details: { field: 'behavior.replyLang', ownerAllowedReplyLangs: cAllowed, requested: requestedLang },
      };
    }
  }

  const mergedR = mergeUserRequestPatch(prev.layers.R, patchFromHost);

  const next = evaluatePolicy({
    platformFloor: prev.layers.F,
    userRequest: mergedR,
    ownerCeiling: prev.layers.C,
    supportedExtensions,
    supportedObligations,
    minPolicyVersion,
  });
  if (!next.ok) return next;

  // Asymmetric narrowing check unless caller explicitly enables restore-within-ceiling
  if (!allowHostRestoreWithinCeiling) {
    const violations = [];
    const pe = prev.effective;
    const ne = next.effective;

    if (ACCESS_RANK[ne.access.mode] > ACCESS_RANK[pe.access.mode]) {
      violations.push({ field: 'access.mode', from: pe.access.mode, to: ne.access.mode });
    }
    if (ACCESS_RANK[ne.access.effectiveAccessMode] > ACCESS_RANK[pe.access.effectiveAccessMode]) {
      violations.push({
        field: 'access.effectiveAccessMode',
        from: pe.access.effectiveAccessMode,
        to: ne.access.effectiveAccessMode,
      });
    }

    // Adding new pubkeys/IDs to allowList is forbidden unless narrowing down from unrestricted `anyone`
    const wasUnboundedAnyone = pe.access.mode === 'anyone' && pe.access.allowList.length === 0;
    if (!wasUnboundedAnyone) {
      const prevAllowSet = new Set(pe.access.allowList);
      const added = ne.access.allowList.filter((id) => !prevAllowSet.has(id));
      if (added.length > 0) {
        violations.push({ field: 'access.allowList', added });
      }
    }

    if (ne.access.allowPeerAgents && !pe.access.allowPeerAgents) {
      violations.push({ field: 'access.allowPeerAgents', from: false, to: true });
    }

    if (TIER_RANK[ne.knowledge.mode] > TIER_RANK[pe.knowledge.mode]) {
      violations.push({ field: 'knowledge.mode', from: pe.knowledge.mode, to: ne.knowledge.mode });
    }
    if (listWidened(pe.knowledge.allowedDocIds, ne.knowledge.allowedDocIds)) {
      violations.push({ field: 'knowledge.allowedDocIds' });
    }
    if (listWidened(pe.knowledge.allowedSharedDocIds, ne.knowledge.allowedSharedDocIds)) {
      violations.push({ field: 'knowledge.allowedSharedDocIds' });
    }
    if (listWidened(pe.knowledge.allowedMountIds, ne.knowledge.allowedMountIds)) {
      violations.push({ field: 'knowledge.allowedMountIds' });
    }

    if (TIER_RANK[ne.tools.mode] > TIER_RANK[pe.tools.mode]) {
      violations.push({ field: 'tools.mode', from: pe.tools.mode, to: ne.tools.mode });
    }
    if (listWidened(pe.tools.allowedMcpIds, ne.tools.allowedMcpIds)) {
      violations.push({ field: 'tools.allowedMcpIds' });
    }
    if (ne.tools.allowCompanion && !pe.tools.allowCompanion) {
      violations.push({ field: 'tools.allowCompanion', from: false, to: true });
    }

    if (PERSISTENCE_RANK[ne.memory.ownerDmPersistence] > PERSISTENCE_RANK[pe.memory.ownerDmPersistence]) {
      violations.push({ field: 'memory.ownerDmPersistence', from: pe.memory.ownerDmPersistence, to: ne.memory.ownerDmPersistence });
    }
    if (SHARING_RANK[ne.memory.ownerDmSharing] > SHARING_RANK[pe.memory.ownerDmSharing]) {
      violations.push({ field: 'memory.ownerDmSharing', from: pe.memory.ownerDmSharing, to: ne.memory.ownerDmSharing });
    }
    if (PERSISTENCE_RANK[ne.memory.groupPersistence] > PERSISTENCE_RANK[pe.memory.groupPersistence]) {
      violations.push({ field: 'memory.groupPersistence', from: pe.memory.groupPersistence, to: ne.memory.groupPersistence });
    }

    if (violations.length > 0) {
      return {
        ok: false,
        code: POLICY_ERROR_CODES.WIDENING_FORBIDDEN,
        message: `Host policy transition attempted to widen permissions: ${violations.map((v) => v.field).join(', ')}`,
        details: { violations },
      };
    }
  }

  return {
    ok: true,
    layers: next.layers,
    effective: next.effective,
    obligations: next.obligations,
    ignored: next.ignored,
    floorHash: next.floorHash,
  };
}

// -- Workspace/Binding-Scoped HKDF Key & Signed Policy Receipts --------------

export function derivePolicyReceiptKey({ secret, platform, workspaceId, bindingId } = {}) {
  if (!secret || (typeof secret !== 'string' && !Buffer.isBuffer(secret))) {
    throw makePolicyError(POLICY_ERROR_CODES.RECEIPT_INVALID, 'derivePolicyReceiptKey: non-empty secret is required');
  }
  const p = String(platform || '').trim();
  const w = String(workspaceId || '').trim();
  const b = String(bindingId || '').trim();
  if (!p || !w || !b) {
    throw makePolicyError(
      POLICY_ERROR_CODES.RECEIPT_INVALID,
      'derivePolicyReceiptKey: platform, workspaceId, and bindingId are required',
    );
  }
  const ikm = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
  const salt = Buffer.from('scroll-policy/v1', 'utf8');
  const info = Buffer.from(`scroll-policy/v1/receipt|${p}|${w}|${b}`, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
}

export function signPolicyReceipt({
  secret,
  bindingId,
  platform,
  workspaceId,
  agentId,
  policyRev,
  floorHash,
  effective,
  obligations = [],
  ignored = [],
  iat = Math.floor(Date.now() / 1000),
} = {}) {
  const rev = Number(policyRev);
  if (!Number.isInteger(rev) || rev < 1) {
    throw makePolicyError(POLICY_ERROR_CODES.REV_CONFLICT, 'signPolicyReceipt: policyRev must be an integer >= 1');
  }
  const b = String(bindingId || '').trim();
  const p = String(platform || '').trim();
  const w = String(workspaceId || '').trim();
  const a = String(agentId || '').trim();
  if (!b || !p || !w || !a) {
    throw makePolicyError(
      POLICY_ERROR_CODES.RECEIPT_INVALID,
      'signPolicyReceipt: bindingId, platform, workspaceId, and agentId are required',
    );
  }

  const sortedObligations = cleanStringList(obligations) ?? [];
  const sortedIgnored = (Array.isArray(ignored) ? ignored : [])
    .filter((item) => isPlainObject(item) && typeof item.id === 'string' && item.id.trim())
    .map((item) => ({
      id: item.id.trim(),
      reason: String(item.reason || 'unsupported_advisory'),
    }))
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : (x.reason < y.reason ? -1 : x.reason > y.reason ? 1 : 0)));

  const body = {
    v: SCROLL_POLICY_VERSION,
    bindingId: b,
    platform: p,
    workspaceId: w,
    agentId: a,
    policyRev: rev,
    floorHash: String(floorHash || ''),
    effective: structuredClone(effective),
    obligations: sortedObligations,
    ignored: sortedIgnored,
    iat: Math.floor(Number(iat)),
  };

  const policyHash = computePolicyHash(body);
  const key = derivePolicyReceiptKey({ secret, platform: p, workspaceId: w, bindingId: b });
  const macHex = crypto
    .createHmac('sha256', key)
    .update(`scroll-policy/v1/receipt|${policyHash}`, 'utf8')
    .digest('hex');

  return {
    ...body,
    policyHash,
    mac: `sha256=${macHex}`,
  };
}

export function verifyPolicyReceipt({
  receipt,
  secret,
  expectedBindingId,
  expectedPlatform,
  expectedWorkspaceId,
  minRev = 1,
} = {}) {
  if (!isPlainObject(receipt)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'missing_or_invalid_receipt' };
  }
  if (receipt.v !== SCROLL_POLICY_VERSION) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.VERSION_DOWNGRADE,
      reason: `unsupported_receipt_version:${String(receipt.v ?? '')}`,
    };
  }
  if (!secret || (typeof secret !== 'string' && !Buffer.isBuffer(secret))) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'missing_secret' };
  }
  if (expectedBindingId !== undefined && expectedBindingId !== null && String(receipt.bindingId) !== String(expectedBindingId)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'binding_id_mismatch' };
  }
  if (expectedPlatform !== undefined && expectedPlatform !== null && String(receipt.platform) !== String(expectedPlatform)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'platform_mismatch' };
  }
  if (expectedWorkspaceId !== undefined && expectedWorkspaceId !== null && String(receipt.workspaceId) !== String(expectedWorkspaceId)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'workspace_id_mismatch' };
  }
  if (!Number.isInteger(receipt.policyRev) || receipt.policyRev < 1) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'invalid_policy_rev' };
  }
  if (receipt.policyRev < Number(minRev ?? 1)) {
    return {
      ok: false,
      code: POLICY_ERROR_CODES.REV_CONFLICT,
      reason: `policy_rev_below_min:${receipt.policyRev}<${Number(minRev ?? 1)}`,
    };
  }
  if (typeof receipt.policyHash !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.policyHash)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'invalid_policy_hash_format' };
  }
  if (typeof receipt.mac !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(receipt.mac)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'invalid_mac_format' };
  }

  const body = { ...receipt };
  delete body.policyHash;
  delete body.mac;

  const expectedHash = computePolicyHash(body);
  if (!timingSafeEqualUtf8(receipt.policyHash, expectedHash)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'policy_hash_mismatch' };
  }

  let key;
  try {
    key = derivePolicyReceiptKey({
      secret,
      platform: receipt.platform,
      workspaceId: receipt.workspaceId,
      bindingId: receipt.bindingId,
    });
  } catch {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'invalid_scope_fields' };
  }

  const expectedMac = `sha256=${crypto
    .createHmac('sha256', key)
    .update(`scroll-policy/v1/receipt|${expectedHash}`, 'utf8')
    .digest('hex')}`;

  if (!timingSafeEqualUtf8(receipt.mac, expectedMac)) {
    return { ok: false, code: POLICY_ERROR_CODES.RECEIPT_INVALID, reason: 'mac_mismatch' };
  }

  return { ok: true };
}
