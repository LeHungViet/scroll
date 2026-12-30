// SCROLL 2.34 -- `scroll-bi/2` Unicode Blind Indexing & Salted Tombstone HMAC Kernel.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O, pure Node >= 20.
//
// Fixes the Hangul NFD decomposition defect of `scroll-bi/1` by unifying with `job-i18n.js`:
// - Normalizes to NFC first so Korean Hangul syllables, Japanese dakuten/handakuten,
//   Chinese Han, and Thai combining marks remain intact (never shattered into Jamo).
// - Applies Latin-only diacritic folding so Vietnamese/French/German/Spanish terms emit
//   both exact NFC tokens and diacritic-folded tokens plus 2-word phrase bigrams.
// - Strips common trailing Korean/Japanese particles on >=3-char stems to improve recall.
// - Provides salted HMAC-SHA256 tombstones (`scroll-tombstone/v2`) to prevent offline
//   dictionary attacks against low-entropy values.
import crypto from 'node:crypto';
import { foldUnicodeText, normalizeScrollLocale, tokenizeUnicode } from './job-i18n.js';

export const BLIND_INDEX_VERSION_V2 = 'scroll-bi/2';
export const TOMBSTONE_HMAC_VERSION_V2 = 'scroll-tombstone/v2';

export const BLIND_TOKEN_KINDS = Object.freeze({
  EXACT: 'exact',
  FOLD: 'fold',
  BIGRAM: 'bigram',
  STEM: 'stem',
  ENTITY: 'entity',
});

const WORD_LIKE_RE = /[\p{L}\p{N}]/u;
const HANGUL_RUN_RE = /^\p{Script=Hangul}+$/u;
const LATIN_WITH_DIACRITIC_RE = /\p{Script=Latin}/u;

// Common Korean postpositions (josa) stripped only when remaining stem has >= 2 Hangul syllables.
const KO_PARTICLES = Object.freeze([
  '\uC740', // eun
  '\uB294', // neun
  '\uC774', // i
  '\uAC00', // ga
  '\uC744', // eul
  '\uB97C', // reul
  '\uC758', // ui
  '\uC5D0', // e
  '\uC5D0\uC11C', // eseo
  '\uC73C\uB85C', // euro
  '\uB85C', // ro
  '\uACFC', // gwa
  '\uC640', // wa
  '\uB3C4', // do
  '\uB9CC', // man
  '\uAE4C\uC9C0', // kkaji
  '\uBD80\uD130', // buteo
]);

function toKeyBuffer(rawKey, errCode) {
  const buf = Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(String(rawKey ?? ''), 'utf8');
  if (buf.length < 16) {
    const err = new Error(errCode);
    err.code = errCode;
    throw err;
  }
  return buf;
}

function extractExactNfcWords(text, locale) {
  const clean = String(text ?? '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .normalize('NFC')
    .toLowerCase()
    .trim();
  if (!clean) return [];
  const out = [];
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    let seg;
    try {
      seg = new Intl.Segmenter(normalizeScrollLocale(locale, 'en'), { granularity: 'word' });
    } catch {
      seg = new Intl.Segmenter('en', { granularity: 'word' });
    }
    for (const part of seg.segment(clean)) {
      if (part.isWordLike || WORD_LIKE_RE.test(part.segment)) {
        const w = part.segment.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '').replace(/^[_-]+|[_-]+$/g, '');
        if (w && WORD_LIKE_RE.test(w)) out.push(w);
      }
    }
  } else {
    const m = clean.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (m) out.push(...m);
  }
  return out;
}

function stripKoreanParticle(token) {
  if (!HANGUL_RUN_RE.test(token)) return null;
  const chars = Array.from(token);
  if (chars.length < 3) return null;
  // Try longest particles first (2-char before 1-char).
  for (const suffix of KO_PARTICLES) {
    if (token.endsWith(suffix)) {
      const stem = token.slice(0, token.length - suffix.length);
      if (Array.from(stem).length >= 2) return stem;
    }
  }
  return null;
}

/**
 * Produces typed Unicode-safe tokens for `scroll-bi/2`:
 * - Keeps Hangul syllables, CJK, Kana, Thai intact in NFC (never shatters Hangul via NFD).
 * - Emits exact NFC tokens + Latin diacritic-folded tokens + 2-word phrase bigrams + Korean stems.
 */
