// SCROLL 2.24 -- Channel-Agnostic AST Renderer & ChannelDescriptor Validator (`@agentpro/scroll/channels`).
// Pure ASCII OSS core, zero runtime dependencies, Node >= 20.
import {
  DELIVERY_STYLES,
  normalizeDeliveryStyle,
  isAllowedUrl,
  parseSafeMarkdownAst,
  transformAstForDeliveryStyle,
  serializeAstToMarkdown,
} from '../style.js';

export {
  DELIVERY_STYLES,
  normalizeDeliveryStyle,
  isAllowedUrl,
  parseSafeMarkdownAst,
  transformAstForDeliveryStyle,
  serializeAstToMarkdown,
};

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function serializeInlinesPlain(inlines, { expandLinks = true } = {}) {
  return (inlines || []).map((n) => {
    if (n.type === 'inline_code') return `\`${n.value}\``;
    if (n.type === 'link') {
      if (!expandLinks) return String(n.label || '');
      const lbl = String(n.label || '').trim();
      if (!lbl || lbl === n.url) return n.url;
      return `${lbl} (${n.url})`;
    }
    if (n.type === 'bold' || n.type === 'italic') return String(n.value ?? '');
    return String(n.value ?? '');
  }).join('');
}

function serializeInlinesTelegramHtml(inlines, { allowedUrlSchemes = ['http:', 'https:'] } = {}) {
  return (inlines || []).map((n) => {
    if (n.type === 'inline_code') return `<code>${escapeHtml(n.value)}</code>`;
    if (n.type === 'link') {
      if (!isAllowedUrl(n.url, allowedUrlSchemes)) return escapeHtml(n.label || '');
      return `<a href="${escapeHtml(n.url)}">${escapeHtml(n.label || n.url)}</a>`;
    }
    if (n.type === 'bold') return `<b>${escapeHtml(n.value)}</b>`;
    if (n.type === 'italic') return `<i>${escapeHtml(n.value)}</i>`;
    return escapeHtml(n.value ?? '');
  }).join('');
}

export function serializeAstToPlain(ast, { expandLinks = true } = {}) {
  return (ast?.blocks || []).map((b) => {
    if (b.type === 'blank') return '';
    if (b.type === 'fenced_code') return `\`\`\`${b.lang || ''}\n${b.code}\n\`\`\``;
    if (b.type === 'list_item') return `${b.prefix}${serializeInlinesPlain(b.inlines, { expandLinks })}`;
    return serializeInlinesPlain(b.inlines, { expandLinks });
  }).join('\n').trim();
}

export function serializeAstToTelegramHtml(ast, { allowedUrlSchemes = ['http:', 'https:'] } = {}) {
  return (ast?.blocks || []).map((b) => {
    if (b.type === 'blank') return '';
    if (b.type === 'fenced_code') {
      const cls = b.lang ? ` class="language-${escapeHtml(b.lang)}"` : '';
      return `<pre><code${cls}>${escapeHtml(b.code)}</code></pre>`;
    }
    if (b.type === 'list_item') return `${escapeHtml(b.prefix)}${serializeInlinesTelegramHtml(b.inlines, { allowedUrlSchemes })}`;
    return serializeInlinesTelegramHtml(b.inlines, { allowedUrlSchemes });
  }).join('\n').trim();
}

function splitAstChunks(ast, maxChunkChars, serializer) {
  const blocks = ast?.blocks || [];
  if (!blocks.length) return [];
  const cap = Math.max(200, Number(maxChunkChars || 3900));
  const full = serializer(ast);
  if (full.length <= cap) return full ? [full] : [];

  const chunks = [];
  let curBlocks = [];
  const flush = () => {
    if (!curBlocks.length) return;
    const text = serializer({ type: 'document', blocks: curBlocks });
    if (text) chunks.push(text);
    curBlocks = [];
  };

  for (const b of blocks) {
    const candidate = serializer({ type: 'document', blocks: [...curBlocks, b] });
    if (candidate.length > cap && curBlocks.length > 0) {
      flush();
    }
    curBlocks.push(b);
  }
  flush();
  return chunks;
}

/**
 * Renders prose/brief/announcement content for a target channel using AST-first escaping and
 * balanced per-bubble serialization.
 */
