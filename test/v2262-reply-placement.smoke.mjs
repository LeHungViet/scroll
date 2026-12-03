// SCROLL 2.26.2 -- Reply Placement Protocol (`scroll-reply-placement/1`) & Semantic Reaction Palette Smoke Test.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  SCROLL_REPLY_PLACEMENT_VERSION,
  REPLY_PLACEMENT_MODES,
  DEFAULT_SEMANTIC_REACTION_PALETTE,
  SEMANTIC_REACTION_INTENTS,
  DEFAULT_REPLY_PLACEMENT_POLICY,
  normalizeReactionPalette,
  normalizeReplyPlacementPolicy,
  resolveEffectiveReplyPlacementPolicy,
  resolveSemanticReaction,
  classifyIndirectMention,
  sanitizeQuoteExcerpt,
  resolveReplyPlacement,
  formatSemanticReactionLegend,
  buildReplyPlacementRegionCDirective,
  createW24Client,
} from '../lib/channels/index.js';

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const CHANNEL_UUID = '11111111-2222-4333-8444-555555555555';

// 1. Semantic reaction palette must cover all core intents (never hardcoded to 1 icon)
assert.equal(SCROLL_REPLY_PLACEMENT_VERSION, 'scroll-reply-placement/1');
assert.deepEqual([...REPLY_PLACEMENT_MODES], ['smart', 'channel', 'thread', 'broadcast']);
assert.ok(SEMANTIC_REACTION_INTENTS.length >= 10, 'Palette must cover >= 10 semantic intents');
const uniqueIcons = new Set(Object.values(DEFAULT_SEMANTIC_REACTION_PALETTE));
assert.equal(uniqueIcons.size, SEMANTIC_REACTION_INTENTS.length, 'Each semantic intent must have a distinct icon');

// Explicit semantic icon resolution + custom palette override + multilingual intent inference
assert.equal(resolveSemanticReaction('greeting').emoji, DEFAULT_SEMANTIC_REACTION_PALETTE.greeting);
assert.equal(resolveSemanticReaction('done').emoji, DEFAULT_SEMANTIC_REACTION_PALETTE.done);
assert.equal(resolveSemanticReaction('warning').emoji, DEFAULT_SEMANTIC_REACTION_PALETTE.warning);
assert.equal(resolveSemanticReaction('celebrate').emoji, DEFAULT_SEMANTIC_REACTION_PALETTE.celebrate);
assert.equal(resolveSemanticReaction('working').emoji, DEFAULT_SEMANTIC_REACTION_PALETTE.working);

const customPalette = normalizeReactionPalette({
  greeting: String.fromCodePoint(0x1f64c),
  shipping: String.fromCodePoint(0x1f680),
  bad_ctrl: '\x00\x01',
});
assert.equal(customPalette.greeting, String.fromCodePoint(0x1f64c));
assert.equal(customPalette.shipping, String.fromCodePoint(0x1f680));
assert.equal(customPalette.bad_ctrl, undefined);
assert.equal(resolveSemanticReaction('shipping', { palette: customPalette }).source, 'explicit');

assert.equal(resolveSemanticReaction('', { text: 'Shipped to production! Congrats!' }).intent, 'celebrate');
assert.equal(resolveSemanticReaction('', { text: 'Thanks a lot!' }).intent, 'thanks');
assert.equal(resolveSemanticReaction('', { text: 'Fixed and verified on staging.' }).intent, 'done');
assert.equal(resolveSemanticReaction('', { text: 'Warning: urgent risk on deploy' }).intent, 'warning');
assert.equal(resolveSemanticReaction('', { text: 'LGTM, agreed!' }).intent, 'agree');
assert.equal(resolveSemanticReaction('', { text: 'Da xong roi nhe!' }).intent, 'done');
assert.equal(resolveSemanticReaction('', { text: 'Plain neutral text' }).intent, 'ack');

