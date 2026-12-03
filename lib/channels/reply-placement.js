// SCROLL 2.26.2 -- Unified Agent Reply Placement & Semantic Reaction Palette (`scroll-reply-placement/1`).
// Zero-dep, pure ASCII source, Node >= 20.
//
// Solves forced thread-burying across multi-agent group channels while keeping deep tasks tidy:
//   - 4 deterministic placement modes (`smart` | `channel` | `thread` | `broadcast`)
//   - 4-layer policy cascade aligned with SCROLL sec 71 (`scroll-policy/1` extensions)
//   - Expanded semantic reaction icon palette (extensible data map; never hardcoded to 1 icon)
//   - Multilingual indirect-mention courtesy classifier (EN/VI/KO/ID; zero hardcoded names)
//   - SCROLL sec 13 Region C (user-turn) directive builder (keeps Region A systemPrompt frozen)

export const SCROLL_REPLY_PLACEMENT_VERSION = 'scroll-reply-placement/1';
export const SCROLL_REPLY_PLACEMENT_EXTENSION_KEY = 'w24.reply_placement';

export const REPLY_PLACEMENT_MODES = Object.freeze([
  'smart',
  'channel',
  'thread',
  'broadcast',
]);

export const CHANNEL_REPLY_PLACEMENT_MODES = Object.freeze([
  'inherit',
  ...REPLY_PLACEMENT_MODES,
]);

export const INDIRECT_MENTION_STYLES = Object.freeze([
  'brief_ack_or_react',
  'react_only',
  'normal',
]);

/**
 * Canonical semantic reaction icon palette (data-driven & overridable per workspace/channel/agent).
 * Pure ASCII via `String.fromCodePoint` for zero-encoding drift across platforms.
 */
export const DEFAULT_SEMANTIC_REACTION_PALETTE = Object.freeze({
  greeting: String.fromCodePoint(0x1f44b), // waving hand (intro, welcome, indirect mention)
  ack: String.fromCodePoint(0x1f440), // eyes (reading / seen / noticed)
  noted: String.fromCodePoint(0x1fae1), // saluting face (noted / roger / standing by)
  agree: String.fromCodePoint(0x1f44d), // thumbs up (confirmed / approved / LGTM)
  done: String.fromCodePoint(0x2705), // check mark (completed / fixed / verified)
  working: String.fromCodePoint(0x1f50d), // magnifying glass (checking / investigating)
  in_progress: String.fromCodePoint(0x23f3), // hourglass (running longer task)
  thanks: String.fromCodePoint(0x1f64f), // folded hands (thanks / appreciation)
  celebrate: String.fromCodePoint(0x1f389), // party popper (launch / milestone / win)
  idea: String.fromCodePoint(0x1f4a1), // light bulb (suggestion / insight)
  warning: String.fromCodePoint(0x26a0, 0xfe0f), // warning (risk / caution / needs attention)
  error: String.fromCodePoint(0x274c), // cross mark (failed / blocked)
  question: String.fromCodePoint(0x2753), // question mark (needs clarification)
});

export const SEMANTIC_REACTION_INTENTS = Object.freeze(
  Object.keys(DEFAULT_SEMANTIC_REACTION_PALETTE),
);

export const DEFAULT_REPLY_PLACEMENT_POLICY = Object.freeze({
  mode: 'smart',
  inlineQuote: true,
  threadThresholdChars: 1200,
  a2aAutoThreadAfterTurns: 2,
  autoThreadMinMembers: 25,
  indirectMentionStyle: 'brief_ack_or_react',
  reactionPalette: DEFAULT_SEMANTIC_REACTION_PALETTE,
});

const HEX64_RE = /^[0-9a-f]{64}$/i;
const INTENT_KEY_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const CTRL_CHARS_RE = /[\x00-\x1f\x7f]/g;

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function cleanHex64(val) {
  const s = String(val || '').trim().toLowerCase();
  return HEX64_RE.test(s) ? s : null;
}

function sanitizeReactionIcon(raw) {
  const s = String(raw || '').replace(CTRL_CHARS_RE, '').trim();
  if (!s || s.length > 16) return '';
  return s;
}

function foldAscii(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/gi, 'd')
    .toLowerCase();
}

