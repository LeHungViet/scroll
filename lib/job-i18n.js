// SCROLL 2.27 -- 10-Language Durable Job i18n & Unicode Tokenization Kernel.
// Zero external dependencies, ZERO filesystem/OS/network I/O, pure ASCII source (Node >= 20).
//
// Tier-1 Core UI & Server locales: en, vi, ko, id
// Tier-2 Built-in lens locales:     ja, zh, th, fr, de, es
// Tier-3 Extensible:               any valid BCP-47 tag with dynamic catalog/localePack + safe 'en' fallback.

export const CORE_UI_LOCALES = Object.freeze(['en', 'vi', 'ko', 'id']);

/** Languages with built-in catalogs and cue patterns. Hosts load their own list (`defineSupportedLocales`). */
export const BUILTIN_SUPPORTED_LOCALES = Object.freeze([
  'en',
  'vi',
  'ko',
  'id',
  'ja',
  'zh',
  'th',
  'fr',
  'de',
  'es',
]);

/** @deprecated SCROLL 2.32 -- product-named alias of `CORE_UI_LOCALES`; removed in 2.33.0. */
export const W24_CORE_UI_LOCALES = CORE_UI_LOCALES;
/** @deprecated SCROLL 2.32 -- product-named alias of `BUILTIN_SUPPORTED_LOCALES`; removed in 2.33.0. */
export const W24_SUPPORTED_LOCALES = BUILTIN_SUPPORTED_LOCALES;

const SUPPORTED_LOCALE_SET = new Set(BUILTIN_SUPPORTED_LOCALES);
const PRIMARY_LOCALE_RE = /^[a-z]{2,3}$/;
const LATIN_RUN_RE = /\p{Script=Latin}+/gu;
const WORD_LIKE_RE = /[\p{L}\p{N}]/u;
const CJK_OR_HANGUL_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const SEGMENTER_CACHE = new Map();

function getWordSegmenter(locale) {
  const key = normalizeScrollLocale(locale, 'en');
  if (SEGMENTER_CACHE.has(key)) return SEGMENTER_CACHE.get(key);
  let seg = null;
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      seg = new Intl.Segmenter(key, { granularity: 'word' });
    } catch {
      try {
        seg = new Intl.Segmenter('en', { granularity: 'word' });
      } catch {
        seg = null;
      }
    }
  }
  SEGMENTER_CACHE.set(key, seg);
  return seg;
}

/**
 * Normalizes BCP-47 locale tags to lowercase primary language tags
 * (e.g. 'vi-VN' -> 'vi', 'zh-Hant-TW' -> 'zh', 'en_US' -> 'en', legacy 'in-ID' -> 'id').
 * Supports Tier-3 extensible BCP-47 primary tags (e.g. 'pt-BR' -> 'pt') while falling back
 * safely to `fallback` on empty or invalid values.
 */
export function normalizeScrollLocale(raw, fallback = 'en') {
  const fb = typeof fallback === 'string' && PRIMARY_LOCALE_RE.test(fallback.trim().toLowerCase())
    ? fallback.trim().toLowerCase()
    : 'en';
  if (raw === null || raw === undefined) return fb;
  const cleaned = String(raw).trim().replace(/_/g, '-').toLowerCase();
  if (!cleaned) return fb;
  const primary = cleaned.split('-')[0];
  if (primary === 'in') return 'id';
  if (primary === 'iw') return 'he';
  if (primary === 'jp') return 'ja';
  if (primary === 'kr') return 'ko';
  if (primary === 'cn') return 'zh';
  if (SUPPORTED_LOCALE_SET.has(primary)) return primary;
  if (PRIMARY_LOCALE_RE.test(primary)) return primary;
  return fb;
}

/**
 * SCROLL 2.32 -- a host loads its own language list instead of relying on a product's constant.
 * Normalizes BCP-47 tags to primary language tags, drops duplicates, keeps order, and always keeps
 * `en` as the fallback. Throws `TypeError` on an empty or invalid list (fail closed).
 */
export function defineSupportedLocales(list) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new TypeError('defineSupportedLocales: expected a non-empty list of BCP-47 language tags');
  }
  const out = [];
  for (const raw of list) {
    const cleaned = typeof raw === 'string' ? raw.trim().replace(/_/g, '-').toLowerCase() : '';
    const primary = cleaned.split('-')[0];
    if (!PRIMARY_LOCALE_RE.test(primary)) {
      throw new TypeError(`defineSupportedLocales: "${String(raw)}" is not a BCP-47 language tag`);
    }
    const norm = normalizeScrollLocale(primary, 'en');
    if (!out.includes(norm)) out.push(norm);
  }
  if (!out.includes('en')) out.push('en');
  return Object.freeze(out);
}

/**
 * Unicode-safe text folding for matching across all 10 built-in languages:
 * - Normalizes curly apostrophes and NFC first so Korean Hangul syllables, Japanese dakuten,
 *   Chinese Han, and Thai combining vowels stay intact (never shattered into Jamo).
 * - Folds diacritics strictly on Latin runs (Vietnamese, French, German, Spanish, etc.).
 */
export function foldUnicodeText(str) {
  return String(str ?? '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .normalize('NFC')
    .replace(LATIN_RUN_RE, (seg) =>
      seg
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\u0110\u0111]/g, 'd'),
    )
    .toLowerCase()
    .trim();
}

/**
 * Unicode word tokenizer powered by built-in `Intl.Segmenter` (Node >= 20, zero dependencies).
 * Preserves Korean Hangul, Japanese Kana/Kanji, Chinese Han, Thai script, and Latin words,
 * emitting CJK/Hangul 2-char bigrams for resilient lexical matching across particles/compounds.
 */