export function renderForChannel(textOrAst, {
  channel = 'telegram',
  deliveryStyle = 'plain_chat',
  maxChunkChars = 3900,
  maxBoldSpans = 12,
  allowedUrlSchemes = ['http:', 'https:'],
} = {}) {
  const mode = normalizeDeliveryStyle(deliveryStyle, 'plain_chat');
  const ch = String(channel || 'plain').trim().toLowerCase();
  const baseAst = typeof textOrAst === 'string'
    ? parseSafeMarkdownAst(textOrAst)
    : (textOrAst && textOrAst.type === 'document' ? textOrAst : parseSafeMarkdownAst(String(textOrAst ?? '')));
  const styledAst = transformAstForDeliveryStyle(baseAst, {
    deliveryStyle: mode,
    maxBoldSpans,
    allowedUrlSchemes,
  });

  const hasRichNodes = styledAst.blocks.some((b) =>
    b.type === 'fenced_code'
    || (Array.isArray(b.inlines) && b.inlines.some((n) => n.type === 'bold' || n.type === 'italic' || n.type === 'link' || n.type === 'inline_code')),
  );

  const fallbackPlainBubbles = splitAstChunks(styledAst, maxChunkChars, (a) => serializeAstToPlain(a, { expandLinks: true }));

  if (ch === 'telegram' || ch === 'telegram_dm' || ch === 'telegram_group') {
    const useHtml = (mode !== 'plain_chat' || hasRichNodes) && hasRichNodes;
    if (useHtml) {
      const bubbles = splitAstChunks(styledAst, maxChunkChars, (a) => serializeAstToTelegramHtml(a, { allowedUrlSchemes }));
      return {
        channel: ch,
        deliveryStyle: mode,
        parseMode: 'HTML',
        bubbles,
        text: bubbles.join('\n\n'),
        fallbackPlainBubbles,
        fallbackPlainText: fallbackPlainBubbles.join('\n\n'),
      };
    }
    return {
      channel: ch,
      deliveryStyle: mode,
      parseMode: null,
      bubbles: fallbackPlainBubbles,
      text: fallbackPlainBubbles.join('\n\n'),
      fallbackPlainBubbles,
      fallbackPlainText: fallbackPlainBubbles.join('\n\n'),
    };
  }

  if (ch === 'web' || ch === 'w24') {
    const bubbles = splitAstChunks(styledAst, maxChunkChars, serializeAstToMarkdown);
    return {
      channel: ch,
      deliveryStyle: mode,
      parseMode: 'MARKDOWN',
      bubbles,
      text: bubbles.join('\n\n'),
      fallbackPlainBubbles,
      fallbackPlainText: fallbackPlainBubbles.join('\n\n'),
    };
  }

  return {
    channel: ch,
    deliveryStyle: mode,
    parseMode: null,
    bubbles: fallbackPlainBubbles,
    text: fallbackPlainBubbles.join('\n\n'),
    fallbackPlainBubbles,
    fallbackPlainText: fallbackPlainBubbles.join('\n\n'),
  };
}

/**
 * Validated channel destination descriptor so hosts NEVER guess group vs DM from ID prefixes
 * (e.g. Telegram `-` prefix).
 */
export function validateChannelDescriptor(desc) {
  const errors = [];
  if (!desc || typeof desc !== 'object') {
    return { ok: false, errors: ['descriptor must be an object'], normalized: null };
  }
  const tenantId = String(desc.tenantId || '').trim();
  const channel = String(desc.channel || '').trim().toLowerCase();
  const conversationId = String(desc.conversationId || '').trim();
  const kind = String(desc.kind || '').trim().toLowerCase();
  if (!tenantId) errors.push('tenantId required');
  if (!channel) errors.push('channel required');
  if (!conversationId) errors.push('conversationId required');
  if (!['dm', 'group', 'channel', 'thread'].includes(kind)) {
    errors.push('kind must be one of dm | group | channel | thread');
  }
  const isGroup = kind === 'group' || kind === 'channel' || (kind === 'thread' && desc.isGroup !== false);
  const audienceScope = desc.audienceScope
    ? String(desc.audienceScope).trim().toLowerCase()
    : (isGroup ? 'room_scoped' : 'owner_dm');
  if (!['owner_dm', 'room_scoped'].includes(audienceScope)) {
    errors.push('audienceScope must be owner_dm | room_scoped');
  }
  if (isGroup && audienceScope !== 'room_scoped') {
    errors.push('group descriptor MUST use room_scoped audienceScope (G09 Zero-Bleed)');
  }
  if (errors.length) return { ok: false, errors, normalized: null };
  return {
    ok: true,
    errors: [],
    normalized: {
      tenantId,
      bindingId: desc.bindingId != null ? String(desc.bindingId).trim() : null,
      channel,
      conversationId,
      threadId: desc.threadId != null ? String(desc.threadId).trim() : null,
      kind,
      isGroup,
      audienceScope,
      roomId: audienceScope === 'room_scoped' ? (desc.roomId != null ? String(desc.roomId).trim() : conversationId) : null,
      verified: Boolean(desc.verified !== false),
    },
  };
}
