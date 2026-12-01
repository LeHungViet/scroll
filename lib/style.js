// SCROLL — machine-enforced `style:` block & voice-hook safety checks (v1.9 §43).
//
// Only keys with deterministic code enforcement are allowed inside `IDENTITY.style`:
//   bubbles    (integer >= 1): max outgoing message bubbles
//   max_chars  (integer >= 20): hard character ceiling (1 regenerate, else hold)
//   emoji      (integer >= 0): max emoji characters allowed (0 strips all emojis)
//   follow_up  (integer >= 0): max trailing follow-up questions allowed (0 strips filler follow-ups)
//
// Any other key (e.g. warmth, humor, tone) fails `scroll check` — prose tone belongs in SOUL.md
// or a voice plugin that translates settings into concrete wording without bare numeric sliders.
//
// Deterministic, zero dependencies, pure ASCII source. Node >= 20.
import { extractClaims, verifyClaimsInvariant } from './grounding.js';

export const DELIVERY_STYLES = Object.freeze(['plain_chat', 'rich_brief', 'room_announcement']);
const DELIVERY_STYLE_SET = new Set(DELIVERY_STYLES);

export function normalizeDeliveryStyle(raw, fallback = 'plain_chat') {
  const s = String(raw || '').trim().toLowerCase();
  if (DELIVERY_STYLE_SET.has(s)) return s;
  if (s === 'casual_dialogue') return 'plain_chat';
  if (s === 'curated_digest') return 'rich_brief';
  if (s === 'group_participatory') return 'room_announcement';
  return DELIVERY_STYLE_SET.has(fallback) ? fallback : 'plain_chat';
}

export function isAllowedUrl(url, allowedSchemes = ['http:', 'https:']) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return allowedSchemes.includes(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

function parseInlineNodes(line) {
  const src = String(line ?? '');
  const nodes = [];
  let i = 0;
  let buf = '';
  const flushText = () => {
    if (buf) {
      nodes.push({ type: 'text', value: buf });
      buf = '';
    }
  };
  while (i < src.length) {
    if (src[i] === '`') {
      const close = src.indexOf('`', i + 1);
      if (close > i + 1) {
        flushText();
        nodes.push({ type: 'inline_code', value: src.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }
    if (src[i] === '[') {
      const rest = src.slice(i);
      const m = /^\[([^\]\n]{1,180})\]\(([^\s)\n]{4,2048})\)/.exec(rest);
      if (m) {
        flushText();
        nodes.push({ type: 'link', label: m[1], url: m[2] });
        i += m[0].length;
        continue;
      }
    }
    if (src[i] === '*' && src[i + 1] === '*') {
      const close = src.indexOf('**', i + 2);
      if (close > i + 2 && !src.slice(i + 2, close).includes('\n')) {
        flushText();
        nodes.push({ type: 'bold', value: src.slice(i + 2, close) });
        i = close + 2;
        continue;
      }
    }
    if (src[i] === '_' && src[i + 1] === '_') {
      const prevChar = i > 0 ? src[i - 1] : '';
      const close = src.indexOf('__', i + 2);
      const nextChar = close >= 0 ? (src[close + 2] || '') : '';
      const inner = close > i + 2 ? src.slice(i + 2, close) : '';
      const isIdentifier = /[\w$]/.test(prevChar) || /[\w$]/.test(nextChar) || /^[A-Za-z0-9_]+$/.test(inner);
      if (close > i + 2 && !inner.includes('\n') && !isIdentifier) {
        flushText();
        nodes.push({ type: 'bold', value: inner });
        i = close + 2;
        continue;
      }
    }
    buf += src[i];
    i += 1;
  }
  flushText();
  return nodes;
}

export function parseSafeMarkdownAst(rawText) {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceOpen = /^```([A-Za-z0-9_+-]*)\s*$/.exec(line.trim());
    if (fenceOpen) {
      const lang = fenceOpen[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'fenced_code', lang, code: codeLines.join('\n') });
      continue;
    }
    if (!line.trim()) {
      blocks.push({ type: 'blank' });
      i += 1;
      continue;
    }
    const headingM = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingM) {
      blocks.push({ type: 'heading', level: headingM[1].length, inlines: parseInlineNodes(headingM[2].trim()) });
      i += 1;
      continue;
    }
    const listM = /^(\s*(?:[-*\u2022]|\d+[.)])\s+)(.+)$/.exec(line);
    if (listM) {
      blocks.push({ type: 'list_item', prefix: listM[1], inlines: parseInlineNodes(listM[2]) });
      i += 1;
      continue;
    }
    blocks.push({ type: 'paragraph', inlines: parseInlineNodes(line) });
    i += 1;
  }
  return { type: 'document', blocks };
}

export function transformAstForDeliveryStyle(ast, {
  deliveryStyle = 'plain_chat',
  maxBoldSpans = 12,
  allowedUrlSchemes = ['http:', 'https:'],
} = {}) {
  const mode = normalizeDeliveryStyle(deliveryStyle, 'plain_chat');
  const allowRich = mode === 'rich_brief' || mode === 'room_announcement';
  let boldCount = 0;
  const transformInlines = (inlines) => (Array.isArray(inlines) ? inlines : []).map((node) => {
    if (node.type === 'inline_code') return { ...node };
    if (node.type === 'link') {
      if (!isAllowedUrl(node.url, allowedUrlSchemes)) return { type: 'text', value: String(node.label || '') };
      return { ...node };
    }
    if (node.type === 'bold') {
      if (allowRich && boldCount < maxBoldSpans) {
        boldCount += 1;
        return { ...node };
      }
      return { type: 'text', value: String(node.value || '') };
    }
    if (node.type === 'italic') {
      if (allowRich) return { ...node };
      return { type: 'text', value: String(node.value || '') };
    }
    return { ...node };
  });
  const blocks = (ast?.blocks || []).map((b) => {
    if (b.type === 'fenced_code' || b.type === 'blank') return { ...b };
    if (b.type === 'heading') {
      const plainText = (b.inlines || []).map((n) => n.value || n.label || '').join('');
      if (allowRich && boldCount < maxBoldSpans) {
        boldCount += 1;
        return { type: 'paragraph', inlines: [{ type: 'bold', value: plainText }] };
      }
      return { type: 'paragraph', inlines: transformInlines(b.inlines) };
    }
    return { ...b, inlines: transformInlines(b.inlines) };
  });
  return { type: 'document', deliveryStyle: mode, blocks };
}

function serializeInlinesMarkdown(inlines) {
  return (inlines || []).map((n) => {
    if (n.type === 'inline_code') return `\`${n.value}\``;
    if (n.type === 'link') return `[${n.label}](${n.url})`;
    if (n.type === 'bold') return `**${n.value}**`;
    if (n.type === 'italic') return `*${n.value}*`;
    return String(n.value ?? '');
  }).join('');
}