export function tokenizeUnicode(text, locale = 'en', { includeBigrams = true, maxTokens = 256 } = {}) {
  const folded = foldUnicodeText(text);
  if (!folded) return [];
  const cap = Math.max(1, Math.min(1024, Math.floor(Number(maxTokens || 256))));
  const out = [];
  const seen = new Set();

  const pushTok = (rawTok) => {
    if (!rawTok || out.length >= cap) return;
    const tok = rawTok.trim();
    if (!tok || !WORD_LIKE_RE.test(tok)) return;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  };

  const seg = getWordSegmenter(locale);
  const rawSegments = [];
  if (seg) {
    for (const part of seg.segment(folded)) {
      if (part.isWordLike || WORD_LIKE_RE.test(part.segment)) {
        rawSegments.push(part.segment);
      }
    }
  } else {
    const matches = folded.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (matches) rawSegments.push(...matches);
  }

  for (const piece of rawSegments) {
    if (out.length >= cap) break;
    const cleaned = piece.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '').replace(/^[_-]+|[_-]+$/g, '');
    if (!cleaned || !WORD_LIKE_RE.test(cleaned)) continue;
    pushTok(cleaned);
    if (includeBigrams && CJK_OR_HANGUL_RE.test(cleaned)) {
      const chars = Array.from(cleaned);
      if (chars.length >= 3) {
        for (let i = 0; i <= chars.length - 2 && out.length < cap; i++) {
          pushTok(chars[i] + chars[i + 1]);
        }
      }
    }
  }
  return out;
}

