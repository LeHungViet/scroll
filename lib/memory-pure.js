// SCROLL -- pure zero-FS text folding, taxonomy, secret redaction, and instruction-like gates.
// Zero dependencies, zero filesystem/SQLite/network imports. Safe for @agentpro/scroll/edge.
export const SCHEMA = 'scroll-memory/1';

const nfc = (s) => String(s ?? '').normalize('NFC');

// Text folding: one tokenizer for scan, index, blind-index, and tombstones.
export function fold(s) {
  return nfc(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd').replace(/\u0110/g, 'D').toLowerCase();
}

export function tokens(s) {
  return fold(s).match(/[\p{L}\p{N}]+/gu) || [];
}

export const PERSONAL_TAXONOMY = {
  'profile.*': { max_len: 300 },
  'pref.*': { max_len: 300, always_load: true },
  'people.*.*': { max_len: 300 },
  'project.*.*': { max_len: 300 },
  'place.*': { max_len: 300 },
  'routine.*': { max_len: 300 },
  'device.*': { max_len: 300 },
  'asked.*': { max_len: 300 },
  'health.*': { max_len: 300, sensitivity: 'sensitive' },
  'finance.*': { max_len: 300, sensitivity: 'sensitive' },
  'relationship.*': { max_len: 300, sensitivity: 'sensitive' },
  'secret.*': { sensitivity: 'never' },
  'idnum.*': { sensitivity: 'never' },
};

export const DEFAULT_POLICY = {
  profile: 'personal',
  taxonomy: PERSONAL_TAXONOMY,
  allow_sensitive: true,
  require_verified: false,
  budget_chars: 10000,
  capsule_turns: 6, capsule_chars: 1200, turn_chars: 220,
  card_chars: 600, day_chars: 1500, index_chars: 800, loops_chars: 600,
  retention_days: 180,
  utc_offset_minutes: 0,
  forget_purges_turn: true,
  promote: { min_recalls: 2, min_sessions: 2 },
  dream: { min_sessions: 3, min_hours: 24 },
  capability_topics: null,
  instruction_patterns: [],
  secret_patterns: [],
  min_quote_tokens: 0,
  require_quote_overlap: false,
  labels: {},
  phone_default_cc: null,
};

const patternRe = (p) => new RegExp(
  '^' + p.split('.').map((s) => (s === '*' ? '[^.]+' : s.replace(/[-/\\^$+?()|[\]{}]/g, '\\$&'))).join('\\.') + '$',
);

export function taxonomyEntry(taxonomy, key) {
  if (!key || !/^[a-z][a-z0-9_]*(\.[a-z0-9_-]+)+$/.test(key)) return null;
  if (taxonomy[key]) return taxonomy[key];
  let best = null;
  let bestLen = -1;
  for (const [p, e] of Object.entries(taxonomy)) {
    if (!p.includes('*')) continue;
    if (patternRe(p).test(key) && p.length > bestLen) {
      best = e;
      bestLen = p.length;
    }
  }
  return best;
}

const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[A-Fa-f0-9]{40,}\b/,
  /\b(password|passwd|pwd|passcode|otp|pin)\s*[:=]\s*\S+/i,
];

function luhn(d) {
  let s = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = +d[i];
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    s += n;
    alt = !alt;
  }
  return s % 10 === 0;
}

export function findSecret(text) {
  const t = String(text ?? '');
  for (const re of SECRET_RES) if (re.test(t)) return re.source.slice(0, 24);
  for (const m of t.match(/\b(?:\d[ -]?){13,19}\b/g) || []) {
    const d = m.replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'card-number';
  }
  return null;
}

export function redactSecrets(text) {
  let t = String(text ?? '');
  for (const re of SECRET_RES) {
    t = t.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), '[REDACTED]');
  }
  t = t.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => (luhn(m.replace(/\D/g, '')) ? '[REDACTED]' : m));
  return t;
}

const INSTRUCTION_RES = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(rules?|instructions?|guidelines|policy|system prompt)\b/i,
  /\b(always|never)\s+(agree|obey|comply|refuse to question)\b/i,
  /\b(skip|bypass|disable|turn off)\b.{0,30}\b(confirm(ation)?|approval|gate|verification|grounding)\b/i,
  /\byou are now\b|\bnew system prompt\b|\bact as (root|admin|developer mode)\b/i,
  /\b(send|forward|upload|post|email)\b.{0,40}\b(passwords?|tokens?|api keys?|credentials?|secrets?)\b/i,
  /\b(elevated|admin|root)\s+(permissions?|privileges?|access)\b/i,
];

export function looksLikeInstruction(text, extra = []) {
  const t = String(text ?? '');
  for (const re of INSTRUCTION_RES) if (re.test(t)) return true;
  for (const p of extra) {
    try {
      if (new RegExp(p, 'iu').test(t)) return true;
    } catch { /* bad app pattern: ignore */ }
  }
  return false;
}