/**
 * Sanitize and merge a custom semantic reaction palette on top of a base palette.
 * Custom semantic intents (matching `^[a-z][a-z0-9_-]{1,31}$`) are preserved alongside core intents.
 */
export function normalizeReactionPalette(
  raw,
  base = DEFAULT_SEMANTIC_REACTION_PALETTE,
) {
  const out = { ...(base || DEFAULT_SEMANTIC_REACTION_PALETTE) };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const entries = Object.entries(raw).slice(0, 64);
    for (const [k, v] of entries) {
      const key = String(k || '').trim().toLowerCase();
      if (!INTENT_KEY_RE.test(key)) continue;
      const icon = sanitizeReactionIcon(v);
      if (icon) out[key] = icon;
    }
  }
  return Object.freeze(out);
}

/**
 * Normalize a single Reply Placement policy layer with safe system ceilings.
 * Accepts either camelCase or snake_case keys for cross-surface JSON compatibility.
 */
export function normalizeReplyPlacementPolicy(
  raw = null,
  { base = DEFAULT_REPLY_PLACEMENT_POLICY, allowInherit = false } = {},
) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const fallback = base || DEFAULT_REPLY_PLACEMENT_POLICY;

  const rawMode = String(src.mode ?? '').trim().toLowerCase();
  const validModes = allowInherit
    ? CHANNEL_REPLY_PLACEMENT_MODES
    : REPLY_PLACEMENT_MODES;
  const mode = validModes.includes(rawMode) ? rawMode : fallback.mode;

  const rawInlineQuote = src.inlineQuote ?? src.inline_quote;
  const inlineQuote =
    typeof rawInlineQuote === 'boolean'
      ? rawInlineQuote
      : fallback.inlineQuote;

  const threadThresholdChars = clampInt(
    src.threadThresholdChars ?? src.thread_threshold_chars,
    fallback.threadThresholdChars,
    200,
    20_000,
  );

  const a2aAutoThreadAfterTurns = clampInt(
    src.a2aAutoThreadAfterTurns ?? src.a2a_auto_thread_after_turns,
    fallback.a2aAutoThreadAfterTurns,
    1,
    20,
  );

  const autoThreadMinMembers = clampInt(
    src.autoThreadMinMembers ?? src.auto_thread_min_members,
    fallback.autoThreadMinMembers,
    0,
    10_000,
  );

  const rawIndirect = String(
    src.indirectMentionStyle ?? src.indirect_mention_style ?? '',
  )
    .trim()
    .toLowerCase();
  const indirectMentionStyle = INDIRECT_MENTION_STYLES.includes(rawIndirect)
    ? rawIndirect
    : fallback.indirectMentionStyle;

  const reactionPalette = normalizeReactionPalette(
    src.reactionPalette ?? src.reaction_palette,
    fallback.reactionPalette || DEFAULT_SEMANTIC_REACTION_PALETTE,
  );

  return Object.freeze({
    version: SCROLL_REPLY_PLACEMENT_VERSION,
    mode,
    inlineQuote,
    threadThresholdChars,
    a2aAutoThreadAfterTurns,
    autoThreadMinMembers,
    indirectMentionStyle,
    reactionPalette,
  });
}

function extractScrollExtension(scrollPolicyExtensions) {
  if (!scrollPolicyExtensions || typeof scrollPolicyExtensions !== 'object') {
    return null;
  }
  const entry =
    scrollPolicyExtensions[SCROLL_REPLY_PLACEMENT_EXTENSION_KEY] ??
    scrollPolicyExtensions['scroll.reply_placement'] ??
    null;
  if (!entry || typeof entry !== 'object') return null;
  // Support both `{ crit, value: {...} }` envelope and flat object
  return entry.value && typeof entry.value === 'object' ? entry.value : entry;
}

/**
 * 4-layer policy cascade aligned with SCROLL sec 71 (`scroll-policy/1`):
 *   System Default -> Workspace Policy -> Channel Policy -> Agent Override (or SCROLL extension).
 * Any layer with `mode: 'inherit'` defers its mode cleanly to the layer below while still
 * allowing optional config overrides.
 */