export const DEFAULT_JOB_I18N_CATALOG = Object.freeze({
  en: Object.freeze({
    job_waiting_owner_neutral: 'This task is awaiting administrator authorization for the next step and will resume automatically.',
    job_digest_header: 'Active long-running tasks digest ({count}):',
    job_digest_line: '{index}. {goal} -- Day {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: 'monitoring',
    job_milestone_awaiting_auth: 'awaiting administrator authorization',
    job_status_running: 'Running',
    job_status_waiting_requester: 'Waiting for requester input',
    job_status_waiting_owner: 'Waiting for administrator approval',
    job_status_paused: 'Paused',
    job_status_completed: 'Completed',
    job_status_failed: 'Failed',
    job_status_cancelled: 'Cancelled',
  }),
  vi: Object.freeze({
    job_waiting_owner_neutral: 'T\u00e1c v\u1ee5 n\u00e0y \u0111ang ch\u1edd qu\u1ea3n tr\u1ecb vi\u00ean ph\u00ea duy\u1ec7t b\u01b0\u1edbc ti\u1ebfp theo v\u00e0 s\u1ebd t\u1ef1 \u0111\u1ed9ng ti\u1ebfp t\u1ee5c.',
    job_digest_header: 'T\u00f3m t\u1eaft c\u00e1c t\u00e1c v\u1ee5 d\u00e0i h\u1ea1n \u0111ang ho\u1ea1t \u0111\u1ed9ng ({count}):',
    job_digest_line: '{index}. {goal} -- Ng\u00e0y {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: '\u0111ang theo d\u00f5i',
    job_milestone_awaiting_auth: '\u0111ang ch\u1edd qu\u1ea3n tr\u1ecb vi\u00ean ph\u00ea duy\u1ec7t',
    job_status_running: '\u0110ang ch\u1ea1y',
    job_status_waiting_requester: '\u0110ang ch\u1edd ng\u01b0\u1eddi y\u00eau c\u1ea7u ph\u1ea3n h\u1ed3i',
    job_status_waiting_owner: '\u0110ang ch\u1edd qu\u1ea3n tr\u1ecb vi\u00ean ph\u00ea duy\u1ec7t',
    job_status_paused: '\u0110ang t\u1ea1m d\u1eebng',
    job_status_completed: '\u0110\u00e3 ho\u00e0n th\u00e0nh',
    job_status_failed: 'Th\u1ea5t b\u1ea1i',
    job_status_cancelled: '\u0110\u00e3 h\u1ee7y',
  }),
  ko: Object.freeze({
    job_waiting_owner_neutral: '\uc774 \uc791\uc5c5\uc740 \ub2e4\uc74c \ub2e8\uacc4\uc5d0 \ub300\ud55c \uad00\ub9ac\uc790 \uc2b9\uc778\uc744 \uae30\ub2e4\ub9ac\uace0 \uc788\uc73c\uba70 \uc2b9\uc778 \ud6c4 \uc790\ub3d9\uc73c\ub85c \uc7ac\uac1c\ub429\ub2c8\ub2e4.',
    job_digest_header: '\uc9c4\ud589 \uc911\uc778 \uc7a5\uae30 \uc791\uc5c5 \uc694\uc57d ({count}):',
    job_digest_line: '{index}. {goal} -- {day}/{horizonDays}\uc77c\ucc28 ({milestone})',
    job_milestone_monitoring: '\ubaa8\ub2c8\ud130\ub9c1 \uc911',
    job_milestone_awaiting_auth: '\uad00\ub9ac\uc790 \uc2b9\uc778 \ub300\uae30 \uc911',
    job_status_running: '\uc2e4\ud589 \uc911',
    job_status_waiting_requester: '\uc694\uccad\uc790 \uc751\ub2f5 \ub300\uae30 \uc911',
    job_status_waiting_owner: '\uad00\ub9ac\uc790 \uc2b9\uc778 \ub300\uae30 \uc911',
    job_status_paused: '\uc77c\uc2dc \uc911\uc9c0\ub428',
    job_status_completed: '\uc644\ub8cc\ub428',
    job_status_failed: '\uc2e4\ud328\ud568',
    job_status_cancelled: '\ucde8\uc18c\ub428',
  }),
  id: Object.freeze({
    job_waiting_owner_neutral: 'Tugas ini sedang menunggu persetujuan administrator untuk langkah berikutnya dan akan dilanjutkan secara otomatis.',
    job_digest_header: 'Ringkasan tugas jangka panjang yang aktif ({count}):',
    job_digest_line: '{index}. {goal} -- Hari {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: 'sedang memantau',
    job_milestone_awaiting_auth: 'menunggu persetujuan administrator',
    job_status_running: 'Sedang berjalan',
    job_status_waiting_requester: 'Menunggu tanggapan pemohon',
    job_status_waiting_owner: 'Menunggu persetujuan administrator',
    job_status_paused: 'Dijeda',
    job_status_completed: 'Selesai',
    job_status_failed: 'Gagal',
    job_status_cancelled: 'Dibatalkan',
  }),
  ja: Object.freeze({
    job_waiting_owner_neutral: '\u3053\u306e\u30bf\u30b9\u30af\u306f\u6b21\u306e\u30b9\u30c6\u30c3\u30d7\u306e\u7ba1\u7406\u8005\u627f\u8a8d\u5f85\u3061\u3067\u3042\u308a\u3001\u627f\u8a8d\u5f8c\u306b\u81ea\u52d5\u7684\u306b\u518d\u958b\u3055\u308c\u307e\u3059\u3002',
    job_digest_header: '\u9032\u884c\u4e2d\u306e\u9577\u671f\u30bf\u30b9\u30af\u6982\u8981 ({count}):',
    job_digest_line: '{index}. {goal} -- {day}/{horizonDays}\u65e5\u76ee ({milestone})',
    job_milestone_monitoring: '\u76e3\u8996\u4e2d',
    job_milestone_awaiting_auth: '\u7ba1\u7406\u8005\u627f\u8a8d\u5f85\u3061',
    job_status_running: '\u5b9f\u884c\u4e2d',
    job_status_waiting_requester: '\u4f9d\u983c\u8005\u306e\u56de\u7b54\u5f85\u3061',
    job_status_waiting_owner: '\u7ba1\u7406\u8005\u627f\u8a8d\u5f85\u3061',
    job_status_paused: '\u4e00\u6642\u505c\u6b62\u4e2d',
    job_status_completed: '\u5b8c\u4e86',
    job_status_failed: '\u5931\u6557',
    job_status_cancelled: '\u30ad\u30e3\u30f3\u30bb\u30eb\u6e08\u307f',
  }),
  zh: Object.freeze({
    job_waiting_owner_neutral: '\u6b64\u4efb\u52a1\u6b63\u5728\u7b49\u5f85\u7ba1\u7406\u5458\u6279\u51c6\u4e0b\u4e00\u6b65\u64cd\u4f5c\uff0c\u6279\u51c6\u540e\u5c06\u81ea\u52a8\u7ee7\u7eed\u6267\u884c\u3002',
    job_digest_header: '\u8fdb\u884c\u4e2d\u7684\u957f\u671f\u4efb\u52a1\u6458\u8981 ({count})\uff1a',
    job_digest_line: '{index}. {goal} -- \u7b2c {day}/{horizonDays} \u5929 ({milestone})',
    job_milestone_monitoring: '\u6301\u7eed\u76d1\u63a7\u4e2d',
    job_milestone_awaiting_auth: '\u7b49\u5f85\u7ba1\u7406\u5458\u6388\u6743',
    job_status_running: '\u8fd0\u884c\u4e2d',
    job_status_waiting_requester: '\u7b49\u5f85\u53d1\u8d77\u4eba\u56de\u590d',
    job_status_waiting_owner: '\u7b49\u5f85\u7ba1\u7406\u5458\u6279\u51c6',
    job_status_paused: '\u5df2\u6682\u505c',
    job_status_completed: '\u5df2\u5b8c\u6210',
    job_status_failed: '\u5df2\u5931\u8d25',
    job_status_cancelled: '\u5df2\u53d6\u6d88',
  }),
  th: Object.freeze({
    job_waiting_owner_neutral: '\u0e07\u0e32\u0e19\u0e19\u0e35\u0e49\u0e01\u0e33\u0e25\u0e31\u0e07\u0e23\u0e2d\u0e01\u0e32\u0e23\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e08\u0e32\u0e01\u0e1c\u0e39\u0e49\u0e14\u0e39\u0e41\u0e25\u0e23\u0e30\u0e1a\u0e1a\u0e2a\u0e33\u0e2b\u0e23\u0e31\u0e1a\u0e02\u0e31\u0e49\u0e19\u0e15\u0e2d\u0e19\u0e16\u0e31\u0e14\u0e44\u0e1b \u0e41\u0e25\u0e30\u0e08\u0e30\u0e14\u0e33\u0e40\u0e19\u0e34\u0e19\u0e01\u0e32\u0e23\u0e15\u0e48\u0e2d\u0e42\u0e14\u0e22\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34',
    job_digest_header: '\u0e2a\u0e23\u0e38\u0e1b\u0e07\u0e32\u0e19\u0e23\u0e30\u0e22\u0e30\u0e22\u0e32\u0e27\u0e17\u0e35\u0e48\u0e01\u0e33\u0e25\u0e31\u0e07\u0e14\u0e33\u0e40\u0e19\u0e34\u0e19\u0e01\u0e32\u0e23 ({count}):',
    job_digest_line: '{index}. {goal} -- \u0e27\u0e31\u0e19\u0e17\u0e35\u0e48 {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: '\u0e01\u0e33\u0e25\u0e31\u0e07\u0e15\u0e34\u0e14\u0e15\u0e32\u0e21',
    job_milestone_awaiting_auth: '\u0e23\u0e2d\u0e01\u0e32\u0e23\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e08\u0e32\u0e01\u0e1c\u0e39\u0e49\u0e14\u0e39\u0e41\u0e25\u0e23\u0e30\u0e1a\u0e1a',
    job_status_running: '\u0e01\u0e33\u0e25\u0e31\u0e07\u0e17\u0e33\u0e07\u0e32\u0e19',
    job_status_waiting_requester: '\u0e23\u0e2d\u0e04\u0e33\u0e15\u0e2d\u0e1a\u0e08\u0e32\u0e01\u0e1c\u0e39\u0e49\u0e23\u0e49\u0e2d\u0e07\u0e02\u0e2d',
    job_status_waiting_owner: '\u0e23\u0e2d\u0e01\u0e32\u0e23\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e08\u0e32\u0e01\u0e1c\u0e39\u0e49\u0e14\u0e39\u0e41\u0e25\u0e23\u0e30\u0e1a\u0e1a',
    job_status_paused: '\u0e2b\u0e22\u0e38\u0e14\u0e0a\u0e31\u0e48\u0e27\u0e04\u0e23\u0e32\u0e27',
    job_status_completed: '\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e2a\u0e21\u0e1a\u0e39\u0e23\u0e13\u0e4c',
    job_status_failed: '\u0e25\u0e49\u0e21\u0e40\u0e2b\u0e25\u0e27',
    job_status_cancelled: '\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01\u0e41\u0e25\u0e49\u0e27',
  }),
  fr: Object.freeze({
    job_waiting_owner_neutral: 'Cette t\u00e2che attend l\'autorisation de l\'administrateur pour l\'\u00e9tape suivante et reprendra automatiquement.',
    job_digest_header: 'R\u00e9sum\u00e9 des t\u00e2ches longues actives ({count}) :',
    job_digest_line: '{index}. {goal} -- Jour {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: 'en cours de suivi',
    job_milestone_awaiting_auth: 'en attente d\'autorisation administrateur',
    job_status_running: 'En cours',
    job_status_waiting_requester: 'En attente du demandeur',
    job_status_waiting_owner: 'En attente d\'approbation administrateur',
    job_status_paused: 'En pause',
    job_status_completed: 'Termin\u00e9',
    job_status_failed: '\u00c9chec',
    job_status_cancelled: 'Annul\u00e9',
  }),
  de: Object.freeze({
    job_waiting_owner_neutral: 'Diese Aufgabe wartet auf die Freigabe durch einen Administrator f\u00fcr den n\u00e4chsten Schritt und wird automatisch fortgesetzt.',
    job_digest_header: '\u00dcbersicht aktiver Langzeitaufgaben ({count}):',
    job_digest_line: '{index}. {goal} -- Tag {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: 'wird \u00fcberwacht',
    job_milestone_awaiting_auth: 'wartet auf Administratorfreigabe',
    job_status_running: 'L\u00e4uft',
    job_status_waiting_requester: 'Wartet auf R\u00fcckmeldung des Anfragenden',
    job_status_waiting_owner: 'Wartet auf Administratorfreigabe',
    job_status_paused: 'Pausiert',
    job_status_completed: 'Abgeschlossen',
    job_status_failed: 'Fehlgeschlagen',
    job_status_cancelled: 'Abgebrochen',
  }),
  es: Object.freeze({
    job_waiting_owner_neutral: 'Esta tarea est\u00e1 esperando la autorizaci\u00f3n del administrador para el siguiente paso y se reanudar\u00e1 autom\u00e1ticamente.',
    job_digest_header: 'Resumen de tareas prolongadas activas ({count}):',
    job_digest_line: '{index}. {goal} -- D\u00eda {day}/{horizonDays} ({milestone})',
    job_milestone_monitoring: 'en seguimiento',
    job_milestone_awaiting_auth: 'esperando autorizaci\u00f3n del administrador',
    job_status_running: 'En ejecuci\u00f3n',
    job_status_waiting_requester: 'Esperando respuesta del solicitante',
    job_status_waiting_owner: 'Esperando aprobaci\u00f3n del administrador',
    job_status_paused: 'En pausa',
    job_status_completed: 'Completada',
    job_status_failed: 'Fallida',
    job_status_cancelled: 'Cancelada',
  }),
});

