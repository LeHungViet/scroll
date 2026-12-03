// SCROLL 2.8 -- Channel-Agnostic Group Trigger & Debounce Policy.
// Single source of truth shared by `@agentpro/scroll`, `@agentpro/scroll/chat`,
// `@agentpro/scroll-telegram`, and any Managed Host (e.g., Bot Room).
//
// Reads cleanly from signed Agent Pack `manifest.channelPolicy` (zero hardcode in hosts).

export const GROUP_POLICIES = Object.freeze(['mention', 'smart', 'all', 'off']);

export const DEFAULT_CHANNEL_POLICY = Object.freeze({
  groupPolicy: 'mention',
  allowGroups: true,
  activeLatchEnabled: true,
  activeLatchWindowMs: 240_000,
  mentionPatterns: Object.freeze([]),
  softAliasPatterns: Object.freeze([]),
  softAliasLabels: Object.freeze([]),
  debounceQuietMs: 3000,
  debounceMaxWaitMs: 12_000,
  debounceFastPathPattern: null,
});

function cleanPatternList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (item instanceof RegExp) {
      out.push(item.source);
    } else if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

function cleanStringList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((x) => String(x ?? '').trim())
    .filter(Boolean);
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileRegexList(patterns) {
  const out = [];
  for (const raw of patterns || []) {
    if (raw instanceof RegExp) {
      out.push(raw);
      continue;
    }
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      out.push(new RegExp(raw, 'iu'));
    } catch {
      try {
        out.push(new RegExp(raw, 'i'));
      } catch {
        // Ignore malformed pattern rather than crashing the host loop.
      }
    }
  }
  return out;
}

export function normalizeChannelPolicy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawPolicy = String(src.groupPolicy || DEFAULT_CHANNEL_POLICY.groupPolicy).trim().toLowerCase();
  const groupPolicy = GROUP_POLICIES.includes(rawPolicy) ? rawPolicy : 'mention';
  const allowGroups = src.allowGroups === false ? false : true;
  const activeLatchEnabled = src.activeLatchEnabled === false ? false : true;
  const latchNum = Number(src.activeLatchWindowMs);
  const activeLatchWindowMs = Number.isFinite(latchNum) && latchNum >= 0
    ? Math.min(900_000, Math.round(latchNum))
    : DEFAULT_CHANNEL_POLICY.activeLatchWindowMs;
  const quietNum = Number(src.debounceQuietMs);
  const maxWaitNum = Number(src.debounceMaxWaitMs);
  const debounceQuietMs = Number.isFinite(quietNum) && quietNum >= 0
    ? Math.min(60_000, Math.round(quietNum))
    : DEFAULT_CHANNEL_POLICY.debounceQuietMs;
  const debounceMaxWaitMs = Number.isFinite(maxWaitNum) && maxWaitNum >= 0
    ? Math.max(debounceQuietMs, Math.min(120_000, Math.round(maxWaitNum)))
    : Math.max(debounceQuietMs, DEFAULT_CHANNEL_POLICY.debounceMaxWaitMs);

  let debounceFastPathPattern = null;
  if (src.debounceFastPathPattern instanceof RegExp) {
    debounceFastPathPattern = src.debounceFastPathPattern.source;
  } else if (typeof src.debounceFastPathPattern === 'string' && src.debounceFastPathPattern.trim()) {
    debounceFastPathPattern = src.debounceFastPathPattern.trim();
  }

  return {
    groupPolicy,
    allowGroups,
    activeLatchEnabled,
    activeLatchWindowMs,
    mentionPatterns: cleanPatternList(src.mentionPatterns),
    softAliasPatterns: cleanPatternList(src.softAliasPatterns),
    softAliasLabels: cleanStringList(src.softAliasLabels),
    debounceQuietMs,
    debounceMaxWaitMs,
    debounceFastPathPattern,
  };
}

export function compileGroupPolicy(raw = {}) {
  const norm = normalizeChannelPolicy(raw);
  const mentionRegexes = compileRegexList(norm.mentionPatterns);
  const softAliasRegexes = compileRegexList(norm.softAliasPatterns);
  let fastPathRegex = null;
  if (norm.debounceFastPathPattern) {
    const compiled = compileRegexList([norm.debounceFastPathPattern]);
    fastPathRegex = compiled[0] || null;
  }
  return Object.freeze({
    ...norm,
    mentionRegexes: Object.freeze(mentionRegexes),
    softAliasRegexes: Object.freeze(softAliasRegexes),
    fastPathRegex,
  });
}