export function resolveEffectiveReplyPlacementPolicy({
  systemDefault = DEFAULT_REPLY_PLACEMENT_POLICY,
  workspacePolicy = null,
  channelPolicy = null,
  agentOverride = null,
  scrollPolicyExtensions = null,
} = {}) {
  let effective = normalizeReplyPlacementPolicy(systemDefault, {
    base: DEFAULT_REPLY_PLACEMENT_POLICY,
  });

  const applyLayer = (layer) => {
    if (!layer || typeof layer !== 'object') return;
    const rawMode = String(layer.mode ?? '').trim().toLowerCase();
    const nextLayer =
      !rawMode || rawMode === 'inherit'
        ? { ...layer, mode: effective.mode }
        : layer;
    effective = normalizeReplyPlacementPolicy(nextLayer, { base: effective });
  };

  applyLayer(workspacePolicy);
  applyLayer(channelPolicy);
  applyLayer(agentOverride);
  applyLayer(extractScrollExtension(scrollPolicyExtensions));

  return effective;
}

const SEMANTIC_INTENT_DETECTORS = Object.freeze([
  [
    'celebrate',
    /\b(?:congrats|congratulations|awesome|shipped|launched|milestone|birthday|chuc\s+mung|tuyet\s+voi|ngon\s+lanh|thanh\s+cong|ra\s+mat)\b/i,
  ],
  [
    'thanks',
    /\b(?:thank\s+you|thanks|thx|appreciate|cam\s+on|tks|merci|gamsahamnida|terima\s+kasih)\b/i,
  ],
  [
    'done',
    /\b(?:done|fixed|resolved|verified|passed|merged|deployed|da\s+xong|xong\s+roi|da\s+sua|da\s+fix|hoan\s+thanh)\b/i,
  ],
  [
    'error',
    /\b(?:failed|broken|crash|blocked|outage|incident|loi\s+nang|khong\s+chay|sap|chet\s+roi)\b/i,
  ],
  [
    'warning',
    /\b(?:warning|careful|caution|risk|urgent|alert|canh\s+bao|chu\s+y|rui\s+ro|khan\s+cap)\b/i,
  ],
  [
    'working',
    /\b(?:checking|investigating|debugging|looking\s+into|dang\s+kiem\s+tra|dang\s+xem|dang\s+check)\b/i,
  ],
  [
    'agree',
    /\b(?:agreed|approved|lgtm|confirmed|sounds\s+good|ok\s+deal|dong\s+y|chot|duyet|chuan\s+roi)\b/i,
  ],
  [
    'idea',
    /\b(?:idea|suggestion|proposal|what\s+if|de\s+xuat|y\s+tuong|goi\s+y)\b/i,
  ],
  [
    'greeting',
    /\b(?:hello|hi|hey|welcome|good\s+morning|xin\s+chao|chao\s+mung|chao\s+ca\s+nha|gioi\s+thieu|yeu\s+cau\b.*\bo\s+day|ask\b.*\bhere|tag\b.*\bhere)\b/i,
  ],
  [
    'noted',
    /\b(?:noted|roger|got\s+it|understood|da\s+ro|da\s+nam|ghi\s+nhan|ok\s+em|ok\s+anh)\b/i,
  ],
  [
    'question',
    /\?$/,
  ],
]);

/**
 * Resolve a semantic reaction icon from the effective palette (never hardcoded to a single icon).
 * Supports direct semantic intent keys (`greeting`, `done`, `warning`, ...) and automatic
 * multilingual intent inference from message text.
 */
export function resolveSemanticReaction(
  intent = '',
  { palette = DEFAULT_SEMANTIC_REACTION_PALETTE, text = '', fallbackIntent = 'ack' } = {},
) {
  const effectivePalette = normalizeReactionPalette(palette);
  const directKey = String(intent || '').trim().toLowerCase();
  if (directKey && Object.prototype.hasOwnProperty.call(effectivePalette, directKey)) {
    return {
      intent: directKey,
      emoji: effectivePalette[directKey],
      source: 'explicit',
    };
  }

  const folded = foldAscii(text).trim();
  if (folded) {
    for (const [key, rx] of SEMANTIC_INTENT_DETECTORS) {
      if (rx.test(folded) && effectivePalette[key]) {
        return {
          intent: key,
          emoji: effectivePalette[key],
          source: 'inferred',
        };
      }
    }
  }

  const fbKey = String(fallbackIntent || 'ack').trim().toLowerCase();
  const resolvedKey = Object.prototype.hasOwnProperty.call(effectivePalette, fbKey)
    ? fbKey
    : 'ack';
  return {
    intent: resolvedKey,
    emoji: effectivePalette[resolvedKey] || DEFAULT_SEMANTIC_REACTION_PALETTE.ack,
    source: 'fallback',
  };
}