export const HANDOFF_DONE_CUES_BY_LOCALE = Object.freeze({
  en: Object.freeze([
    /\b(?:done|paid|verified|completed|approved|confirmed|submitted|finished|all\s+set)\b/i,
  ]),
  vi: Object.freeze([
    /\b(?:xong|da\s+xong|da\s+thanh\s+toan|da\s+duyet|ok\s+roi|hoan\s+tat|da\s+xac\s+nhan|da\s+gui)\b/i,
  ]),
  ko: Object.freeze([
    /(?:\uc644\ub8cc|\ub05d\ub0ac|\ub05d\ub0c8|\ub2e4\s*\ud588|\uc2b9\uc778|\ud655\uc778\ud588|\ud655\uc778\s*\uc644\ub8cc|\uacb0\uc81c\s*\uc644\ub8cc|\uacb0\uc81c\ud588|\uc81c\ucd9c\ud588|\uc81c\ucd9c\s*\uc644\ub8cc|\ucc98\ub9ac\ud588|\ucc98\ub9ac\s*\uc644\ub8cc|\ub410\uc2b5\ub2c8\ub2e4|\ub410\uc5b4\uc694|\ub418\uc5c8\uc2b5\ub2c8\ub2e4|\uc900\ube44\ub410)/,
  ]),
  id: Object.freeze([
    /\b(?:selesai|sudah\s+selesai|sudah\s+dibayar|sudah\s+bayar|sudah\s+disetujui|disetujui|sudah\s+dikonfirmasi|dikonfirmasi|sudah\s+dikirim|beres|sudah\s+beres|sudah\s+oke|sudah\s+ok)\b/i,
  ]),
  ja: Object.freeze([
    /(?:\u5b8c\u4e86|\u7d42\u308f\u308a\u307e\u3057\u305f|\u7d42\u308f\u308a|\u6e08\u307f|\u6e08\u307e\u305b|\u627f\u8a8d|\u78ba\u8a8d\u3057\u307e\u3057\u305f|\u652f\u6255\u3044\u5b8c\u4e86|\u652f\u6255\u3044\u307e\u3057\u305f|\u63d0\u51fa\u3057\u307e\u3057\u305f|\u63d0\u51fa\u5b8c\u4e86|\u3067\u304d\u307e\u3057\u305f|\u5bfe\u5fdc\u5b8c\u4e86)/,
  ]),
  zh: Object.freeze([
    /(?:\u5df2\u5b8c\u6210|\u5b8c\u6210|\u641e\u5b9a|\u597d\u4e86|\u5df2\u4ed8\u6b3e|\u5df2\u652f\u4ed8|\u4ed8\u597d\u4e86|\u5df2\u6279\u51c6|\u6279\u51c6\u4e86|\u540c\u610f\u4e86|\u5df2\u786e\u8ba4|\u786e\u8ba4\u4e86|\u5df2\u63d0\u4ea4|\u63d0\u4ea4\u4e86|\u5904\u7406\u597d\u4e86|\u529e\u597d\u4e86)/,
  ]),
  th: Object.freeze([
    /(?:\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e41\u0e25\u0e49\u0e27|\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e40\u0e23\u0e35\u0e22\u0e1a\u0e23\u0e49\u0e2d\u0e22|\u0e40\u0e23\u0e35\u0e22\u0e1a\u0e23\u0e49\u0e2d\u0e22\u0e41\u0e25\u0e49\u0e27|\u0e40\u0e23\u0e35\u0e22\u0e1a\u0e23\u0e49\u0e2d\u0e22|\u0e40\u0e2a\u0e23\u0e47\u0e08|\u0e08\u0e48\u0e32\u0e22\u0e41\u0e25\u0e49\u0e27|\u0e0a\u0e33\u0e23\u0e30\u0e41\u0e25\u0e49\u0e27|\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e41\u0e25\u0e49\u0e27|\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19\u0e41\u0e25\u0e49\u0e27|\u0e2a\u0e48\u0e07\u0e41\u0e25\u0e49\u0e27|\u0e14\u0e33\u0e40\u0e19\u0e34\u0e19\u0e01\u0e32\u0e23\u0e41\u0e25\u0e49\u0e27|\u0e42\u0e2d\u0e40\u0e04\u0e41\u0e25\u0e49\u0e27)/,
  ]),
  fr: Object.freeze([
    /\b(?:termine|terminee|fini|finie|paye|payee|verifie|verifiee|approuve|approuvee|confirme|confirmee|soumis|soumise|valide|validee|c'est\s+bon|c'est\s+fait)\b/i,
  ]),
  de: Object.freeze([
    /\b(?:erledigt|fertig|bezahlt|gepruft|geprueft|genehmigt|bestatigt|bestaetigt|eingereicht|abgeschlossen)\b/i,
  ]),
  es: Object.freeze([
    /\b(?:listo|hecho|terminado|terminada|completado|completada|pagado|pagada|verificado|verificada|aprobado|aprobada|confirmado|confirmada|enviado|enviada|finalizado|finalizada)\b/i,
  ]),
});