export function serializeAstToMarkdown(ast) {
  return (ast?.blocks || []).map((b) => {
    if (b.type === 'blank') return '';
    if (b.type === 'fenced_code') return `\`\`\`${b.lang || ''}\n${b.code}\n\`\`\``;
    if (b.type === 'heading') return `${'#'.repeat(b.level || 2)} ${serializeInlinesMarkdown(b.inlines)}`;
    if (b.type === 'list_item') return `${b.prefix}${serializeInlinesMarkdown(b.inlines)}`;
    return serializeInlinesMarkdown(b.inlines);
  }).join('\n').trim();
}

export const ENFORCED_STYLE_KEYS = new Set(['bubbles', 'max_chars', 'emoji', 'follow_up']);
export const SPEAKS_AS_VALUES = new Set(['self', 'owner', 'org']);

// §51 (SCROLL 2.7) — machine-enforced `economy:` block inside `IDENTITY.md` frontmatter
export const ECONOMY_MODES = new Set(['outcome_only', 'balanced', 'detailed', 'off']);
export const ECONOMY_EFFORT_ROUTING = new Set(['fixed', 'auto']);
export const ECONOMY_LINK_MODES = new Set(['on_request', 'inline', 'always']);
export const ECONOMY_PROCESS_MODES = new Set(['suppress', 'allow']);
export const ECONOMY_ECHO_MODES = new Set(['strict', 'normal', 'off']);
export const ENFORCED_ECONOMY_KEYS = new Set([
  'mode',
  'effort_routing',
  'links',
  'process_narration',
  'echo_guard',
  'default_follow_up',
  'compress_llm',
  'max_chars_brief',
]);

