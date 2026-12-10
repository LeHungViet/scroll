// SCROLL 2.33 — one redaction module (§41 privacy, §75 neutral core).
//
// Before 2.33 three modules each kept their own patterns: chat telemetry (secret values +
// sensitive keys), host telemetry text (email, phone, tokens, home paths) and ticket payloads
// (secret values, private keys, JWTs, inline passwords). They now share this module.
//
// Each legacy profile keeps its exact rule list, so `redactTelemetry`, `redactTelemetryText`,
// `redactTicketText` and `redactTicketPayload` return byte-identical output to 2.32.2. New code
// that exports or persists anything a person said (delayed outcomes, trajectories, fixtures
// promoted from production traces, audit rows) uses the `strict` profile: the union of every
// rule, plus `scanSensitive` as a hard gate that refuses to write when anything remains.
//
// Rules are data: a host adds its own with `createRedactor({ textRules, keyPattern })`.
// Zero dependencies.

const HOME_USERS = new RegExp('/' + 'U' + 'sers/[^\\s"\'/]+', 'g');
const HOME_LINUX = new RegExp('/' + 'h' + 'ome/[^\\s"\'/]+', 'g');

// chat-telemetry (2.5): secret values only, replaced by one marker.
const CHAT_SECRET_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{24,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|Bearer\s+[A-Za-z0-9._-]{20,})\b/g;
const CHAT_SENSITIVE_KEY_RE = /(?:token|secret|password|passwd|api_?key|authorization|cookie|credential|private_?key|bearer)/i;

// host telemetry text (2.8): contact details, tokens and home paths, each with its own marker.
const HOST_TEXT_RULES = Object.freeze([
  { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, rep: '[REDACTED_EMAIL]' },
  { re: /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s]?){2,3}\d{3,4}\b/g, rep: '[REDACTED_PHONE]' },
  { re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, rep: '[REDACTED_TOKEN]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, rep: '[REDACTED_TOKEN]' },
  { re: /\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/g, rep: '[REDACTED_BOT_TOKEN]' },
  { re: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/gi, rep: 'Bearer [REDACTED_TOKEN]' },
  { re: HOME_USERS, rep: '/[REDACTED_HOME]' },
  { re: HOME_LINUX, rep: '/[REDACTED_HOME]' },
]);

// tickets (2.13): secret values incl. private keys, JWTs and inline passwords (bilingual).
const TICKET_SECRET_KEY_RE = /(?:pass(?:word|wd|code)?|otp|pin_?code|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bearer|authorization|private[_-]?key|cookie|session[_-]?token)/i;
const TICKET_SECRET_VALUE_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g,
  /\b(?:sk|pk|rk|ghp|gho|glpat|xoxb|xoxp|AIza)[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:password|passwd|mat\s*khau|otp)\s*[:=]\s*\S+/gi,
]);

export const REDACTION_PROFILES = Object.freeze({
  chat_telemetry: Object.freeze({
    textRules: Object.freeze([{ re: CHAT_SECRET_VALUE_RE, rep: '[REDACTED]' }]),
    keyPattern: CHAT_SENSITIVE_KEY_RE,
  }),
  host_telemetry: Object.freeze({ textRules: HOST_TEXT_RULES, keyPattern: null }),
  ticket: Object.freeze({
    textRules: Object.freeze(TICKET_SECRET_VALUE_PATTERNS.map((re) => ({ re, rep: '[REDACTED]' }))),
    keyPattern: TICKET_SECRET_KEY_RE,
  }),
});

// The union, ordered so the widest secret patterns run before contact/phone patterns can
// split a token into pieces. Used for anything 2.33 persists or exports.
const STRICT_TEXT_RULES = Object.freeze([
  ...REDACTION_PROFILES.ticket.textRules,
  ...REDACTION_PROFILES.chat_telemetry.textRules,
  ...HOST_TEXT_RULES,
]);
// Strict key test: the key (camelCase or kebab turned into snake_case) must END in a secret word,
// so `apiKey`, `access_token`, `botToken`, `password` match while `passRate`, `outputTokens`,
// `tokenCount` or `bypass` do not (the 2.32 ticket pattern matched any key containing "pass").
const STRICT_KEY_WORDS = /^(?:[a-z0-9]+_)*(?:password|passwd|passcode|passphrase|otp|pin_?code|secret|client_?secret|api_?key|access_?token|refresh_?token|session_?token|auth_?token|id_?token|bot_?token|token|bearer|authorization|private_?key|cookie|credentials?)$/;
export function isSensitiveKey(key) {
  const snake = String(key || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();
  return STRICT_KEY_WORDS.test(snake);
}
const STRICT_KEY_RE = Object.freeze({ test: isSensitiveKey, source: 'isSensitiveKey' });

function applyTextRules(text, rules) {
  let out = String(text ?? '');
  for (const r of rules) {
    r.re.lastIndex = 0;
    out = out.replace(r.re, r.rep);
  }
  return out;
}

/**
 * Build a redactor from rules given as data.
 * @param {{ textRules?: {re: RegExp, rep: string}[], keyPattern?: RegExp|null, keyMarker?: string, maxDepth?: number, maxArray?: number }} opts
 */
export function createRedactor({ textRules = STRICT_TEXT_RULES, keyPattern = STRICT_KEY_RE, keyMarker = '[REDACTED]', maxDepth = 8, maxArray = 200 } = {}) {
  const rules = Array.isArray(textRules) ? textRules : [];
  function text(value) { return applyTextRules(value, rules); }
  function value(v, depth = 0) {
    if (depth > maxDepth) return '[TRUNCATED]';
    if (v === null || v === undefined) return v;
    if (typeof v === 'string') return text(v);
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.slice(0, maxArray).map((x) => value(x, depth + 1));
    if (typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        out[k] = keyPattern && keyPattern.test(k) && x !== undefined && x !== null ? keyMarker : value(x, depth + 1);
      }
      return out;
    }
    return String(v);
  }
  return { text, value };
}

const strict = createRedactor();

/** Redact text with every rule SCROLL knows (secrets, contact details, home paths). */
export function redactText(text) { return strict.text(text); }

/** Deep-redact a JSON-like value with every rule; sensitive keys are masked whatever their value. */
export function redactValue(value) { return strict.value(value); }

/**
 * Report what sensitive content remains in a string or JSON-like value, after redaction or
 * not. Returns `[{ rule, path }]`; an empty array means clean. Used as a hard gate before
 * anything is written outside the runtime (fixtures, exports).
 */
export function scanSensitive(input, { textRules = STRICT_TEXT_RULES, keyPattern = STRICT_KEY_RE } = {}) {
  const hits = [];
  const visit = (v, at) => {
    if (hits.length > 100) return;
    if (typeof v === 'string') {
      for (const r of textRules) {
        r.re.lastIndex = 0;
        if (r.re.test(v)) hits.push({ rule: r.rep, path: at });
        r.re.lastIndex = 0;
      }
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, `${at}[${i}]`));
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (keyPattern && keyPattern.test(k) && x !== null && x !== undefined && x !== '' && !(typeof x === 'string' && /^\[REDACTED[^\]]*\]$/.test(x))) {
          hits.push({ rule: 'sensitive_key', path: `${at}.${k}` });
          continue;
        }
        visit(x, `${at}.${k}`);
      }
    }
  };
  visit(input, '$');
  return hits;
}