export const FIRST_PERSON_PROMISE_BY_LOCALE = Object.freeze({
  en: Object.freeze([
    /\b(?:i'll|i\s+will|we'll|we\s+will)\s+(?:(?:\w+\s+){0,2})?(?:check\s+back|recheck|monitor|follow\s+up|let\s+you\s+know|notify\s+you|update\s+you|get\s+back\s+to\s+you)\b/i,
    /\bplease\s+(?:check\s+again|try\s+again\s+later|come\s+back\s+later)\b/i,
  ]),
  vi: Object.freeze([
    /\b(?:em|minh|toi)\s+se\s+(?:(?:\w+\s+){0,3})?(?:kiem\s+tra\s+lai|check\s+lai|theo\s+doi|bao\s+lai|cap\s+nhat\s+lai|bao\s+ngay)\b/i,
    /\bkhi\s+nao\b[\s\S]{0,60}\b(?:xong|co\s+ket\s+qua|hoan\s+tat)\b[\s\S]{0,40}\b(?:em|minh|toi)\b[\s\S]{0,30}\b(?:bao|nhan|gui|kiem\s+tra|check)\b/i,
  ]),
  ko: Object.freeze([
    /(?:\uc900\ube44\ub418\uba74|\uc644\ub8cc\ub418\uba74|\ub05d\ub098\uba74|\ub9c8\ubb34\ub9ac(?:\ud55c|\ub41c)\s*(?:\ub4a4|\ud6c4)(?:\uc5d0)?|\ud655\uc778\s*(?:\ud6c4|\ub4a4)(?:\uc5d0)?|\uacb0\uacfc\uac00\s*\ub098\uc624\uba74)\s*(?:\ubc14\ub85c\s*|\uc989\uc2dc\s*)?(?:\ub9d0\uc500|\uc54c\ub824|\uc5f0\ub77d|\uc548\ub0b4|\ubcf4\uace0|\uacf5\uc720)(?:\ud574\s*)?(?:\ub4dc\ub9ac\uaca0|\ub4dc\ub9b4\uac8c|\ud558\uaca0|\ud560\uac8c)/,
    /(?:\ub098\uc911\uc5d0|\uc7a0\uc2dc\s*\ud6c4|\uc870\uae08\s*\ub4a4|\ucd94\ud6c4)(?:\uc5d0)?\s*(?:\ub2e4\uc2dc\s*)?(?:\ud655\uc778|\uccb4\ud06c|\uc810\uac80|\uc54c\ub824|\uc5f0\ub77d|\ub9d0\uc500|\uc548\ub0b4)(?:\ud574\s*)?(?:\ub4dc\ub9ac\uaca0|\ub4dc\ub9b4\uac8c|\ubcf4\uaca0|\ud558\uaca0|\ud560\uac8c)/,
    /(?:\uc81c\uac00|\uc800\ud76c\uac00)\s*[\s\S]{0,30}(?:\ud655\uc778|\uccb4\ud06c|\ubaa8\ub2c8\ud130\ub9c1|\uc54c\ub824|\ub9d0\uc500|\uc5f0\ub77d|\uc548\ub0b4|\uacf5\uc720)(?:\ud574\s*)?(?:\ub4dc\ub9ac\uaca0|\ub4dc\ub9b4\uac8c|\ud558\uaca0|\ud560\uac8c|\ubcf4\uaca0)/,
    /(?:\uc870\uae08|\uc7a0\uc2dc|\ub098\uc911)\s*(?:\ub4a4|\ud6c4)?\uc5d0?\s*\ub2e4\uc2dc\s*(?:\ud655\uc778|\uc2dc\ub3c4)\ud574\s*\uc8fc\uc138\uc694/,
  ]),
  id: Object.freeze([
    /\b(?:nanti|sebentar\s+lagi)\s+(?:saya|aku|kami)\s+(?:akan\s+)?(?:kabari|mengabari|kasih\s+tahu|beri\s+tahu|beritahu|cek\s+lagi|periksa\s+lagi|pantau|update|hubungi)\b/i,
    /\b(?:saya|aku|kami)\s+(?:akan\s+)?(?:cek\s+lagi|periksa\s+lagi|kabari|mengabari|beri\s+tahu|beritahu|memberi\s+tahu|kasih\s+tahu|hubungi\s+lagi|update\s+lagi|pantau\s+dulu|pantau\s+terus)\b/i,
    /\bakan\s+(?:saya|aku|kami)\s+(?:kabari|cek\s+lagi|periksa\s+lagi|pantau|beritahu|beri\s+tahu|hubungi|update)\b/i,
    /\b(?:setelah|kalau|jika)\b[\s\S]{0,40}\b(?:selesai|siap)\b[\s\S]{0,25}\b(?:saya|aku|kami)\b[\s\S]{0,25}\b(?:kabari|beritahu|beri\s+tahu|kasih\s+tahu|hubungi|cek)\b/i,
    /\bsilakan\s+(?:cek|coba)\s+lagi\s+nanti\b/i,
  ]),
  ja: Object.freeze([
    /(?:\u6e96\u5099\u304c\u3067\u304d|\u5b8c\u4e86\u3057|\u7d42\u308f\u308a|\u7d42\u4e86\u3057)(?:\u305f\u3089|\u6b21\u7b2c|\u307e\u3057\u305f\u3089)\s*(?:\u3059\u3050(?:\u306b)?\s*)?(?:\u304a\u77e5\u3089\u305b|\u3054\u9023\u7d61|\u304a\u4f1d\u3048|\u3054\u5831\u544a|\u5831\u544a|\u78ba\u8a8d)(?:\u3044\u305f\u3057|\u3057)\u307e\u3059/,
    /(?:\u5f8c\u307b\u3069|\u3042\u3068\u3067|\u8ffd\u3063\u3066)\s*(?:\u518d\u5ea6?\s*)?(?:\u78ba\u8a8d|\u30c1\u30a7\u30c3\u30af|\u3054\u9023\u7d61|\u304a\u77e5\u3089\u305b|\u5831\u544a)(?:\u3044\u305f\u3057|\u3057)\u307e\u3059/,
    /(?:\u79c1|\u3053\u3061\u3089|\u5f53\u65b9)(?:\u304b\u3089|\u304c|\u3067)\s*[\s\S]{0,25}(?:\u78ba\u8a8d|\u3054\u9023\u7d61|\u304a\u77e5\u3089\u305b|\u30d5\u30a9\u30ed\u30fc\u30a2\u30c3\u30d7)(?:\u3044\u305f\u3057|\u3057)\u307e\u3059/,
    /(?:\u5f8c\u307b\u3069|\u3057\u3070\u3089\u304f\u3057\u3066\u304b\u3089)\s*(?:\u518d\u5ea6|\u307e\u305f)?\s*(?:\u3054\u78ba\u8a8d|\u304a\u8a66\u3057)\u304f\u3060\u3055\u3044/,
  ]),
  zh: Object.freeze([
    /(?:\u6211|\u6211\u4eec|\u8fd9\u8fb9)(?:\u4f1a|\u5c06|\u7a0d\u540e|\u9a6c\u4e0a|\u7b49\u4f1a|\u4e00\u4f1a\u513f|\u56de\u5934)[\s\S]{0,16}(?:\u901a\u77e5|\u544a\u8bc9|\u8054\u7cfb|\u56de\u590d|\u66f4\u65b0|\u6c47\u62a5|\u518d\u68c0\u67e5|\u518d\u786e\u8ba4|\u8ddf\u8fdb|\u67e5\u770b)/,
    /(?:\u51c6\u5907\u597d|\u5b8c\u6210|\u5904\u7406\u5b8c|\u7ed3\u675f\u540e)(?:\u540e|\u4e4b\u540e)?(?:\u6211|\u6211\u4eec)(?:\u4f1a|\u5c06|\u9a6c\u4e0a|\u7acb\u523b)?[\s\S]{0,12}(?:\u901a\u77e5|\u544a\u8bc9|\u8054\u7cfb|\u56de\u590d|\u66f4\u65b0|\u6c47\u62a5)/,
    /(?:\u7a0d\u540e|\u8fc7\u4f1a\u513f|\u5f85\u4f1a|\u56de\u5934)(?:\u6211|\u6211\u4eec)(?:\u4f1a|\u518d)?[\s\S]{0,12}(?:\u68c0\u67e5|\u786e\u8ba4|\u67e5\u770b|\u901a\u77e5|\u8054\u7cfb|\u8ddf\u8fdb|\u66f4\u65b0)/,
    /\u8bf7\u7a0d\u540e\u518d(?:\u8bd5|\u67e5\u770b|\u68c0\u67e5|\u786e\u8ba4)/,
  ]),
  th: Object.freeze([
    /(?:\u0e40\u0e14\u0e35\u0e4b\u0e22\u0e27|\u0e2a\u0e31\u0e01\u0e04\u0e23\u0e39\u0e48)?(?:\u0e1c\u0e21|\u0e14\u0e34\u0e09\u0e31\u0e19|\u0e09\u0e31\u0e19|\u0e40\u0e23\u0e32)(?:\u0e08\u0e30)?[\s\S]{0,20}(?:\u0e41\u0e08\u0e49\u0e07\u0e01\u0e25\u0e31\u0e1a|\u0e41\u0e08\u0e49\u0e07\u0e43\u0e2b\u0e49\u0e17\u0e23\u0e32\u0e1a|\u0e40\u0e0a\u0e47\u0e04\u0e43\u0e2b\u0e49\u0e2d\u0e35\u0e01\u0e17\u0e35|\u0e40\u0e0a\u0e47\u0e01\u0e43\u0e2b\u0e49\u0e2d\u0e35\u0e01\u0e17\u0e35|\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a\u0e43\u0e2b\u0e49\u0e2d\u0e35\u0e01\u0e04\u0e23\u0e31\u0e49\u0e07|\u0e15\u0e34\u0e14\u0e15\u0e32\u0e21\u0e43\u0e2b\u0e49|\u0e2d\u0e31\u0e1b\u0e40\u0e14\u0e15\u0e43\u0e2b\u0e49|\u0e15\u0e34\u0e14\u0e15\u0e48\u0e2d\u0e01\u0e25\u0e31\u0e1a)/,
    /(?:\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e41\u0e25\u0e49\u0e27|\u0e1e\u0e23\u0e49\u0e2d\u0e21\u0e41\u0e25\u0e49\u0e27|\u0e40\u0e23\u0e35\u0e22\u0e1a\u0e23\u0e49\u0e2d\u0e22\u0e41\u0e25\u0e49\u0e27)(?:\u0e40\u0e14\u0e35\u0e4b\u0e22\u0e27)?(?:\u0e1c\u0e21|\u0e14\u0e34\u0e09\u0e31\u0e19|\u0e09\u0e31\u0e19|\u0e40\u0e23\u0e32)?(?:\u0e08\u0e30)?(?:\u0e23\u0e35\u0e1a)?(?:\u0e41\u0e08\u0e49\u0e07\u0e01\u0e25\u0e31\u0e1a|\u0e41\u0e08\u0e49\u0e07\u0e43\u0e2b\u0e49\u0e17\u0e23\u0e32\u0e1a|\u0e2d\u0e31\u0e1b\u0e40\u0e14\u0e15\u0e43\u0e2b\u0e49|\u0e15\u0e34\u0e14\u0e15\u0e48\u0e2d\u0e01\u0e25\u0e31\u0e1a)/,
    /(?:\u0e01\u0e23\u0e38\u0e13\u0e32|\u0e42\u0e1b\u0e23\u0e14)(?:\u0e25\u0e2d\u0e07\u0e43\u0e2b\u0e21\u0e48|\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a\u0e43\u0e2b\u0e21\u0e48|\u0e01\u0e25\u0e31\u0e1a\u0e21\u0e32\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a)(?:\u0e2d\u0e35\u0e01\u0e04\u0e23\u0e31\u0e49\u0e07)?(?:\u0e20\u0e32\u0e22\u0e2b\u0e25\u0e31\u0e07|\u0e17\u0e35\u0e2b\u0e25\u0e31\u0e07)/,
  ]),
  fr: Object.freeze([
    /\b(?:je|nous)\s+(?:vous\s+|te\s+)?(?:tiendrai|tiendrons|previendrai|previendrons|notifierai|notifierons|informerai|informerons|reviendrai|reviendrons|reviens|verifierai|verifierons)\b/i,
    /\b(?:veuillez|merci\s+de)\s+(?:reessayer|verifier\s+a\s+nouveau|revenir)\s+plus\s+tard\b/i,
  ]),
  de: Object.freeze([
    /\b(?:ich|wir)\s+(?:melde|melden|gebe|geben|informiere|informieren|benachrichtige|benachrichtigen|prufe|prufen|pruefe|pruefen|schaue|schauen)\s+(?:mich|uns|ihnen|dir|sie|dich|das|es)?[\s\S]{0,24}\b(?:bescheid|spater|spaeter|sobald|zuruck|zurueck|erneut|nochmal|wieder)\b/i,
    /\bbitte\s+(?:versuchen\s+sie\s+es|prufen\s+sie\s+es|schauen\s+sie)\s+spater\b/i,
  ]),
  es: Object.freeze([
    /\b(?:te|le|les|os)?\s*(?:avisare|avisaremos|notificare|notificaremos|informare|informaremos|mantendre|mantendremos|volvere\s+a\s+revisar|volveremos\s+a\s+revisar|revisare\s+mas\s+tarde)\b/i,
    /\bpor\s+favor\s+(?:intenta|intente|vuelve|vuelva|revisa|revise)\s+(?:de\s+nuevo\s+)?mas\s+tarde\b/i,
  ]),
});