export function validateEconomy(economy) {
  const errors = [];
  if (economy === undefined || economy === null) return { errors };
  if (typeof economy !== 'object' || Array.isArray(economy)) {
    return { errors: ['IDENTITY: economy must be a map { mode, effort_routing, links, process_narration, echo_guard, default_follow_up, compress_llm, max_chars_brief } (§51)'] };
  }
  for (const [k, v] of Object.entries(economy)) {
    if (!ENFORCED_ECONOMY_KEYS.has(k)) {
      errors.push(`IDENTITY: economy.${k} has no machine enforcement in code — allowed keys: [${[...ENFORCED_ECONOMY_KEYS].join(', ')}] (§51)`);
      continue;
    }
    if (k === 'mode' && !ECONOMY_MODES.has(String(v))) {
      errors.push(`IDENTITY: economy.mode "${v}" must be one of: ${[...ECONOMY_MODES].join(', ')} (§51)`);
    } else if (k === 'effort_routing' && !ECONOMY_EFFORT_ROUTING.has(String(v))) {
      errors.push(`IDENTITY: economy.effort_routing "${v}" must be one of: ${[...ECONOMY_EFFORT_ROUTING].join(', ')} (§51)`);
    } else if (k === 'links' && !ECONOMY_LINK_MODES.has(String(v))) {
      errors.push(`IDENTITY: economy.links "${v}" must be one of: ${[...ECONOMY_LINK_MODES].join(', ')} (§51)`);
    } else if (k === 'process_narration' && !ECONOMY_PROCESS_MODES.has(String(v))) {
      errors.push(`IDENTITY: economy.process_narration "${v}" must be one of: ${[...ECONOMY_PROCESS_MODES].join(', ')} (§51)`);
    } else if (k === 'echo_guard' && !ECONOMY_ECHO_MODES.has(String(v))) {
      errors.push(`IDENTITY: economy.echo_guard "${v}" must be one of: ${[...ECONOMY_ECHO_MODES].join(', ')} (§51)`);
    } else if (k === 'default_follow_up') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 2) {
        errors.push('IDENTITY: economy.default_follow_up must be an integer 0..2 (§51)');
      }
    } else if (k === 'compress_llm') {
      if (typeof v !== 'boolean') {
        errors.push('IDENTITY: economy.compress_llm must be a boolean (§51)');
      }
    } else if (k === 'max_chars_brief') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 80) {
        errors.push('IDENTITY: economy.max_chars_brief must be an integer >= 80 (§51)');
      }
    }
  }
  return { errors };
}

// Matches Unicode emoji pictographs/symbols (ASCII-safe Unicode property escape)
const EMOJI_RE = /\p{Extended_Pictographic}/gu;

// Detects bare numeric sliders leaked into prompt text (e.g. "warmth: 4/5", "humor = 3")
const BARE_SLIDER_RE = /\b(?:warmth|humor|playfulness|directness|agency|communion|initiative|verbosity|formality|empathy|tone)\s*[:=]\s*\d+(?:\s*\/\s*\d+)?\b/i;

export function hasBareNumericSlider(text) {
  return BARE_SLIDER_RE.test(String(text ?? ''));
}

export function validateStyle(style) {
  const errors = [];
  if (style === undefined || style === null) return { errors };
  if (typeof style !== 'object' || Array.isArray(style)) {
    return { errors: ['IDENTITY: style must be a map { bubbles, max_chars, emoji, follow_up }'] };
  }
  for (const [k, v] of Object.entries(style)) {
    if (!ENFORCED_STYLE_KEYS.has(k)) {
      errors.push(`IDENTITY: style.${k} has no machine enforcement in code — only [${[...ENFORCED_STYLE_KEYS].join(', ')}] are allowed; move qualitative tone to SOUL.md or a voice plugin`);
      continue;
    }
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      errors.push(`IDENTITY: style.${k} must be an integer`);
      continue;
    }
    if (k === 'bubbles' && v < 1) errors.push('IDENTITY: style.bubbles must be >= 1');
    if (k === 'max_chars' && v < 20) errors.push('IDENTITY: style.max_chars must be >= 20');
    if ((k === 'emoji' || k === 'follow_up') && v < 0) errors.push(`IDENTITY: style.${k} must be >= 0`);
  }
  return { errors };
}

function stripRedundantMarkdown(text, { deliveryStyle = 'plain_chat', maxBoldSpans = 12 } = {}) {
  const ast = parseSafeMarkdownAst(text);
  const transformed = transformAstForDeliveryStyle(ast, { deliveryStyle, maxBoldSpans });
  return {
    ast: transformed,
    text: serializeAstToMarkdown(transformed),
  };
}

function capEmojis(text, maxEmoji) {
  if (maxEmoji == null) return text;
  let seen = 0;
  return text.replace(EMOJI_RE, (m) => {
    seen++;
    return seen <= maxEmoji ? m : '';
  }).replace(/[ \t]{2,}/g, ' ').replace(/ +\n/g, '\n').trim();
}