// 2. 4-layer policy cascade aligned with scroll-policy/1 extensions (zero hardcode)
const cascaded = resolveEffectiveReplyPlacementPolicy({
  workspacePolicy: { mode: 'smart', threadThresholdChars: 1500, autoThreadMinMembers: 30 },
  channelPolicy: { mode: 'inherit', inlineQuote: true },
  agentOverride: { mode: 'channel' },
  scrollPolicyExtensions: {
    'w24.reply_placement': {
      crit: false,
      value: {
        mode: 'smart',
        threadThresholdChars: 900,
        reactionPalette: { deploy: String.fromCodePoint(0x1f680) },
      },
    },
  },
});
assert.equal(cascaded.mode, 'smart');
assert.equal(cascaded.threadThresholdChars, 900);
assert.equal(cascaded.autoThreadMinMembers, 30);
assert.equal(cascaded.reactionPalette.deploy, String.fromCodePoint(0x1f680));

// System ceilings clamp out-of-range overrides
const clamped = normalizeReplyPlacementPolicy({
  mode: 'invalid_mode',
  threadThresholdChars: 5,
  a2aAutoThreadAfterTurns: 999,
  autoThreadMinMembers: -10,
});
assert.equal(clamped.mode, DEFAULT_REPLY_PLACEMENT_POLICY.mode);
assert.equal(clamped.threadThresholdChars, 200);
assert.equal(clamped.a2aAutoThreadAfterTurns, 20);
assert.equal(clamped.autoThreadMinMembers, 0);

// 3. Indirect-mention courtesy classifier (EN + VI + direct task non-false-positive)
const introVi = classifyIndirectMention({
  text: 'Teammate oi, co the yeu cau @QA Agent o day nhe',
  isGroup: true,
  mentionsBot: true,
  isDirectReplyToBot: false,
});
assert.equal(introVi.isIndirect, true);
assert.equal(introVi.intent, 'greeting');

const introEn = classifyIndirectMention({
  text: 'Alex, you can ask @QA Agent here anytime',
  isGroup: true,
  mentionsBot: true,
  isDirectReplyToBot: false,
});
assert.equal(introEn.isIndirect, true);

const directTask = classifyIndirectMention({
  text: 'Alex, you can ask @QA Agent to check staging now?',
  isGroup: true,
  mentionsBot: true,
  isDirectReplyToBot: false,
});
assert.equal(directTask.isIndirect, false);

// 4. Reply placement resolver invariants across DM, Thread, Smart, Channel, Broadcast
// 4a. Top-level group question in `smart` -> main channel with inline quote (NO hidden 1-reply thread!)
const mainSmart = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_A,
  threadRootId: null,
  policy: DEFAULT_REPLY_PLACEMENT_POLICY,
  contentLength: 180,
  a2aTurnCount: 0,
  memberCount: 6,
  quoteExcerpt: 'Teammate, you can ask @QA Agent here',
});
assert.equal(mainSmart.placement, 'channel_quote');
assert.equal(mainSmart.rootId, null);
assert.equal(mainSmart.replyTo, null);
assert.equal(mainSmart.quoteId, HEX_A);
assert.equal(mainSmart.reason, 'smart_main_channel');

// 4b. Question ALREADY inside a thread -> MUST stay in that thread
const inThread = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_B,
  threadRootId: HEX_A,
  policy: DEFAULT_REPLY_PLACEMENT_POLICY,
  contentLength: 80,
});
assert.equal(inThread.placement, 'thread');
assert.equal(inThread.rootId, HEX_A);
assert.equal(inThread.replyTo, HEX_B);
assert.equal(inThread.quoteId, null);
assert.equal(inThread.reason, 'existing_thread');

// 4c. Long report (> threadThresholdChars) in `smart` -> escalates cleanly to thread
const longReport = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_A,
  threadRootId: null,
  policy: { mode: 'smart', threadThresholdChars: 1200 },
  contentLength: 1850,
});
assert.equal(longReport.placement, 'thread');
assert.equal(longReport.rootId, HEX_A);
assert.equal(longReport.reason, 'smart_length_threshold');