export const PENDING_CONTEXT_PROMISE_BY_LOCALE = Object.freeze({
  en: Object.freeze([
    /\bonce\s+(?:it|the\s+(?:\w+\s+){1,3})(?:finishes|completes|is\s+ready)\b/i,
  ]),
  vi: Object.freeze([
    /\bse\s+(?:(?:\w+\s+){0,3})?(?:kiem\s+tra\s+lai|check\s+lai|theo\s+doi|bao\s+lai|cap\s+nhat\s+lai|bao\s+ngay)\b/i,
    /\bkhi\s+nao\b[\s\S]{0,60}\b(?:xong|co\s+ket\s+qua|hoan\s+tat)\b[\s\S]{0,50}\b(?:bao|nhan|gui|kiem\s+tra|check)\b/i,
  ]),
  ko: Object.freeze([
    /(?:\uc644\ub8cc\ub418\uba74|\uc900\ube44\ub418\uba74|\ub05d\ub098\uba74|\ucc98\ub9ac\uac00\s*\ub05d\ub098\uba74)\s*(?:\ubc14\ub85c\s*)?(?:\uc54c\ub824|\ub9d0\uc500|\uc5f0\ub77d|\uc548\ub0b4|\ud655\uc778)/,
  ]),
  id: Object.freeze([
    /\b(?:setelah|begitu|kalau)\s+(?:selesai|siap|beres)\b[\s\S]{0,30}\b(?:kabari|beritahu|beri\s+tahu|update|cek\s+lagi)\b/i,
  ]),
  ja: Object.freeze([
    /(?:\u5b8c\u4e86\u6b21\u7b2c|\u7d42\u308f\u308a\u6b21\u7b2c|\u6e96\u5099\u304c\u3067\u304d\u6b21\u7b2c|\u3067\u304d\u305f\u3089)\s*(?:\u304a\u77e5\u3089\u305b|\u3054\u9023\u7d61|\u78ba\u8a8d|\u5831\u544a)/,
  ]),
  zh: Object.freeze([
    /(?:\u5b8c\u6210\u540e|\u51c6\u5907\u597d\u540e|\u5904\u7406\u5b8c\u540e|\u4e00\u65e6\u5b8c\u6210)\s*(?:\u4f1a|\u5c06|\u9a6c\u4e0a)?(?:\u901a\u77e5|\u544a\u8bc9|\u8054\u7cfb|\u66f4\u65b0|\u68c0\u67e5)/,
  ]),
  th: Object.freeze([
    /(?:\u0e40\u0e21\u0e37\u0e48\u0e2d\u0e40\u0e2a\u0e23\u0e47\u0e08|\u0e1e\u0e2d\u0e40\u0e2a\u0e23\u0e47\u0e08|\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e41\u0e25\u0e49\u0e27)\s*(?:\u0e08\u0e30)?(?:\u0e41\u0e08\u0e49\u0e07|\u0e2d\u0e31\u0e1b\u0e40\u0e14\u0e15|\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a)/,
  ]),
  fr: Object.freeze([
    /\bdes\s+que\s+(?:c'est|ce\s+sera|le\s+traitement\s+est)\s+(?:pret|termine|fini)\b/i,
  ]),
  de: Object.freeze([
    /\bsobald\s+(?:es|der\s+vorgang|die\s+verarbeitung)\s+(?:fertig|abgeschlossen)\s+ist\b/i,
  ]),
  es: Object.freeze([
    /\ben\s+cuanto\s+(?:este\s+listo|termine|finalice)\b/i,
  ]),
});

/**
 * Formats a localized DurableJob system message using `DEFAULT_JOB_I18N_CATALOG`
 * with optional dynamic `catalog` overrides (Tier-3 extensible) and safe single-pass interpolation.
 */
export function formatJobMessage(locale, key, params = {}, { catalog = null } = {}) {
  const normLoc = normalizeScrollLocale(locale, 'en');
  const k = String(key || '').trim();
  const customLoc = catalog && typeof catalog === 'object' ? catalog[normLoc] : null;
  const customEn = catalog && typeof catalog === 'object' ? catalog.en : null;
  const builtInLoc = DEFAULT_JOB_I18N_CATALOG[normLoc] || null;
  const builtInEn = DEFAULT_JOB_I18N_CATALOG.en;

  const template = (customLoc && typeof customLoc[k] === 'string' && customLoc[k])
    || (builtInLoc && typeof builtInLoc[k] === 'string' && builtInLoc[k])
    || (customEn && typeof customEn[k] === 'string' && customEn[k])
    || (builtInEn && typeof builtInEn[k] === 'string' && builtInEn[k])
    || k;

  const safeParams = params && typeof params === 'object' ? params : {};
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(safeParams, name) && safeParams[name] !== undefined && safeParams[name] !== null
      ? String(safeParams[name])
      : match
  ));
}