// Strip trailing filler follow-up questions when follow_up === 0, ONLY if removing them
// drops ZERO structured claims (amounts, codes, dates, links), while preserving internal line breaks.
function capFollowUps(text, maxFollowUp) {
  if (maxFollowUp == null) return text;
  const src = String(text ?? '').trim();
  if (!src || !src.includes('?')) return src;
  const lines = src.split('\n');
  const outLines = [];
  let questionsKept = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      outLines.push('');
      continue;
    }
    // Keep bullet/list lines intact; only check trailing question sentences on prose lines
    if (/^[-•*]\s+|^\d+[.)]\s+/.test(trimmed)) {
      outLines.push(trimmed);
      continue;
    }
    const parts = trimmed.split(/(?<=[.!?])\s+/);
    const keptParts = [];
    for (const rawPart of parts) {
      const p = rawPart.trim();
      if (!p) continue;
      if (p.endsWith('?')) {
        const hasClaim = extractClaims(p).length > 0;
        if (!hasClaim && (outLines.length > 0 || keptParts.length > 0) && questionsKept >= maxFollowUp) continue;
        questionsKept++;
      }
      keptParts.push(p);
    }
    if (keptParts.length) outLines.push(keptParts.join(' '));
  }
  return outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function splitAndCapBubbles(text, maxBubbles) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [''];
  // Split bubbles on paragraph breaks (\n\n) first so multi-line bullet lists stay intact inside one bubble.
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).join('\n'))
    .filter(Boolean);
  const rawChunks = paragraphs.length > 1
    ? paragraphs
    : (normalized.includes('\n- ') || normalized.includes('\n• ') || normalized.includes('\n* ')
        ? [paragraphs[0]]
        : normalized.split('\n').map((x) => x.trim()).filter(Boolean));
  if (!rawChunks.length) return [''];
  if (!maxBubbles || rawChunks.length <= maxBubbles) return rawChunks;
  // Merge overflow chunks into the last allowed bubble with '\n' (NEVER space ' ' — preserves bullet line breaks!)
  const kept = rawChunks.slice(0, maxBubbles - 1);
  const tail = rawChunks.slice(maxBubbles - 1).join('\n');
  kept.push(tail);
  return kept;
}

// Machine-enforce `IDENTITY.style` + `deliveryStyle` AST rules without ever altering numbers,
// codes, dates, links, or fenced/inline source code.
export function enforceStyle(rawText, style = {}, opts = {}) {
  const original = String(rawText ?? '').trim();
  const s = style && typeof style === 'object' ? style : {};
  const deliveryStyle = normalizeDeliveryStyle(opts?.deliveryStyle ?? s.deliveryStyle, 'plain_chat');
  const maxBoldSpans = Number.isFinite(Number(opts?.maxBoldSpans)) ? Math.max(0, Number(opts.maxBoldSpans)) : 12;
  const requiredSourceLinks = Boolean(opts?.requiredSourceLinks);
  const linkPolicy = opts?.linkPolicy ? String(opts.linkPolicy).trim().toLowerCase() : null;
  const policyConflict = Boolean(requiredSourceLinks && linkPolicy === 'none')
    ? 'ERR_LINK_POLICY_CONFLICT: requiredSourceLinks=true cannot be combined with linkPolicy=none'
    : null;

  const styledPass = stripRedundantMarkdown(original, { deliveryStyle, maxBoldSpans });
  let cleaned = styledPass.text;
  if (typeof s.emoji === 'number') cleaned = capEmojis(cleaned, s.emoji);
  if (typeof s.follow_up === 'number') cleaned = capFollowUps(cleaned, s.follow_up);
  const bubbles = splitAndCapBubbles(cleaned, typeof s.bubbles === 'number' ? s.bubbles : null);
  const text = bubbles.join('\n');
  const inv = verifyClaimsInvariant(original, text);
  // Fail-safe: if formatting ever perturbed a claim, fall back to original text split cleanly
  const safeBubbles = inv.ok ? bubbles : splitAndCapBubbles(original, typeof s.bubbles === 'number' ? s.bubbles : null);
  const safeText = safeBubbles.join('\n');
  const overMaxChars = typeof s.max_chars === 'number' && safeText.length > s.max_chars;
  return {
    text: safeText,
    bubbles: safeBubbles,
    ast: styledPass.ast,
    deliveryStyle,
    policyConflict,
    chars: safeText.length,
    overMaxChars,
    needsRegenerate: overMaxChars,
    invariantOk: verifyClaimsInvariant(original, safeText).ok,
  };
}