export function tokenizeForBlindIndexV2(text, {
  locale = 'en',
  maxTokens = 64,
  minLen = 2,
  includeExact = true,
  includeBigrams = true,
  entityKeys = [],
} = {}) {
  const cap = Math.max(1, Math.min(256, Math.floor(Number(maxTokens || 64))));
  const minL = Math.max(1, Math.floor(Number(minLen || 2)));
  const normLocale = normalizeScrollLocale(locale, 'en');
  const out = [];
  const seen = new Set();

  const push = (kind, rawTok) => {
    if (!rawTok || out.length >= cap) return;
    const tok = String(rawTok).normalize('NFC').trim();
    if (!tok || Array.from(tok).length < minL) return;
    const key = `${kind}:${tok}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, token: tok });
  };

  // 0. Optional structured entity identifiers (highest precision).
  if (Array.isArray(entityKeys)) {
    for (const ek of entityKeys) {
      const foldedEntity = foldUnicodeText(ek);
      if (foldedEntity) push(BLIND_TOKEN_KINDS.ENTITY, foldedEntity);
    }
  }

  // 1. Exact NFC words (preserves Vietnamese tone/diacritics & intact Hangul/CJK/Thai).
  const exactWords = extractExactNfcWords(text, normLocale);
  if (includeExact) {
    for (const w of exactWords) {
      if (out.length >= cap) break;
      push(BLIND_TOKEN_KINDS.EXACT, w);
      const koStem = stripKoreanParticle(w);
      if (koStem) {
        push(BLIND_TOKEN_KINDS.FOLD, koStem);
        push(BLIND_TOKEN_KINDS.STEM, koStem);
      }
    }
  }

  // 2. Folded Unicode tokens via `tokenizeUnicode` (Latin-only fold + CJK/Hangul bigrams).
  // Always emit into `fold` namespace so bare queries match diacritic-folded Latin and stripped Korean stems!
  const foldedTokens = tokenizeUnicode(text, normLocale, {
    includeBigrams,
    maxTokens: cap * 2,
  });
  for (const ft of foldedTokens) {
    if (out.length >= cap) break;
    push(BLIND_TOKEN_KINDS.FOLD, ft);
    const koStem = stripKoreanParticle(ft);
    if (koStem) {
      push(BLIND_TOKEN_KINDS.FOLD, koStem);
      push(BLIND_TOKEN_KINDS.STEM, koStem);
    }
  }

  // 3. Adjacent 2-word folded phrase bigrams (e.g. Vietnamese "hoan_tien", English "refund_policy").
  if (includeBigrams && exactWords.length >= 2) {
    const foldedSeq = exactWords.map((w) => foldUnicodeText(w)).filter((w) => w && Array.from(w).length >= 1);
    for (let i = 0; i < foldedSeq.length - 1 && out.length < cap; i++) {
      const pair = `${foldedSeq[i]}_${foldedSeq[i + 1]}`;
      if (Array.from(pair).length >= minL + 2) {
        push(BLIND_TOKEN_KINDS.BIGRAM, pair);
      }
    }
  }

  return out;
}

/**
 * Computes workspace-scoped HMAC-SHA256 blind-index tokens using `scroll-bi/2`.
 * Never stores plaintext terms; domain-separates by version, workspace scope, and token kind.
 */
export function computeBlindIndexTokensV2(hmacKey, text, {
  workspaceScope = 'global',
  locale = 'en',
  maxTokens = 64,
  minLen = 2,
  hexBytes = 16,
  includeExact = true,
  includeBigrams = true,
  entityKeys = [],
  typed = false,
} = {}) {
  const keyBuf = toKeyBuffer(hmacKey, 'ERR_BLIND_INDEX_KEY_TOO_SHORT');
  const scopeTag = String(workspaceScope || 'global').trim() || 'global';
  const hexLen = Math.max(16, Math.min(64, Math.floor(Number(hexBytes || 16)) * 2));
  const rawTokens = tokenizeForBlindIndexV2(text, {
    locale,
    maxTokens,
    minLen,
    includeExact,
    includeBigrams,
    entityKeys,
  });

  const mapped = rawTokens.map(({ kind, token }) => {
    const payload = `${BLIND_INDEX_VERSION_V2}:${scopeTag}:${kind}:${token}`;
    const tokenHash = crypto
      .createHmac('sha256', keyBuf)
      .update(payload, 'utf8')
      .digest('hex')
      .slice(0, hexLen);
    return { kind, tokenHash };
  });

  if (typed) {
    const uniq = new Map();
    for (const item of mapped) {
      const k = `${item.kind}:${item.tokenHash}`;
      if (!uniq.has(k)) uniq.set(k, item);
    }
    return [...uniq.values()].sort((a, b) =>
      a.tokenHash.localeCompare(b.tokenHash) || a.kind.localeCompare(b.kind),
    );
  }

  return [...new Set(mapped.map((m) => m.tokenHash))].sort();
}

/**
 * Computes a salted HMAC-SHA256 tombstone digest (`scroll-tombstone/v2`).
 * Prevents offline dictionary attacks against low-entropy forgotten values.
 */
export function computeSaltedTombstoneHmac(saltKey, tier, canonicalInput, { hexBytes = 32 } = {}) {
  const keyBuf = toKeyBuffer(saltKey, 'ERR_TOMBSTONE_SALT_TOO_SHORT');
  const normTier = String(tier || '').trim().toLowerCase();
  if (!normTier) {
    const err = new Error('ERR_TOMBSTONE_TIER_REQUIRED');
    err.code = 'ERR_TOMBSTONE_TIER_REQUIRED';
    throw err;
  }
  const normInput = foldUnicodeText(String(canonicalInput ?? ''));
  if (!normInput) {
    const err = new Error('ERR_TOMBSTONE_INPUT_EMPTY');
    err.code = 'ERR_TOMBSTONE_INPUT_EMPTY';
    throw err;
  }
  const hexLen = Math.max(16, Math.min(64, Math.floor(Number(hexBytes || 32)) * 2));
  return crypto
    .createHmac('sha256', keyBuf)
    .update(`${TOMBSTONE_HMAC_VERSION_V2}:${normTier}:${normInput}`, 'utf8')
    .digest('hex')
    .slice(0, hexLen);
}