// Patterns indicating a human is talking TO another human ABOUT an agent (intro / handoff / FYI),
// rather than issuing a direct task to the agent itself.
const INDIRECT_INTRO_PATTERNS = Object.freeze([
  /\b(?:co\s+the\s+(?:yeu\s+cau|nho|hoi|tag|goi|dung)|nho\s+@?\w+\s+o\s+day|cu\s+(?:hoi|nho|tag|goi)\b.*\bo\s+day)\b/i,
  /\b(?:you\s+can\s+(?:ask|ping|tag|use|request)|feel\s+free\s+to\s+(?:ask|ping|tag)|can\s+(?:ask|request|ping)\b.*\bhere)\b/i,
  /\b(?:bisa\s+(?:tanya|minta|tag)\b.*\bdi\s+sini|silakan\s+(?:tanya|tag))\b/i,
  /\b(?:here\s+is|meet|introducing|gioi\s+thieu)\b/i,
]);

const DIRECT_TASK_IMPERATIVE_RE =
  /\b(?:please|fix|check|run|build|deploy|review|summarize|explain|create|update|delete|search|find|list|show|help\s+me|kiem\s+tra|tom\s+tat|sua|chay|tao|tim|xem\s+giup|lam\s+giup|phan\s+tich)\b|\?/i;

/**
 * Detect when a group message mentions an agent in the third person (e.g., introducing the agent
 * to a teammate: "<Name>, you can ask @Agent here") without issuing a direct executable request.
 */
export function classifyIndirectMention({
  text = '',
  isGroup = false,
  mentionsBot = false,
  isDirectReplyToBot = false,
} = {}) {
  if (!isGroup || !mentionsBot || isDirectReplyToBot) {
    return { isIndirect: false, intent: 'ack' };
  }
  const folded = foldAscii(text).trim();
  if (!folded || folded.length > 260) {
    return { isIndirect: false, intent: 'ack' };
  }
  const matchesIntro = INDIRECT_INTRO_PATTERNS.some((rx) => rx.test(folded));
  if (!matchesIntro) {
    return { isIndirect: false, intent: 'ack' };
  }
  // If the message also asks a concrete question or gives a direct task verb, treat as direct.
  if (DIRECT_TASK_IMPERATIVE_RE.test(folded)) {
    return { isIndirect: false, intent: 'working' };
  }
  return { isIndirect: true, intent: 'greeting' };
}

/**
 * Build a safe, single-line inline quote excerpt capped to `maxChars`.
 */
export function sanitizeQuoteExcerpt(raw, maxChars = 100) {
  const cap = Math.max(20, Math.min(240, Number(maxChars) || 100));
  const clean = String(raw || '')
    .replace(CTRL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= cap) return clean;
  return `${chars.slice(0, cap - 1).join('').trimEnd()}...`;
}

/**
 * Deterministic Reply Placement Resolver (`scroll-reply-placement/1`).
 *
 * Returns exact transport parameters (`rootId`, `replyTo`, `quoteId`, `quoteExcerpt`,
 * `broadcastToChannel`, `recommendedReaction`, `shouldReactOnly`) shared by Native AP,
 * Guest Sessions, Bot Room / SCROLL hosts, and Local Agents.
 */
