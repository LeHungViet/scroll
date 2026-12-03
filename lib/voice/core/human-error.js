// Conversational Voice Core v2.1 -- Span-Level Claim-Safe Human Error & Per-Bubble Trailing Dot
// Four realistic human chat mechanisms (gated by role preset, affect stance, deliveryStyle, and claim shield):
//   1. Natural IME / keyboard texture (lowercase casual opening, colloquial ending, or safe IME slip)
//      using SPAN-LEVEL protection (only individual numbers/dates/URLs/codes/quotes are locked --
//      having "1/12" in a sentence no longer vetoes the entire message!)
//   2. editMessageText repair plan (send raw slip -> 1.8-3.4s -> edit to clean word when capabilities.edit=true)
//   3. Early-send append (split natural trailing afterthought into a delayed second bubble)
//   4. Decoupled per-bubble `stripCasualTrailingDot` (runs AFTER human-error so colloquial endings never keep a hard dot)
//
// HARD-LOCKED TO 0% whenever:
//   - config.human_error.locked === true (service / teammate roles) OR enabled === false
//   - stance === 'listen' | 'execute' OR hardGuard != null
//   - deliveryStyle !== 'plain_chat' (structured briefs/announcements keep crisp punctuation)
//   - ANY protected claim token (numbers, amounts, codes, dates, URLs) would be mutated