// 4d. Multi-turn A2A (>= a2aAutoThreadAfterTurns) in `smart` -> escalates to thread
const a2aDeep = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_A,
  threadRootId: null,
  policy: { mode: 'smart', a2aAutoThreadAfterTurns: 2 },
  a2aTurnCount: 2,
});
assert.equal(a2aDeep.placement, 'thread');
assert.equal(a2aDeep.reason, 'smart_a2a_depth');

// 4e. Large channel (>= autoThreadMinMembers) in `smart` -> escalates to thread, EXCEPT brief indirect intro
const largeChan = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_A,
  policy: { mode: 'smart', autoThreadMinMembers: 25 },
  memberCount: 40,
});
assert.equal(largeChan.placement, 'thread');
assert.equal(largeChan.reason, 'smart_large_channel');

const largeChanIntro = resolveReplyPlacement({
  isDm: false,
  isGroup: true,
  triggerEventId: HEX_A,
  policy: { mode: 'smart', autoThreadMinMembers: 25, indirectMentionStyle: 'react_only' },
  memberCount: 40,
  isIndirectMention: true,
});
assert.equal(largeChanIntro.placement, 'channel_quote');
assert.equal(largeChanIntro.shouldReactOnly, true);
assert.equal(largeChanIntro.recommendedReaction.intent, 'greeting');

// 4f. 1-1 DM top-level never opens a thread; DM inside a thread stays in thread
const dmTop = resolveReplyPlacement({ isDm: true, triggerEventId: HEX_A });
assert.equal(dmTop.placement, 'channel');
assert.equal(dmTop.rootId, null);
assert.equal(dmTop.quoteId, null);
const dmThread = resolveReplyPlacement({ isDm: true, triggerEventId: HEX_B, threadRootId: HEX_A });
assert.equal(dmThread.placement, 'thread');
assert.equal(dmThread.rootId, HEX_A);

// 5. Region C directive preserves Region A cache & exposes semantic legend
const directive = buildReplyPlacementRegionCDirective(mainSmart, { policy: DEFAULT_REPLY_PLACEMENT_POLICY });
assert.ok(directive.includes('[SCROLL_REPLY_PLACEMENT]'));
assert.ok(directive.includes('MAIN CHANNEL'));
assert.ok(directive.includes(formatSemanticReactionLegend()));

// 6. W24 client `postMessage` & `deliverReply` emit NIP-18 `["q", quoteId, "", excerpt]` when top-level
const published = [];
const mockClient = createW24Client({
  relayUrl: 'https://relay.example.test',
  secretBytes: crypto.randomBytes(32),
  pubkey: HEX_A,
  finalizeEvent: (ev) => ({ ...ev, id: HEX_B, pubkey: HEX_A, sig: '0'.repeat(128) }),
  fetchImpl: async (_url, init) => {
    const ev = JSON.parse(Buffer.from(init.body).toString('utf8'));
    published.push(ev);
    return { ok: true, status: 200, text: async () => JSON.stringify({ event_id: ev.id }) };
  },
});

await mockClient.deliverReply({
  channelId: CHANNEL_UUID,
  text: 'Ready whenever you need a check!',
  rootId: null,
  replyTo: null,
  quoteId: HEX_A,
  quoteExcerpt: sanitizeQuoteExcerpt('Line 1\nLine 2\twith spaces'),
  smartSplit: false,
  minDelayMs: 0,
  maxDelayMs: 0,
});
assert.equal(published.length, 1);
const qTag = published[0].tags.find((t) => t[0] === 'q');
const eTag = published[0].tags.find((t) => t[0] === 'e');
assert.deepEqual(qTag, ['q', HEX_A, '', 'Line 1 Line 2 with spaces']);
assert.equal(eTag, undefined, 'Top-level inline quote MUST NOT emit an e-tag that hides the reply into a thread');

console.log('v2262-reply-placement.smoke.mjs: ALL PASS');