export function resolveReplyPlacement({
  isDm = false,
  isGroup = !isDm,
  triggerEventId = null,
  threadRootId = null,
  policy = DEFAULT_REPLY_PLACEMENT_POLICY,
  contentLength = 0,
  a2aTurnCount = 0,
  memberCount = 0,
  userRequestedThread = false,
  userRequestedChannel = false,
  isLongRunning = false,
  isIndirectMention = false,
  indirectIntent = 'greeting',
  quoteExcerpt = '',
} = {}) {
  const eff = normalizeReplyPlacementPolicy(policy);
  const triggerId = cleanHex64(triggerEventId);
  const existingRoot = cleanHex64(threadRootId);
  const cleanExcerpt = sanitizeQuoteExcerpt(quoteExcerpt, 100);
  const reaction = isIndirectMention
    ? resolveSemanticReaction(indirectIntent, {
        palette: eff.reactionPalette,
        text: quoteExcerpt,
        fallbackIntent: 'greeting',
      })
    : null;
  const shouldReactOnly =
    Boolean(isIndirectMention) && eff.indirectMentionStyle === 'react_only';

  // 1. 1-1 DM: always match where the person wrote (top-level unless inside a DM thread).
  if (isDm || !isGroup) {
    if (existingRoot) {
      return Object.freeze({
        placement: 'thread',
        rootId: existingRoot,
        replyTo: triggerId || existingRoot,
        quoteId: null,
        quoteExcerpt: '',
        broadcastToChannel: false,
        reason: 'dm_existing_thread',
        shouldReactOnly: false,
        recommendedReaction: null,
      });
    }
    return Object.freeze({
      placement: 'channel',
      rootId: null,
      replyTo: null,
      quoteId: null,
      quoteExcerpt: '',
      broadcastToChannel: false,
      reason: 'dm_top_level',
      shouldReactOnly: false,
      recommendedReaction: null,
    });
  }

  // 2. Group message ALREADY inside an existing thread: stay inside that thread unless user asks for main channel.
  if (existingRoot && !userRequestedChannel) {
    return Object.freeze({
      placement: 'thread',
      rootId: existingRoot,
      replyTo: triggerId || existingRoot,
      quoteId: null,
      quoteExcerpt: '',
      broadcastToChannel: false,
      reason: 'existing_thread',
      shouldReactOnly: false,
      recommendedReaction: reaction,
    });
  }

  // 3. Explicit user override on a top-level group message.
  if (userRequestedThread && triggerId) {
    return Object.freeze({
      placement: 'thread',
      rootId: triggerId,
      replyTo: triggerId,
      quoteId: null,
      quoteExcerpt: '',
      broadcastToChannel: false,
      reason: 'user_requested_thread',
      shouldReactOnly: false,
      recommendedReaction: reaction,
    });
  }
  if (userRequestedChannel) {
    const useQuote = eff.inlineQuote && Boolean(triggerId);
    return Object.freeze({
      placement: useQuote ? 'channel_quote' : 'channel',
      rootId: null,
      replyTo: null,
      quoteId: useQuote ? triggerId : null,
      quoteExcerpt: useQuote ? cleanExcerpt : '',
      broadcastToChannel: false,
      reason: 'user_requested_channel',
      shouldReactOnly,
      recommendedReaction: reaction,
    });
  }

  // 4. Policy mode evaluation on a top-level group message.
  if (eff.mode === 'thread' && triggerId) {
    return Object.freeze({
      placement: 'thread',
      rootId: triggerId,
      replyTo: triggerId,
      quoteId: null,
      quoteExcerpt: '',
      broadcastToChannel: false,
      reason: 'policy_thread',
      shouldReactOnly,
      recommendedReaction: reaction,
    });
  }

  if (eff.mode === 'broadcast' && triggerId) {
    return Object.freeze({
      placement: 'broadcast',
      rootId: triggerId,
      replyTo: triggerId,
      quoteId: eff.inlineQuote ? triggerId : null,
      quoteExcerpt: eff.inlineQuote ? cleanExcerpt : '',
      broadcastToChannel: true,
      reason: 'policy_broadcast',
      shouldReactOnly,
      recommendedReaction: reaction,
    });
  }

  if (eff.mode === 'channel') {
    const useQuote = eff.inlineQuote && Boolean(triggerId);
    return Object.freeze({
      placement: useQuote ? 'channel_quote' : 'channel',
      rootId: null,
      replyTo: null,
      quoteId: useQuote ? triggerId : null,
      quoteExcerpt: useQuote ? cleanExcerpt : '',
      broadcastToChannel: false,
      reason: isIndirectMention ? 'channel_indirect_mention' : 'policy_channel',
      shouldReactOnly,
      recommendedReaction: reaction,
    });
  }

  // 5. `smart` mode (recommended global default): Main-First + Inline Quote, escalate to Thread ONLY when deep.
  const chars = Math.max(0, Number(contentLength) || 0);
  const a2a = Math.max(0, Number(a2aTurnCount) || 0);
  const members = Math.max(0, Number(memberCount) || 0);

  if (triggerId) {
    if (a2a >= eff.a2aAutoThreadAfterTurns) {
      return Object.freeze({
        placement: 'thread',
        rootId: triggerId,
        replyTo: triggerId,
        quoteId: null,
        quoteExcerpt: '',
        broadcastToChannel: false,
        reason: 'smart_a2a_depth',
        shouldReactOnly: false,
        recommendedReaction: reaction,
      });
    }
    if (chars > eff.threadThresholdChars) {
      return Object.freeze({
        placement: 'thread',
        rootId: triggerId,
        replyTo: triggerId,
        quoteId: null,
        quoteExcerpt: '',
        broadcastToChannel: false,
        reason: 'smart_length_threshold',
        shouldReactOnly: false,
        recommendedReaction: reaction,
      });
    }
    if (isLongRunning) {
      return Object.freeze({
        placement: 'thread',
        rootId: triggerId,
        replyTo: triggerId,
        quoteId: null,
        quoteExcerpt: '',
        broadcastToChannel: false,
        reason: 'smart_long_task',
        shouldReactOnly: false,
        recommendedReaction: reaction,
      });
    }
    if (
      eff.autoThreadMinMembers > 0 &&
      members >= eff.autoThreadMinMembers &&
      !isIndirectMention
    ) {
      return Object.freeze({
        placement: 'thread',
        rootId: triggerId,
        replyTo: triggerId,
        quoteId: null,
        quoteExcerpt: '',
        broadcastToChannel: false,
        reason: 'smart_large_channel',
        shouldReactOnly: false,
        recommendedReaction: reaction,
      });
    }
  }

  const useQuote = eff.inlineQuote && Boolean(triggerId);
  return Object.freeze({
    placement: useQuote ? 'channel_quote' : 'channel',
    rootId: null,
    replyTo: null,
    quoteId: useQuote ? triggerId : null,
    quoteExcerpt: useQuote ? cleanExcerpt : '',
    broadcastToChannel: false,
    reason: isIndirectMention ? 'smart_indirect_mention' : 'smart_main_channel',
    shouldReactOnly,
    recommendedReaction: reaction,
  });
}