function compilePatternEntry(entry) {
  if (entry instanceof RegExp) return entry;
  if (typeof entry === 'string' && entry.trim()) {
    try {
      return new RegExp(entry, 'i');
    } catch {
      return null;
    }
  }
  return null;
}

function appendCompiled(target, list) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    const re = compilePatternEntry(item);
    if (re) target.push(re);
  }
}

/**
 * Returns merged promise & handoff-done RegExp patterns for the requested locale (or every locale in
 * the host's `supportedLocales`, default the 10 built-in ones, when `locale` is omitted / `'*'` /
 * `'all'`), plus optional Tier-3 dynamic `extraLocalePacks`.
 */
export function getLocalePatterns(locale = null, { extraLocalePacks = null, includeAllLocales = false, supportedLocales = null } = {}) {
  const rawLoc = locale === null || locale === undefined ? '' : String(locale).trim().toLowerCase();
  const useAll = includeAllLocales || !rawLoc || rawLoc === '*' || rawLoc === 'all';
  const hostLocales = supportedLocales ? defineSupportedLocales(supportedLocales) : BUILTIN_SUPPORTED_LOCALES;
  const selectedLocales = useAll
    ? [...hostLocales]
    : [...new Set([normalizeScrollLocale(rawLoc, 'en'), 'en'])];

  const firstPersonPromise = [];
  const pendingContextPromise = [];
  const handoffDoneCues = [];

  for (const loc of selectedLocales) {
    appendCompiled(firstPersonPromise, FIRST_PERSON_PROMISE_BY_LOCALE[loc]);
    appendCompiled(pendingContextPromise, PENDING_CONTEXT_PROMISE_BY_LOCALE[loc]);
    appendCompiled(handoffDoneCues, HANDOFF_DONE_CUES_BY_LOCALE[loc]);
  }

  // Merge Tier-3 extensible locale packs (either keyed map { pt: { ... } } or single pack object)
  if (extraLocalePacks && typeof extraLocalePacks === 'object') {
    const looksLikeSinglePack = Array.isArray(extraLocalePacks.firstPersonPromise)
      || Array.isArray(extraLocalePacks.pendingContextPromise)
      || Array.isArray(extraLocalePacks.handoffDoneCues)
      || Array.isArray(extraLocalePacks.doneCues)
      || Array.isArray(extraLocalePacks.promisePatterns);

    if (looksLikeSinglePack) {
      appendCompiled(firstPersonPromise, extraLocalePacks.firstPersonPromise || extraLocalePacks.promisePatterns);
      appendCompiled(pendingContextPromise, extraLocalePacks.pendingContextPromise);
      appendCompiled(handoffDoneCues, extraLocalePacks.handoffDoneCues || extraLocalePacks.doneCues);
    } else {
      const packKeys = Object.keys(extraLocalePacks);
      for (const pk of packKeys) {
        const normPk = normalizeScrollLocale(pk, pk);
        if (!useAll && !selectedLocales.includes(normPk) && pk !== '*' && pk !== 'all') continue;
        const pack = extraLocalePacks[pk];
        if (!pack || typeof pack !== 'object') continue;
        if (!selectedLocales.includes(normPk) && pk !== '*' && pk !== 'all') {
          selectedLocales.push(normPk);
        }
        appendCompiled(firstPersonPromise, pack.firstPersonPromise || pack.promisePatterns);
        appendCompiled(pendingContextPromise, pack.pendingContextPromise);
        appendCompiled(handoffDoneCues, pack.handoffDoneCues || pack.doneCues);
      }
    }
  }

  return {
    locales: Object.freeze(selectedLocales),
    firstPersonPromise,
    pendingContextPromise,
    handoffDoneCues,
  };
}