const WHOLE_BLOCK_PROTECTED_RE = /```|(?:^|\n)\s*[-\u2013\u2014\u2022*#>|]\s/;
// High-stakes factual tokens that lock a bubble to 0% human error:
//   - URLs & domain paths (`https://...`, `example.com/path`)
//   - Multi-segment formal document/invoice/legal/tax codes (`INV-2026-001`, `TT99/2025/TT-BTC`, `PO-2026-42`)
//   - Explicit formal ID prefixes (`INV-123`, `HD-001`, `MST 010...`, `SKU-99`, `CCCD ...`)
//   - Currency amounts & percentages (`15.500.000 VND`, `$100`, `10%`, `50tr`)
// General everyday tech terms like `RSA-2048`, `GPT-5`, `iOS18`, `W24`, `200MB` are PROTECTED at span level
// (`PROTECTED_SPAN_RE` + `claimsUnchanged`) so they can NEVER be mutated, WITHOUT killing surrounding chat cadence!
const HIGH_STAKES_FACT_RE = /https?:\/\/[^\s]+|\b[\p{L}\p{N}-]+\.[a-z]{2,}\/|\b[A-Z]{2,6}[-/]\d{2,6}[-/][A-Z0-9-]{2,}\b|\b(?:INV|PO|HD|SO|SKU|MST|CCCD|CMND|TT|ND|QD|CV|STK|IBAN|TXN|ORD)[-_ ]?\d{2,}\b|(?:\d[\d.,]*\s*(?:(?:\u0111|vnd|usd|eur)(?=$|[^\p{L}\p{M}])|\$|%|\u20ab|\u20ac|\u00a3|\u00a5))/iu;
const PROTECTED_SPAN_RE = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s)]+|\[[^\]]+\]\([^)]+\)|[\u201c\u201d"'][^"\u201c\u201d'\n]{1,120}[\u201c\u201d"']|\b\d[\d.,:/-]*\b|\b(?=[A-Z0-9_-]*\d)(?=[A-Z0-9_-]*[A-Z])[A-Z0-9_-]{3,}\b|\b[\p{L}\p{N}-]+\.[a-z]{2,}\b|[{}|<>@\\#%$\u20ab\u20ac\u00a3\u00a5]/giu;
const CLAIM_TOKEN_RE = /https?:\/\/[^\s]+|\b\d[\d.,/-]*\b|\b(?=[A-Z0-9_-]*\d)(?=[A-Z0-9_-]*[A-Z])[A-Z0-9_-]{3,}\b/g;

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

export function claimsUnchanged(beforeText, afterText) {
  const pick = (s) => (String(s ?? '').match(CLAIM_TOKEN_RE) || []).sort();
  const a = pick(beforeText);
  const b = pick(afterText);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Returns sorted `[start, end)` character spans inside `text` that must never be mutated
 * (code blocks, URLs, dates/numbers like `1/12`, codes, quotes, currency/symbols).
 */
export function findProtectedSpans(text) {
  const src = String(text ?? '');
  const spans = [];
  PROTECTED_SPAN_RE.lastIndex = 0;
  let m;
  while ((m = PROTECTED_SPAN_RE.exec(src)) !== null) {
    spans.push([m.index, m.index + m[0].length]);
    if (m[0].length === 0) PROTECTED_SPAN_RE.lastIndex += 1;
  }
  return spans;
}

function overlapsProtectedSpan(spans, start, end) {
  return spans.some(([s, e]) => start < e && end > s);
}

const DEFAULT_TYPOS = Object.freeze({
  really: 'realy',
  though: 'tho',
  probably: 'prolly',
  because: 'bc',
  already: 'alr',
});

const DEFAULT_AFTERTHOUGHT_RE = /^(.{12,}?)[,.]\s+((?:btw|oh also|almost forgot|by the way)\b.+)$/i;

export function applyHumanError(bubbles, {
  config,
  stance = 'collaborate',
  hardGuard = null,
  capabilities = {},
  localePack = null,
  deliveryStyle = 'plain_chat',
  seed = 'turn',
} = {}) {
  const input = Array.isArray(bubbles) ? bubbles.map(String) : [String(bubbles ?? '')];
  const untouched = { bubbles: input, applied: null, editPlan: null, appendDelayMs: null };
  if (deliveryStyle && deliveryStyle !== 'plain_chat') return untouched;
  const errCfg = config && config.human_error;
  if (!errCfg || errCfg.locked === true || errCfg.enabled !== true) return untouched;
  if (hardGuard || stance === 'listen' || stance === 'execute') return untouched;

  const joined = input.join('\n');
  if (!joined.trim() || joined.length > 520 || WHOLE_BLOCK_PROTECTED_RE.test(joined) || HIGH_STAKES_FACT_RE.test(joined)) return untouched;

  const hePack = (localePack && localePack.humanError) || {};
  const typos = { ...DEFAULT_TYPOS, ...(hePack.typos || {}) };
  const openings = hePack.casualOpenings || ['Actually', 'Honestly', 'Fair enough', 'Wait'];
  const endings = hePack.casualEndings || {};
  const afterthoughtRe = hePack.afterthoughtRe || DEFAULT_AFTERTHOUGHT_RE;

  const hash = fnv1a(`${seed}\0${joined}`);
  const roll = (hash % 1000) / 1000; // [0, 1)
  const pickIdx = Math.floor(hash / 1000);

  // Mechanism 1: Early-send append split (when single bubble has a trailing afterthought)
  if (capabilities.bubbles !== false && input.length === 1 && errCfg.appendRate > 0 && roll < errCfg.appendRate) {
    const spans = findProtectedSpans(input[0]);
    const m = input[0].match(afterthoughtRe);
    if (m) {
      const splitPoint = m[1].length;
      if (!overlapsProtectedSpan(spans, splitPoint, splitPoint + 2)) {
        const split = [m[1].trim(), m[2].trim()];
        if (claimsUnchanged(joined, split.join('\n'))) {
          return {
            bubbles: split,
            applied: 'early_send_append',
            editPlan: null,
            appendDelayMs: 1400 + (pickIdx % 1200),
          };
        }
      }
    }
  }

  // Mechanism 2: Span-safe IME / typo + editMessageText repair plan
  const corrThreshold = errCfg.correctionRate;
  if (input.length === 1 && corrThreshold > 0 && roll < corrThreshold) {
    const spans = findProtectedSpans(input[0]);
    const wordRe = /[\p{L}\p{M}]+/gu;
    const matches = [...input[0].matchAll(wordRe)].filter((m) =>
      Object.hasOwn(typos, m[0]) && !overlapsProtectedSpan(spans, m.index, m.index + m[0].length),
    );
    if (matches.length) {
      const chosen = matches[pickIdx % matches.length];
      const origWord = chosen[0];
      const slippedWord = typos[origWord];
      const slipped = input[0].slice(0, chosen.index) + slippedWord + input[0].slice(chosen.index + origWord.length);
      if (claimsUnchanged(joined, slipped)) {
        if (capabilities.edit === true) {
          return {
            bubbles: [input[0]], // final canonical text after edit
            applied: 'edit_message_repair',
            editPlan: {
              mode: 'send_then_edit',
              initialText: slipped,
              editedText: input[0],
              editDelayMs: 1800 + (pickIdx % 1600),
            },
            appendDelayMs: null,
          };
        }
        return {
          bubbles: [slipped, `*${origWord}`],
          applied: 'followup_correction',
          editPlan: null,
          appendDelayMs: 1200,
        };
      }
    }
  }

  // Mechanism 3: Span-safe natural casual texture (lowercase opening OR colloquial ending -- max 1 edit)
  if (errCfg.textureRate > 0 && roll < errCfg.textureRate) {
    const candidates = [];
    for (let i = 0; i < input.length; i++) {
      const part = input[i];
      const spans = findProtectedSpans(part);
      if (
        openings.some((op) => part.startsWith(op) && /^([^\p{L}\p{M}]|$)/u.test(part.slice(op.length)))
        && !overlapsProtectedSpan(spans, 0, 2)
      ) {
        const low = part[0].toLowerCase() + part.slice(1);
        if (low !== part) candidates.push({ index: i, text: low, kind: 'lowercase_opening' });
      }
      const endM = /([\p{L}\p{M}]+)[.!?\u2026]*\s*$/u.exec(part);
      if (
        endM
        && Object.hasOwn(endings, endM[1])
        && !overlapsProtectedSpan(spans, endM.index, endM.index + endM[1].length)
      ) {
        const swapped = part.slice(0, endM.index) + endings[endM[1]] + part.slice(endM.index + endM[1].length);
        if (swapped !== part) candidates.push({ index: i, text: swapped, kind: 'colloquial_ending' });
      }
    }
    if (candidates.length) {
      const choice = candidates[pickIdx % candidates.length];
      const next = input.map((p, idx) => (idx === choice.index ? choice.text : p));
      if (claimsUnchanged(joined, next.join('\n'))) {
        return { bubbles: next, applied: choice.kind, editPlan: null, appendDelayMs: null };
      }
    }
  }

  return untouched;
}

const TRAILING_ABBREV_RE = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|Jr|Sr|St|vs|etc|e\.g|i\.e|TP|Q|P|ThS|TS|PGS|GS|BS|KS|CN|VN|USD|VND)\.$/i;
const TRAILING_URL_OR_DOMAIN_RE = /(?:https?:\/\/\S+|\b[a-z0-9-]+\.[a-z]{2,})\.$/i;

/**
 * Decoupled per-bubble casual trailing-dot softener (runs AFTER `applyHumanError`).
 * Drops a single formal full stop at the end of short casual chat bubbles while protecting:
 *   - ellipses (`..` / `...`), digits/decimals (`3.14.`), URLs/domains, abbreviations, code blocks, lists
 *   - serious / high-stakes / non-`plain_chat` turns
 *   - all protected claim tokens (`claimsUnchanged`)
 */
export function stripCasualTrailingDot(bubbles, {
  enabled = true,
  localePack = null,
  deliveryStyle = 'plain_chat',
  isSerious = false,
  isHighStakes = false,
  stance = 'collaborate',
  hardGuard = null,
} = {}) {
  const input = Array.isArray(bubbles) ? bubbles.map(String) : [String(bubbles ?? '')];
  const cfg = localePack?.softTrailingDot || { enabled: true, maxBubbleChars: 260, minBubbleChars: 2 };
  if (
    !enabled
    || cfg.enabled === false
    || deliveryStyle !== 'plain_chat'
    || isSerious
    || isHighStakes
    || hardGuard
    || stance === 'listen'
    || stance === 'execute'
  ) {
    return { bubbles: input, changed: false, strippedCount: 0 };
  }

  const maxChars = Math.max(40, Number(cfg.maxBubbleChars || 260));
  const minChars = Math.max(2, Number(cfg.minBubbleChars || 2));
  let strippedCount = 0;

  const out = input.map((raw) => {
    const trimmed = raw.trimEnd();
    if (!trimmed || trimmed.length < minChars || trimmed.length > maxChars) return raw;
    if (trimmed.includes('```') || HIGH_STAKES_FACT_RE.test(trimmed) || /(?:^|\n)\s*(?:[-*\u2022]|\d+[.)])\s+/.test(trimmed)) return raw;
    // Must end with a single ASCII full stop preceded by a letter, closing paren, or emoticon -- NOT `.` or digit or `:`
    if (!/[^\s.\d:/\\`]\.$/.test(trimmed)) return raw;
    if (TRAILING_ABBREV_RE.test(trimmed) || TRAILING_URL_OR_DOMAIN_RE.test(trimmed)) return raw;
    const candidate = trimmed.slice(0, -1);
    if (!claimsUnchanged(raw, candidate)) return raw;
    strippedCount += 1;
    return candidate;
  });

  return { bubbles: out, changed: strippedCount > 0, strippedCount };
}