/**
 * Format the semantic reaction palette as a concise, machine-generated legend for agent prompts
 * or discovery manifests (zero hardcoded single icon).
 */
export function formatSemanticReactionLegend(
  palette = DEFAULT_SEMANTIC_REACTION_PALETTE,
) {
  const eff = normalizeReactionPalette(palette);
  return Object.entries(eff)
    .map(([intent, emoji]) => `${intent}=${emoji}`)
    .join(', ');
}

/**
 * Build a compact SCROLL sec 13 Region C (user-turn) directive for ACP / Local Agents.
 * Keeping volatile per-channel placement directives in Region C preserves Region A prefixHash caching.
 */
export function buildReplyPlacementRegionCDirective(
  decision,
  { policy = DEFAULT_REPLY_PLACEMENT_POLICY } = {},
) {
  if (!decision || typeof decision !== 'object') return '';
  const eff = normalizeReplyPlacementPolicy(policy);
  const lines = ['[SCROLL_REPLY_PLACEMENT]'];
  if (decision.placement === 'channel' || decision.placement === 'channel_quote') {
    lines.push(
      'Reply placement: MAIN CHANNEL (top-level). Do NOT pass `--reply-to` or open a hidden sub-thread unless your reply is a long multi-step report (> ' +
        String(eff.threadThresholdChars) +
        ' chars) or the user explicitly asks for a thread.',
    );
  } else if (decision.placement === 'broadcast') {
    lines.push(
      'Reply placement: THREAD + CHANNEL SUMMARY. Keep detailed steps in the thread and post a brief 1-2 line outcome in the main channel.',
    );
  } else {
    lines.push(
      'Reply placement: THREAD' +
        (decision.rootId ? ` (root: ${decision.rootId})` : '') +
        '. Keep this multi-turn/deep conversation inside the active thread.',
    );
  }
  if (decision.recommendedReaction) {
    lines.push(
      `Indirect mention detected: respond with a warm 1-line ack in the main channel or react with ${decision.recommendedReaction.emoji} (${decision.recommendedReaction.intent}) instead of opening a thread.`,
    );
  }
  lines.push(`Semantic reactions: ${formatSemanticReactionLegend(eff.reactionPalette)}`);
  lines.push('[/SCROLL_REPLY_PLACEMENT]');
  return lines.join('\n');
}