export function stripBotMention(text, botUsername = '') {
  const raw = String(text ?? '');
  const uname = String(botUsername || '').replace(/^@+/, '').trim();
  if (!uname || !raw) return raw.trim();
  const rx = new RegExp(`(?:^|(?<=\\s))@${escapeRegExp(uname)}(?=$|[\\s,:;.!?])`, 'ig');
  const stripped = raw.replace(rx, '').replace(/\s+([,:;.!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  return stripped || raw.trim();
}

const BARE_GROUP_ACK_RE = /^\s*(?:ok+|oke+|okay|k+|kk+|uh+|uhm+|\u1eeb+|\u1edd+|\u1eb7+|haha+|hehe+|hihi+|kkk+|lol|lmao|nice|cool|thanks|tks|thks|ty|c\u1ea3m\s*\u01a1n|cam\s*on|\u0111\u01b0\u1ee3c\s*r\u1ed3i|dc\s*r|r\u1ed3i|xong|noted|got\s*it|[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\s]+)\s*[.!~]*\s*$/iu;
// Generic leading vocative pattern (e.g. "Name oi ...", "em Name oi ...", "hey Name, ...")
// Evaluated ONLY AFTER this bot's own @mention / mentionPatterns / softAliasPatterns did NOT match,
// so any leading named vocative clearly addresses another human or peer bot (zero hardcoded names!).
const LEADING_OTHER_VOCATIVE_RE = /^(?:(?:\u00ea|e|hey|hi|yo|al\u00f4|alo|n\u00e0y|nay)\s+)?(?:(?:anh|a|ch\u1ecb|c|em|b\u1ea1n|b\u00e9|bot|\u00f4ng|b\u00e0|s\u1ebfp)\s+)?[\p{L}][\p{L}\p{N}_.-]{0,18}(?:\s+[\p{L}][\p{L}\p{N}_.-]{0,14})?\s+(?:\u01a1i|oi)(?=$|[\s,:.!?])/iu;
const LEADING_NON_OTHER_VOCATIVE_RE = /^(?:(?:\u00ea|e|hey|hi|yo|al\u00f4|alo|n\u00e0y|nay|\u00f4i|oi)\s+)?(?:em|e|b\u00e9|bot|tr\u1eddi|troi|ch\u00faa|chua|m\u1eb9|me|m\u1ecdi\s+ng\u01b0\u1eddi|moi\s+nguoi|c\u1ea3\s+nh\u00e0|ca\s+nha|team|mn)\s+(?:\u01a1i|oi)(?=$|[\s,:.!?])/iu;

export function isBareGroupAck(text) {
  const s = String(text ?? '').trim();
  if (!s) return true;
  if (s.includes('?')) return false;
  return s.length <= 24 && BARE_GROUP_ACK_RE.test(s);
}

export function isDirectedAtOther({
  text = '',
  botUsername = '',
  botUserId = '',
  replyToUserId = '',
  replyToUsername = '',
  replyToIsBot = false,
} = {}) {
  const uname = String(botUsername || '').replace(/^@+/, '').trim().toLowerCase();
  const bId = botUserId != null ? String(botUserId).trim() : '';
  const rId = replyToUserId != null ? String(replyToUserId).trim() : '';
  const rUname = String(replyToUsername || '').replace(/^@+/, '').trim().toLowerCase();

  // Direct reply to a different user or different bot in the room
  if (rId && bId && rId !== bId) return true;
  if (!bId && rUname && uname && rUname !== uname) return true;
  if (!bId && !replyToIsBot && (rId || rUname)) return true;

  // Explicit @mention of someone else anywhere in the message (structural platform handle,
  // excluding email addresses, and ONLY when this bot is NOT also mentioned).
  const trimmed = String(text || '').trim();
  const mentionsSelf = uname
    ? new RegExp(`(?:^|[^a-z0-9_.+-])@${escapeRegExp(uname)}(?=$|[^a-z0-9_])`, 'i').test(trimmed)
    : false;
  if (!mentionsSelf) {
    const atMatches = [...trimmed.matchAll(/(?:^|(?<=[\s([{"'\u201c\u2018]))@([a-z0-9_]{2,64})(?=$|[\s,.:;!?)\]}"'\u201d\u2019])/gi)];
    if (atMatches.length > 0) {
      const hasOtherHandle = atMatches.some((m) => {
        const target = String(m[1] || '').toLowerCase();
        return target && (!uname || target !== uname);
      });
      if (hasOtherHandle) return true;
    }
  }

  // Starts with a named vocative ("AT oi ...", "Hung oi ...") that did NOT match this bot's own aliases
  // (allow generic "em oi" / "bot oi" / exclamations like "troi oi" / group-wide "moi nguoi oi")
  if (LEADING_OTHER_VOCATIVE_RE.test(trimmed) && !LEADING_NON_OTHER_VOCATIVE_RE.test(trimmed)) {
    return true;
  }
  return false;
}

export function evaluateGroupTrigger({
  policy = DEFAULT_CHANNEL_POLICY,
  isGroup = false,
  text = '',
  botUsername = '',
  botUserId = '',
  replyToUserId = '',
  replyToUsername = '',
  replyToIsBot = false,
  hasPendingBurst = false,
} = {}) {
  if (!isGroup) {
    return { trigger: true, reason: 'dm', triggerKind: 'dm' };
  }

  const compiled = Array.isArray(policy?.mentionRegexes)
    ? policy
    : compileGroupPolicy(policy);

  const rawText = String(text || '');
  const trimmed = rawText.trim();
  const uname = String(botUsername || '').replace(/^@+/, '').trim().toLowerCase();

  if (compiled.allowGroups === false || compiled.groupPolicy === 'off') {
    return { trigger: false, reason: 'group_off', triggerKind: null };
  }

  // Slash commands: /cmd or /cmd@bot_username
  const slashMatch = /^\/([a-z0-9_]+)(?:@([A-Za-z0-9_]+))?\b/i.exec(trimmed);
  if (slashMatch) {
    const targetBot = slashMatch[2] ? slashMatch[2].toLowerCase() : '';
    if (!targetBot || (uname && targetBot === uname)) {
      return { trigger: true, reason: 'slash_command', triggerKind: 'slash_command' };
    }
    return { trigger: false, reason: 'other_bot_command', triggerKind: null };
  }

  if (compiled.groupPolicy === 'all') {
    return { trigger: true, reason: 'group_all', triggerKind: 'hard' };
  }

  // Reply directly to THIS bot's own message (never triggers on replies to other bots in the same group!)
  const hasThisBotId = Boolean(botUserId && replyToUserId && String(replyToUserId) === String(botUserId));
  const hasThisBotUsername = Boolean(
    !botUserId
    && replyToIsBot
    && uname
    && replyToUsername
    && String(replyToUsername).replace(/^@+/, '').toLowerCase() === uname,
  );
  if (hasThisBotId || hasThisBotUsername) {
    return { trigger: true, reason: 'reply_to_bot', triggerKind: 'hard' };
  }

  // Explicit @botUsername mention (whole handle token so @jen does not match @jenny)
  if (uname) {
    const atRe = new RegExp(`(?:^|[^a-z0-9_])@${escapeRegExp(uname)}(?=$|[^a-z0-9_])`, 'i');
    if (atRe.test(rawText)) {
      return { trigger: true, reason: 'at_mention', triggerKind: 'hard' };
    }
  }

  // Hard mention patterns from pack/config (e.g. \bjen\b, \ban\s*tam\b)
  for (const pat of compiled.mentionRegexes) {
    if (pat.test(rawText)) {
      return { trigger: true, reason: 'pattern_mention', triggerKind: 'hard' };
    }
  }

  // Soft alias patterns from pack/config (e.g. "em J", "AT oi")
  for (const pat of compiled.softAliasRegexes) {
    if (pat.test(rawText)) {
      return { trigger: true, reason: 'soft_alias_mention', triggerKind: 'soft_mention' };
    }
  }

  // Multi-bubble burst continuation from the same sender inside the active debounce window
  if (hasPendingBurst) {
    return { trigger: true, reason: 'burst_followup', triggerKind: 'burst_followup' };
  }

  // Smart Context Group mode: evaluate ambient group messages via safe `active_latch` + Selective NO_REPLY
  // while skipping messages explicitly replying to / @tagging another member or bare 1-word acks.
  if (compiled.groupPolicy === 'smart') {
    if (isDirectedAtOther({ text: rawText, botUsername: uname, botUserId, replyToUserId, replyToUsername, replyToIsBot })) {
      return { trigger: false, reason: 'directed_at_other', triggerKind: null };
    }
    if (isBareGroupAck(trimmed)) {
      return { trigger: false, reason: 'bare_group_ack', triggerKind: null };
    }
    return { trigger: true, reason: 'smart_context', triggerKind: 'active_latch' };
  }

  return { trigger: false, reason: 'no_mention', triggerKind: null };
}
