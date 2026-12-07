// SCROLL 2.32.2 -- GSSN Group Auto-Context Architecture Contract Smoke Suite.
// Pure ASCII test file (public-repo-gate compliant).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOM_CONTEXT_LIMITS,
  normalizeRoomEvent,
  buildDeterministicWorkingState,
  validateWorkingStatePatch,
  renderRoomContextCapsule,
  createMemoryRoomStore,
} from '../lib/room-context.js';
import {
  ATTENTION_MODES,
  evaluateGroupTrigger,
  isDirectedAtOther,
  isBareGroupAck,
} from '../lib/chat-sdk/group-policy.js';
import {
  createChannelEngine,
  deliverBubbles,
} from '../lib/channels/engine.js';
import { normalizeTelegramUpdate } from '../lib/channels/telegram.js';
import { createW24Client, normalizeW24Event } from '../packages/scroll-channel-w24/src/w24.js';
import { createChatSessionRuntime } from '../lib/chat-session.js';
import { createHostVoiceRuntime } from '../lib/voice-engine.js';
import { createToolRegistry } from '../lib/tools.js';
import {
  scaffold,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createPrincipalProvider,
  createScrollAgentHost,
} from '../index.js';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}: ${err?.stack || err}`);
  }
}

console.log('SCROLL v2.32.2 GSSN Group Auto-Context Contract Smoke Suite');

await check('1. room-context sliding hot window floor survives rollup, excludes stubs & excludeEventIds, enforces full-capsule maxTokens', () => {
  assert.equal(ROOM_CONTEXT_LIMITS.indexMaxTokens, 1600);
  assert.equal(ROOM_CONTEXT_LIMITS.indexMaxEvents, 30);
  assert.equal(ROOM_CONTEXT_LIMITS.minHotEvents, 25);

  const now = 1_796_210_400_000;
  const events = [];
  for (let i = 1; i <= 35; i++) {
    events.push({
      seq: i,
      eventId: `ev_${i}`,
      channelEventId: `m_${i}`,
      senderExternalId: i % 2 === 0 ? 'u2' : 'u1',
      senderName: i % 2 === 0 ? 'Bob' : 'Alice',
      role: 'user',
      isStub: false,
      text: `Message number ${i}`,
      attachments: [],
      meta: {},
      createdAt: now - (36 - i) * 1000,
    });
  }
  // Add an ancestor stub with a fresh seq=36 (NEW-P0-6) -- MUST be excluded from [Hot Timeline]
  events.push({
    seq: 36,
    eventId: 'ev_stub_old',
    channelEventId: 'm_old_stub',
    senderExternalId: 'u3',
    senderName: 'OldAuthor',
    role: 'user',
    isStub: true,
    text: 'Ancient replied message from 2 days ago',
    attachments: [],
    meta: {},
    createdAt: now - 48 * 3600_000,
  });

  // Rollup covered up to seq=34 (only 1 non-stub event after rollup) -> sliding floor MUST still show 25!
  const capsuleAfterRollup = renderRoomContextCapsule({
    roomUid: 'rm_sliding',
    channel: 'telegram',
    events,
    workingState: {
      coveredUpToSeq: 34,
      state: { activeThreads: [{ rootId: 'm_1', topic: 'Budget', sourceEventIds: ['ev_1'] }] },
    },
    nowMs: now,
    maxTokens: 4000,
  });
  assert.equal(capsuleAfterRollup.coveredUpToSeq, 34);
  assert.equal(capsuleAfterRollup.eventCount, 25, 'Sliding floor must render 25 non-stub events after rollup');
  assert.ok(capsuleAfterRollup.text.includes('[Working State <= seq 34]:'), 'Working State header must remain intact');
  assert.ok(capsuleAfterRollup.text.includes('[Hot Timeline]:'), 'Mixed pre/post-covered window must use [Hot Timeline]:');
  assert.ok(!capsuleAfterRollup.text.includes('[Hot Timeline > seq 34]'), 'Must NOT falsely claim > seq 34 when older tail rows are shown');
  assert.ok(!capsuleAfterRollup.text.includes('m_old_stub'), 'Ancestor stub must NEVER appear in [Hot Timeline]');

  // When ALL rendered events strictly have seq > coveredUpToSeq -> header IS [Hot Timeline > seq N]:
  const strictlyAfter = renderRoomContextCapsule({
    roomUid: 'rm_strict',
    channel: 'telegram',
    events: events.filter((e) => !e.isStub),
    workingState: {
      coveredUpToSeq: 5,
      state: { activeThreads: [{ rootId: 'm_1', topic: 'Old', sourceEventIds: ['ev_1'] }] },
    },
    nowMs: now,
    maxTokens: 4000,
  });
  assert.equal(strictlyAfter.eventCount, 30, 'Up to indexMaxEvents=30 rendered when >= minHotEvents strictly follow coveredSeq');
  assert.ok(strictlyAfter.text.includes('[Hot Timeline > seq 5]:'), 'Strictly post-covered window must show > seq N header');

  // excludeEventIds (Array & Set) prevents current incoming burst from duplicating in [Hot Timeline]
  const excluded = renderRoomContextCapsule({
    roomUid: 'rm_excl',
    channel: 'telegram',
    events,
    excludeEventIds: new Set(['m_35', 'ev_34']),
    nowMs: now,
    maxTokens: 4000,
  });
  assert.ok(!excluded.text.includes('#m_35'), 'Excluded channelEventId must not duplicate in Hot Timeline');
  assert.ok(!excluded.text.includes('#m_34'), 'Excluded eventId must not duplicate in Hot Timeline');
  assert.ok(excluded.text.includes('#m_33'), 'Prior event must remain visible');

  // Tight maxTokens trims against COMPLETE capsule (protocol header + XML wrapper + body) and reports post-trim eventCount
  const tight = renderRoomContextCapsule({
    roomUid: 'rm_tight',
    channel: 'telegram',
    events,
    nowMs: now,
    maxTokens: 320,
  });
  assert.ok(tight.eventCount < 25 && tight.eventCount >= 1, `Expected trimmed eventCount < 25, got ${tight.eventCount}`);
  assert.ok(tight.estimatedTokens <= 340, `Complete capsule tokens should respect budget (got ${tight.estimatedTokens})`);
  const renderedBulletLines = tight.text.split('\n').filter((ln) => ln.startsWith('- seq=')).length;
  assert.equal(tight.eventCount, renderedBulletLines, 'Returned eventCount must match exact post-trim rendered lines');
});

await check('2. room-context peer_agent [bot] vs self [you], ownerDisplayName render-time alias & non-destructive rollup merge', () => {
  // NEW-P0-1: peer_agent and user+isBot MUST NOT coerce to assistant/[you]
  const peerExplicit = normalizeRoomEvent({
    channel: 'w24',
    externalRoomId: 'ch1',
    channelEventId: 'e1',
    sender: { externalId: 'pk_peer_bot', name: 'Helper Peer', isBot: true },
    role: 'peer_agent',
    text: 'Peer bot message',
  });
  assert.equal(peerExplicit.role, 'peer_agent', 'role: peer_agent must be preserved');

  const peerViaUserFlag = normalizeRoomEvent({
    channel: 'w24',
    externalRoomId: 'ch1',
    channelEventId: 'e2',
    sender: { externalId: 'pk_peer_bot_2', name: 'Ops Peer', isBot: true },
    role: 'user',
    text: 'Inbound peer bot message',
  });
  assert.equal(peerViaUserFlag.role, 'peer_agent', 'Inbound user with sender.isBot=true must become peer_agent, never assistant');

  const selfBot = normalizeRoomEvent({
    channel: 'w24',
    externalRoomId: 'ch1',
    channelEventId: 'e3',
    sender: { externalId: 'pk_self_bot', name: 'MainBot', isBot: true },
    role: 'assistant',
    text: 'My own reply',
  });
  assert.equal(selfBot.role, 'assistant');

  const store = createMemoryRoomStore({ clock: () => 1_796_210_500_000 });
  const rOwner = store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-1001',
      channelEventId: '10',
      sender: { externalId: 'owner_ext_1', name: 'Real Account Name', username: 'realacct', isBot: false },
      text: 'Owner speaking here',
      ts: 1_796_210_480_000,
    },
  });
  store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-1001',
      channelEventId: '11',
      sender: { externalId: 'guest_ext_2', name: 'Guest Name', username: 'guest_u', isBot: false },
      text: 'Guest speaking here',
      ts: 1_796_210_485_000,
    },
  });
  store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-1001',
      channelEventId: '12',
      sender: { externalId: 'peer_bot_id', name: 'PeerBot', isBot: true },
      role: 'peer_agent',
      text: 'Peer bot checking in',
      ts: 1_796_210_490_000,
    },
  });
  store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-1001',
      channelEventId: '13',
      sender: { externalId: 'self_bot_id', name: 'SelfBot', isBot: true },
      role: 'assistant',
      text: 'Self bot replying',
      ts: 1_796_210_495_000,
    },
  });

  const recent = store.getRecentEvents({ tenantId: 't1', agentId: 'a1', roomUid: rOwner.roomUid, limit: 10 });
  const capsule = renderRoomContextCapsule({
    roomUid: rOwner.roomUid,
    channel: 'telegram',
    events: recent,
    ownerDisplayName: 'Boss Alias',
    ownerExternalIds: ['owner_ext_1'],
    nowMs: 1_796_210_500_000,
  });
  assert.ok(capsule.text.includes('SelfBot [you]'), 'Self assistant must be labeled [you]');
  assert.ok(capsule.text.includes('PeerBot [bot]'), 'Peer agent must be labeled [bot]');
  assert.ok(!capsule.text.includes('PeerBot [you]'), 'Peer agent must NEVER be labeled [you]');
  assert.ok(capsule.text.includes('Boss Alias'), 'Verified owner must render with ownerDisplayName alias');
  assert.ok(!capsule.text.includes('Real Account Name'), 'Owner real account name must not leak when ownerDisplayName is set');
  assert.ok(capsule.text.includes('Guest Name (@guest_u)'), 'Non-owner human must keep real name and @username');
  // Stored name in memory store must remain unmutated (OWN-01)
  assert.equal(recent[0].senderName, 'Real Account Name', 'Stored senderName must remain immutable');

  // NEW-P0-7: buildDeterministicWorkingState merges (never overwrites!) previousState.activeThreads & entityBindings
  const ws1 = buildDeterministicWorkingState([
    {
      eventId: 'ev_a',
      channelEventId: 'c_a',
      senderExternalId: 'u1',
      senderName: 'Alice',
      text: 'Invoice batch A',
      attachments: [{ attRef: 'att_1', kind: 'image', filename: 'inv_a.jpg' }],
    },
  ]);
  const ws2 = buildDeterministicWorkingState(
    [
      {
        eventId: 'ev_b',
        channelEventId: 'c_b',
        senderExternalId: 'u2',
        senderName: 'Bob',
        text: 'Follow-up topic B',
        attachments: [{ attRef: 'att_2', kind: 'document', filename: 'doc_b.pdf' }],
      },
    ],
    { previousState: ws1 },
  );
  assert.equal(ws2.activeThreads.length, 2, 'Incremental rollup must preserve prior activeThreads');
  assert.ok(ws2.activeThreads.some((t) => t.rootId === 'c_a'), 'Prior thread c_a must survive');
  assert.ok(ws2.activeThreads.some((t) => t.rootId === 'c_b'), 'New thread c_b must be merged');
  assert.equal(ws2.entityBindings.length, 2, 'Incremental rollup must preserve prior entityBindings');
  assert.ok(ws2.entityBindings.some((e) => e.attRef === 'att_1'), 'Prior att_1 binding must survive');
  assert.ok(ws2.entityBindings.some((e) => e.attRef === 'att_2'), 'New att_2 binding must be merged');
  const patchCheck = validateWorkingStatePatch({ expectedVersion: 0, coveredUpToSeq: 2, state: ws2 }, { version: 0, coveredUpToSeq: 0 });
  assert.equal(patchCheck.ok, true, `Merged Working State must pass citation validation: ${patchCheck.errors.join(', ')}`);
});

await check('3. group-policy: mentionRegexes -> soft_mention, structural-only isDirectedAtOther before hasPendingBurst, canonical attentionMode', () => {
  assert.deepEqual(ATTENTION_MODES, ['dm', 'hard', 'soft_mention', 'invited_latch', 'ambient']);

  const policy = {
    groupPolicy: 'smart',
    allowGroups: true,
    mentionPatterns: ['\\bhelper\\b'],
    softAliasPatterns: ['\\bhey\\s+h\\b'],
  };

  // Structural signals stay hard
  const atTrig = evaluateGroupTrigger({ policy, isGroup: true, text: '@helper_bot check this', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(atTrig.triggerKind, 'hard');
  assert.equal(atTrig.attentionMode, 'hard');

  const repTrig = evaluateGroupTrigger({ policy, isGroup: true, text: 'yes', botUsername: 'helper_bot', botUserId: '100', replyToUserId: '100', replyToIsBot: true });
  assert.equal(repTrig.triggerKind, 'hard');
  assert.equal(repTrig.attentionMode, 'hard');

  // Lexical mentionRegexes downgraded from hard -> soft_mention
  const patTrig = evaluateGroupTrigger({ policy, isGroup: true, text: 'I need a helper tool tomorrow', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(patTrig.trigger, true);
  assert.equal(patTrig.reason, 'pattern_mention');
  assert.equal(patTrig.triggerKind, 'soft_mention', 'mentionRegexes must downgrade to soft_mention');
  assert.equal(patTrig.attentionMode, 'soft_mention');

  // D4: Vietnamese vocative regexes deleted; structural checks preserved
  assert.equal(isDirectedAtOther({ text: 'Minh oi di an khong', botUsername: 'helper_bot' }), false);
  assert.equal(isDirectedAtOther({ text: '@other_user check this', botUsername: 'helper_bot' }), true);
  assert.equal(isDirectedAtOther({ text: 'replying to someone else', botUsername: 'helper_bot', botUserId: '100', replyToUserId: '200' }), true);
  assert.equal(isBareGroupAck(''), true);
  assert.equal(isBareGroupAck('...'), true);
  assert.equal(isBareGroupAck('\u{1f44d}'), true);
  assert.equal(isBareGroupAck('ok'), true);
  assert.equal(isBareGroupAck('xong'), false, 'No hardcoded non-universal language words in isBareGroupAck');

  // P1-2 Precedence Fix: isDirectedAtOther evaluated BEFORE hasPendingBurst
  const burstOtherTag = evaluateGroupTrigger({
    policy,
    isGroup: true,
    text: '@colleague please send the sheet',
    botUsername: 'helper_bot',
    botUserId: '100',
    hasPendingBurst: true,
  });
  assert.equal(burstOtherTag.trigger, false, 'Burst follow-up tagging @other must NOT merge into bot burst');
  assert.equal(burstOtherTag.reason, 'directed_at_other');

  const burstOtherReply = evaluateGroupTrigger({
    policy,
    isGroup: true,
    text: 'sure, will do',
    botUsername: 'helper_bot',
    botUserId: '100',
    replyToUserId: '200',
    hasPendingBurst: true,
  });
  assert.equal(burstOtherReply.trigger, false, 'Burst follow-up replying to another human must NOT merge into bot burst');
  assert.equal(burstOtherReply.reason, 'directed_at_other');

  const burstPlain = evaluateGroupTrigger({
    policy,
    isGroup: true,
    text: 'and attach Q4 numbers too',
    botUsername: 'helper_bot',
    botUserId: '100',
    hasPendingBurst: true,
  });
  assert.equal(burstPlain.trigger, true);
  assert.equal(burstPlain.reason, 'burst_followup');
  assert.equal(burstPlain.attentionMode, 'ambient');
});

await check('4. engine: invited-only latch, no other-sender hijack, no observeRoomMessage premature latch, ambient budget & deliverBubbles results', async () => {
  let clockMs = 1_765_000_000_000;
  const eng = createChannelEngine({
    now: () => clockMs,
    maxSmartAmbientTurnsPerWindow: 2,
    smartAmbientWindowMs: 600_000,
  });
  const mentionPolicy = { groupPolicy: 'mention', allowGroups: true, activeLatchEnabled: true, activeLatchWindowMs: 240_000 };
  const smartPolicy = { groupPolicy: 'smart', allowGroups: true, activeLatchEnabled: true, activeLatchWindowMs: 240_000 };

  // NEW-P0-5: observeRoomMessage(role='assistant') must NOT arm active_latch prematurely
  eng.observeRoomMessage({
    botKey: 'b1', chatId: '-500', messageId: 'm0', senderId: 'bot', senderName: 'Bot',
    text: 'Observed assistant draft', role: 'assistant', isGroup: true, ts: clockMs,
  });
  assert.equal(eng.getRoomLatch('b1', '-500', null), null, 'observeRoomMessage must NEVER arm roomLatches');

  // P0-4: markRoomReplied({ invited: false }) on uninvited ambient reply must NEVER open active_latch
  eng.markRoomReplied('b1', '-500', null, { senderId: 'u1', ts: clockMs, invited: false });
  assert.equal(eng.getRoomLatch('b1', '-500', null), null, 'invited:false must NEVER create latch');

  clockMs += 10_000;
  const afterUninvitedSmart = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm1', senderId: 'u1', senderName: 'User 1',
    text: 'Anyone knows the Wi-Fi password?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(afterUninvitedSmart.shouldReply, true);
  assert.equal(afterUninvitedSmart.attentionMode, 'ambient');
  assert.equal(afterUninvitedSmart.roomSocialState.mode, 'uninvited_ambient');

  // NEW-P0-8: Per-room smart ambient budget caps excess chatter while explicit @mention still passes!
  clockMs += 5_000;
  const amb2 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm2', senderId: 'u2', senderName: 'User 2',
    text: 'Where are we meeting later?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(amb2.shouldReply, true);
  clockMs += 5_000;
  const amb3Blocked = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm3', senderId: 'u2', senderName: 'User 2',
    text: 'What about lunch options today?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(amb3Blocked.shouldReply, false, '3rd ambient turn within budget=2 must be throttled');
  assert.equal(amb3Blocked.reason, 'smart_ambient_budget_exhausted');

  // Explicit @mention bypasses ambient budget cleanly and opens invited latch on markRoomReplied(invited: true)
  const exp = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm4', senderId: 'u1', senderName: 'User 1',
    text: '@helper_bot summarize status', isGroup: true, isMentioned: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(exp.shouldReply, true);
  assert.equal(exp.attentionMode, 'hard');
  clockMs += 2_000;
  eng.markRoomReplied('b1', '-500', null, { senderId: 'u1', ts: clockMs, invited: true });

  // Same sender follow-up in mention mode within 4m -> invited_latch fires!
  clockMs += 30_000;
  const sameSenderFollowup = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm5', senderId: 'u1', senderName: 'User 1',
    text: 'And what about the deadline?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(sameSenderFollowup.shouldReply, true);
  assert.equal(sameSenderFollowup.reason, 'active_latch');
  assert.equal(sameSenderFollowup.attentionMode, 'invited_latch');

  // NEW-P0-4: Unrelated sender (u2) asking '?' or typing >= 18 chars MUST NOT hijack u1's latch!
  clockMs += 5_000;
  const otherSenderHijack = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm6', senderId: 'u2', senderName: 'User 2',
    text: 'Hey everyone, is the Q4 report ready to review yet?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(otherSenderHijack.shouldReply, false, 'Unrelated sender must NEVER hijack active_latch');

  // groupPolicy='off' + isMentioned/isReplyToBot must preserve reason='group_off' (never leak at_mention/reply_to_bot)
  const offMention = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm7', senderId: 'u1', senderName: 'User 1',
    text: '@helper_bot hello', isGroup: true, isMentioned: true, botUsername: 'helper_bot', botId: '999',
    policy: { groupPolicy: 'off', allowGroups: true },
  });
  assert.equal(offMention.shouldReply, false);
  assert.equal(offMention.reason, 'group_off');
  const offReply = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-500', messageId: 'm8', senderId: 'u1', senderName: 'User 1',
    text: 'replying to bot', isGroup: true, isReplyToBot: true, replyToUserId: '999', botUsername: 'helper_bot', botId: '999',
    policy: { groupPolicy: 'mention', allowGroups: false },
  });
  assert.equal(offReply.shouldReply, false);
  assert.equal(offReply.reason, 'group_off');

  // P0-6 / W24-03: deliverBubbles returns { count, chunks, results } preserving count & chunks
  const delivered = await deliverBubbles({
    bubbles: ['First bubble', 'Second bubble'],
    minDelayMs: 0,
    sendChunk: async (chunk, { index }) => ({ message_id: 100 + index, text: chunk }),
  });
  assert.equal(delivered.count, 2);
  assert.equal(delivered.chunks.length, 2);
  assert.equal(delivered.results.length, 2);
  assert.equal(delivered.results[0].message_id, 100);
  assert.equal(delivered.results[1].message_id, 101);
});

await check('5. telegram exact @bot boundary & topic-gated threadId + W24 deliverReply results & replyToUserId', async () => {
  // NEW-P0-11: @mai_bot must NEVER match @mai_bot2
  const tgCollision = normalizeTelegramUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      date: 1765000000,
      chat: { id: -1001, type: 'supergroup', title: 'Team' },
      from: { id: 11, first_name: 'Alice' },
      text: 'Hello @mai_bot2 check this',
    },
  }, { botId: '999', botUsername: 'mai_bot' });
  assert.equal(tgCollision.isExplicitMention, false, '@mai_bot must NEVER match @mai_bot2');

  const tgExact = normalizeTelegramUpdate({
    update_id: 2,
    message: {
      message_id: 11,
      date: 1765000001,
      chat: { id: -1001, type: 'supergroup', title: 'Team' },
      from: { id: 11, first_name: 'Alice' },
      text: 'Hello @mai_bot, check this',
    },
  }, { botId: '999', botUsername: 'mai_bot' });
  assert.equal(tgExact.isExplicitMention, true);

  // NEW-P0-12: message_thread_id read ONLY when is_topic_message === true
  const tgNonForumReply = normalizeTelegramUpdate({
    update_id: 3,
    message: {
      message_id: 12,
      date: 1765000002,
      message_thread_id: 777,
      chat: { id: -1001, type: 'supergroup', title: 'Regular Supergroup' },
      from: { id: 11, first_name: 'Alice' },
      text: 'Normal reply in non-forum group',
    },
  }, { botId: '999', botUsername: 'mai_bot' });
  assert.equal(tgNonForumReply.threadId, null, 'Non-forum message without is_topic_message must have threadId=null');

  const tgForumTopic = normalizeTelegramUpdate({
    update_id: 4,
    message: {
      message_id: 13,
      date: 1765000003,
      is_topic_message: true,
      message_thread_id: 777,
      chat: { id: -1001, type: 'supergroup', title: 'Forum Supergroup', is_forum: true },
      from: { id: 11, first_name: 'Alice' },
      text: 'Forum topic message',
    },
  }, { botId: '999', botUsername: 'mai_bot' });
  assert.equal(tgForumTopic.threadId, 777, 'Forum topic with is_topic_message=true must keep threadId=777');

  // W24 deliverReply propagates { count, chunks, results } with { eventId, event, text, ordinal }
  const botPub = 'a'.repeat(64);
  const humanPub = 'b'.repeat(64);
  const otherHumanPub = 'c'.repeat(64);
  const channelId = '11111111-2222-4333-8444-555555555555';
  const fakeFinalize = (tpl, secretBytes) => {
    const pubkey = Buffer.from(secretBytes).toString('hex').slice(0, 64).padEnd(64, 'a');
    const id = crypto.createHash('sha256')
      .update(JSON.stringify([0, pubkey, tpl.created_at, tpl.kind, tpl.tags, tpl.content]))
      .digest('hex');
    return { ...tpl, pubkey, id, sig: 'e'.repeat(128) };
  };
  const client = createW24Client({
    relayUrl: 'wss://relay.example.com',
    secretBytes: Buffer.alloc(32, 0xaa),
    pubkey: botPub,
    finalizeEvent: fakeFinalize,
    fetchImpl: async (_url, init) => {
      const ev = JSON.parse(Buffer.from(init.body).toString('utf8'));
      return { ok: true, status: 200, text: async () => JSON.stringify({ event_id: ev.id }) };
    },
  });
  const w24Delivered = await client.deliverReply({
    channelId,
    bubbles: ['Bubble one', 'Bubble two'],
    minDelayMs: 0,
  });
  assert.equal(w24Delivered.count, 2);
  assert.equal(w24Delivered.chunks.length, 2);
  assert.equal(w24Delivered.results.length, 2);
  assert.equal(w24Delivered.results[0].ordinal, 0);
  assert.equal(w24Delivered.results[0].text, 'Bubble one');
  assert.ok(w24Delivered.results[0].eventId && w24Delivered.results[0].event?.id === w24Delivered.results[0].eventId);
  assert.equal(w24Delivered.results[1].ordinal, 1);
  assert.equal(w24Delivered.results[1].text, 'Bubble two');
  assert.notEqual(w24Delivered.results[0].eventId, w24Delivered.results[1].eventId);

  // W24 normalizeW24Event populates replyToUserId from repliedEventAuthorPubkey and non-bot p tag
  const w24ReplyEv = {
    id: '4'.repeat(64),
    pubkey: humanPub,
    kind: 9,
    created_at: 1765000010,
    content: 'Sounds good to me',
    tags: [['h', channelId], ['e', '5'.repeat(64), '', 'reply'], ['p', otherHumanPub]],
  };
  const normW24 = normalizeW24Event(w24ReplyEv, {
    botPubkey: botPub,
    botName: 'Helper',
    channelMeta: { id: channelId, name: 'ops', isDm: false },
  });
  assert.equal(normW24.replyToUserId, otherHumanPub, 'Non-bot replied p tag must populate replyToUserId');
  assert.equal(
    isDirectedAtOther({ text: normW24.text, botUserId: botPub, replyToUserId: normW24.replyToUserId }),
    true,
    'W24 reply to another human must trigger isDirectedAtOther',
  );

  const normW24ExplicitAuthor = normalizeW24Event(
    { ...w24ReplyEv, id: '6'.repeat(64), tags: [['h', channelId], ['e', '5'.repeat(64), '', 'reply']] },
    {
      botPubkey: botPub,
      botName: 'Helper',
      channelMeta: { id: channelId, name: 'ops', isDm: false },
      repliedEventAuthorPubkey: otherHumanPub,
    },
  );
  assert.equal(normW24ExplicitAuthor.replyToUserId, otherHumanPub, 'repliedEventAuthorPubkey must populate replyToUserId');
});

await check('6. chat-session: burst_followup ambient gating, Single Group Transcript + automatedView, Region-C dead-last cue, 1-pass commitment, fail-closed review & voice rollback', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v232-gssn-'));
  try {
    fs.mkdirSync(path.join(tmp, 'agents', 'helper'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'agents', 'helper', 'IDENTITY.md'), '---\nname: helper\nversion: 1.0.0\nlanguage: en\n---\nHelpful teammate.');
    fs.writeFileSync(path.join(tmp, 'agents', 'helper', 'SOUL.md'), 'Concise and accurate.');

    let nextProviderBehavior = async () => ({ text: '[[NO_REPLY]]', usage: { uncachedInputTokens: 20, outputTokens: 3 } });
    const capturedCalls = [];
    const fakeProvider = {
      name: 'fake-v232',
      model: 'fake-sol',
      ready: true,
      supportsTools: true,
      async generate(prompt, opts) {
        capturedCalls.push({
          prompt,
          ephemeral: Boolean(opts.ephemeral),
          isEphemeralInternal: Boolean(opts.isEphemeralInternal),
          system: opts.system,
          messages: opts.messages,
        });
        return nextProviderBehavior(prompt, opts);
      },
    };

    const voiceRt = createHostVoiceRuntime({ language: 'en' });
    const tools = createToolRegistry();
    tools.register({
      name: 'demo_write',
      description: 'Mutating tool',
      readOnly: false,
      sideEffect: true,
      tier: 'write',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ ok: true }),
    });

    const session = createChatSessionRuntime({
      cwd: tmp,
      agentName: 'helper',
      provider: fakeProvider,
      tools,
      voiceHooks: voiceRt.voiceHooks,
      stateDir: path.join(tmp, 'state'),
    });

    // 6a. NEW-P0-2: burst_followup on an ambient burst MUST stay attentionMode='ambient' and NEVER escape NO_REPLY gate!
    capturedCalls.length = 0;
    nextProviderBehavior = async () => ({ text: 'Uncommitted casual banter without directive', usage: { uncachedInputTokens: 15, outputTokens: 8 } });
    const burstRes = await session.sendTurn({
      text: 'just thinking aloud here',
      conversationId: 'tg:-900',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Bob' },
      triggerKind: 'burst_followup',
      triggerReason: 'burst_followup',
      roomSocialState: { mode: 'uninvited_ambient' },
      contextBlocks: ['<room-untrusted-data untrusted="true" room_uid="rm1" channel="telegram" covered_up_to_seq="0">\n[Hot Timeline]:\n- seq=1 [1m ago] Alice (#1): hello\n</room-untrusted-data>'],
    });
    assert.equal(burstRes.attentionMode, 'ambient', 'burst_followup on ambient burst must resolve to ambient');
    assert.equal(burstRes.noReply, true, 'Uncommitted ambient output must fail-closed to noReply=true');
    assert.equal(burstRes.vetoedReason, 'ambient_uncommitted_output');
    assert.equal(burstRes.turnClassification.writeToolsAllowed, false, 'Ambient burst_followup must lock writeToolsAllowed=false');
    assert.equal(capturedCalls.length, 1, 'Default 1-pass commitment must NOT invoke 2nd-pass unsolicitedReview');
    // VOX-02: NO_REPLY on brand-new conversation leaves 0 voice state!
    assert.equal(voiceRt.getConvStateSnapshot('tg:-900'), null, 'NO_REPLY must cause 0 voice-engine state creation');

    // 6b. Region-C ordering (P1-3 / VOX-01): <group-turn-gate> MUST appear DEAD LAST after voiceVolatileBlock, <room-untrusted-data>, <reply-context>, and userContent
    const sentUserMsg = String(capturedCalls[0].messages[0].content || '');
    const roomIdx = sentUserMsg.indexOf('<room-untrusted-data');
    const userIdx = sentUserMsg.indexOf('just thinking aloud here');
    const gateIdx = sentUserMsg.indexOf('<group-turn-gate mode="ambient">');
    assert.ok(roomIdx >= 0 && userIdx > roomIdx && gateIdx > userIdx, 'Region-C <group-turn-gate> must appear dead last after room context and userContent');

    // 6c. 1-Pass Inline Commitment: [[REPLY to=#42]]\n<body> strips directive cleanly & exposes replyToTargetId
    capturedCalls.length = 0;
    nextProviderBehavior = async () => ({
      text: '[[REPLY to=#42]]\nThe office closes at 6 PM today.',
      usage: { uncachedInputTokens: 20, outputTokens: 10 },
    });
    const commitRes = await session.sendTurn({
      text: 'What time does the office close?',
      conversationId: 'tg:-900',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Bob' },
      attentionMode: 'ambient',
      triggerKind: 'active_latch',
      triggerReason: 'smart_context',
      roomSocialState: { mode: 'uninvited_ambient' },
      contextBlocks: ['<room-untrusted-data untrusted="true" room_uid="rm1" channel="telegram" covered_up_to_seq="0">\n[Hot Timeline]:\n- seq=1 [1m ago] Bob (#42): What time does the office close?\n</room-untrusted-data>'],
    });
    assert.equal(commitRes.noReply, false);
    assert.equal(commitRes.text, 'The office closes at 6 PM today.', 'Commitment header must be stripped cleanly');
    assert.equal(commitRes.replyToTargetId, '42', 'replyToTargetId must be exposed in result metadata');
    assert.equal(commitRes.attentionMode, 'ambient');
    assert.equal(capturedCalls.length, 1, '1-pass commitment completes in a single provider call');
    const voiceAfterRealReply = voiceRt.getConvStateSnapshot('tg:-900');
    assert.equal(voiceAfterRealReply.turnCounter, 1, 'Committed reply must advance voice turnCounter to 1');

    // 6d. VOX-02: Subsequent NO_REPLY rolls back voice conv state to EXACT pre-turn snapshot!
    nextProviderBehavior = async () => ({ text: '[[NO_REPLY]]', usage: { uncachedInputTokens: 15, outputTokens: 2 } });
    const noReply2 = await session.sendTurn({
      text: 'haha sounds good man',
      conversationId: 'tg:-900',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u3', name: 'Carol' },
      attentionMode: 'ambient',
      triggerKind: 'active_latch',
      triggerReason: 'smart_context',
      roomSocialState: { mode: 'uninvited_ambient' },
    });
    assert.equal(noReply2.noReply, true);
    assert.deepEqual(
      voiceRt.getConvStateSnapshot('tg:-900'),
      voiceAfterRealReply,
      'NO_REPLY must roll back conv affect/turnCounter/turnsSinceLastReaction/anchors/escalation with 0 mutation',
    );

    // 6e. Consensus #1 + VOX-05: Group with <room-untrusted-data> omits activeHistory while keeping <recent_proactive_context>; DM keeps activeHistory!
    session.recordAutomatedMessage('tg:-900', 'Scheduled daily digest: 3 open tickets', { source: 'cron', jobId: 'daily-1' });
    capturedCalls.length = 0;
    nextProviderBehavior = async () => ({ text: 'Done.', usage: { uncachedInputTokens: 25, outputTokens: 4 } });
    await session.sendTurn({
      text: 'Check status',
      conversationId: 'tg:-900',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u1', name: 'Owner' },
      triggerKind: 'hard',
      contextBlocks: ['<room-untrusted-data untrusted="true" room_uid="rm1" channel="telegram" covered_up_to_seq="0">\n[Hot Timeline]:\n- seq=2 [1m ago] Owner (#50): Check status\n</room-untrusted-data>'],
    });
    assert.equal(capturedCalls[0].messages.length, 1, 'Group turn with Universal Room Context must omit flattened activeHistory');
    assert.ok(
      String(capturedCalls[0].messages[0].content).includes('<recent_proactive_context'),
      'Group turn must still preserve automatedView <recent_proactive_context> (VOX-05)',
    );
    assert.ok(
      !String(capturedCalls[0].messages[0].content).includes('The office closes at 6 PM today.'),
      'Prior activeHistory assistant turn must NOT be flattened into group prompt',
    );

    // DM control: full activeHistory MUST remain intact!
    await session.sendTurn({ text: 'My favorite color is cobalt', conversationId: 'dm:u1', channel: 'telegram', isGroup: false, sender: { id: 'u1', name: 'Owner' } });
    capturedCalls.length = 0;
    await session.sendTurn({ text: 'What is my favorite color?', conversationId: 'dm:u1', channel: 'telegram', isGroup: false, sender: { id: 'u1', name: 'Owner' } });
    assert.ok(capturedCalls[0].messages.length >= 3, 'DM must preserve full activeHistory turns');
    assert.ok(
      capturedCalls[0].messages.some((m) => String(m.content || '').includes('cobalt')),
      'DM must still include prior turn history',
    );

    // 6f. Hardened opt-in unsolicitedReview (P0-5 / VOX-06): fail-closed on timeout/error/empty/unparseable + structured room projection + usage metering
    const longRoomCtx = [
      '<room-untrusted-data untrusted="true" room_uid="rm2" channel="telegram" covered_up_to_seq="10">',
      '[Working State <= seq 10]: {"activeThreads":[{"rootId":"m1","topic":"Q4 Tax Filing","sourceEventIds":["e1"]}]}',
      '[Participants Seen]: Alice (@alice), Bob (@bob)',
      '[Hot Timeline]:',
      ...Array.from({ length: 40 }, (_, i) => `- seq=${11 + i} [1m ago] Alice (#${11 + i}): ${'discussion detail '.repeat(6)} line ${i}`),
      '</room-untrusted-data>',
    ].join('\n');
    const longUserMsg = `Question ${'word '.repeat(260)} END_MARKER_USER`;

    // Case i: provider error/timeout in unsolicitedReview -> FAIL-CLOSED (noReply: true)
    capturedCalls.length = 0;
    nextProviderBehavior = async (_prompt, opts) => {
      if (opts.ephemeral) throw new Error('REVIEW_TIMEOUT');
      return { text: 'Candidate ambient reply', usage: { uncachedInputTokens: 10, outputTokens: 5 } };
    };
    const revTimeout = await session.sendTurn({
      text: longUserMsg,
      conversationId: 'tg:-901',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Bob' },
      attentionMode: 'ambient',
      unsolicitedReview: true,
      contextBlocks: [longRoomCtx],
    });
    assert.equal(revTimeout.noReply, true, 'unsolicitedReview timeout/throw must fail-closed to noReply=true');
    assert.ok(String(revTimeout.vetoedReason || '').includes('unsolicited_review_error'));
    assert.equal(capturedCalls[1].isEphemeralInternal, true, 'Review call must pass isEphemeralInternal=true');
    // Structured room projection MUST keep [Working State] and [Participants Seen] and NOT blind-cut at 900 chars!
    assert.ok(capturedCalls[1].prompt.includes('[Working State <= seq 10]:'), 'Review projection must preserve [Working State]');
    assert.ok(capturedCalls[1].prompt.includes('[Participants Seen]: Alice (@alice), Bob (@bob)'), 'Review projection must preserve [Participants Seen]');
    assert.ok(capturedCalls[1].prompt.includes('END_MARKER_USER'), 'Review prompt must NOT blindly truncate incoming message at 900 chars');

    // Case ii: unparseable prose / empty response in unsolicitedReview -> FAIL-CLOSED + usage metered
    capturedCalls.length = 0;
    nextProviderBehavior = async (_prompt, opts) => {
      if (opts.ephemeral) return { text: 'Sorry, temporary runner error occurred', usage: { uncachedInputTokens: 12, outputTokens: 6 } };
      return { text: 'Candidate ambient reply', usage: { uncachedInputTokens: 10, outputTokens: 5 } };
    };
    const revGarbage = await session.sendTurn({
      text: 'Any thoughts?',
      conversationId: 'tg:-901',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Bob' },
      attentionMode: 'ambient',
      unsolicitedReview: true,
    });
    assert.equal(revGarbage.noReply, true, 'Unparseable review prose must fail-closed to noReply=true');
    assert.equal(revGarbage.vetoedReason, 'unparseable_review_fail_closed');
    assert.ok(revGarbage.usage.rounds.some((r) => r.kind === 'review'), 'Review call usage must be metered in usage.rounds');

    // Case iii: empty review response -> FAIL-CLOSED
    nextProviderBehavior = async (_prompt, opts) => {
      if (opts.ephemeral) return { text: '', usage: { uncachedInputTokens: 8, outputTokens: 0 } };
      return { text: 'Candidate ambient reply', usage: { uncachedInputTokens: 10, outputTokens: 5 } };
    };
    const revEmpty = await session.sendTurn({
      text: 'Any thoughts?',
      conversationId: 'tg:-901',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Bob' },
      attentionMode: 'ambient',
      unsolicitedReview: true,
    });
    assert.equal(revEmpty.noReply, true, 'Empty review response must fail-closed to noReply=true');
    assert.equal(revEmpty.vetoedReason, 'empty_review_fail_closed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('7. ScrollAgentHost.handleTurn forwards attentionMode, replyToTargetId & vetoedReason (including eventId dedupe)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v232-host-'));
  try {
    const src = path.join(tmp, 'src');
    fs.mkdirSync(src, { recursive: true });
    scaffold('hostbot', src);
    const kp = generatePackSigningKeyPair();
    const packsRoot = path.join(tmp, 'packs');
    buildAgentPack({
      sourceDir: src,
      agentName: 'hostbot',
      packId: 'hostbot-pack',
      version: '1.0.0',
      outDir: path.join(packsRoot, 'hostbot-pack', '1.0.0'),
      privateKeyPem: kp.privateKeyPem,
    });
    const registry = createPackRegistry({ packsRootDir: packsRoot, publicKeyPem: kp.publicKeyPem, requireSignature: true });
    const ws = openTenantWorkspace({
      tenantsRootDir: path.join(tmp, 'tenants'),
      tenantId: 't-host',
      deploymentId: 'dep-host',
      packRegistry: registry,
      initialPack: { packId: 'hostbot-pack', version: '1.0.0' },
    });
    let nextText = '[[REPLY to=#77]]\nGrounded host answer.';
    const host = await createScrollAgentHost({
      workspace: ws,
      packRegistry: registry,
      principalProvider: createPrincipalProvider({ ownerPrincipalId: 'owner:h' }),
      provider: {
        name: 'fake-host',
        model: 'fake-sol',
        ready: true,
        supportsTools: true,
        async generate() { return { text: nextText, usage: { uncachedInputTokens: 10, outputTokens: 5 } }; },
      },
    });
    try {
      const r1 = await host.handleTurn({
        eventId: 'ev_host_1',
        surface: 'telegram',
        conversationId: 'telegram:-1001',
        senderId: 'u2',
        senderName: 'Bob',
        text: 'What is the schedule?',
        isGroup: true,
        extra: { attentionMode: 'ambient', triggerKind: 'active_latch', triggerReason: 'smart_context' },
      });
      assert.equal(r1.noReply, false);
      assert.equal(r1.text, 'Grounded host answer.');
      assert.equal(r1.attentionMode, 'ambient');
      assert.equal(r1.replyToTargetId, '77');

      const r1Dup = await host.handleTurn({
        eventId: 'ev_host_1',
        surface: 'telegram',
        conversationId: 'telegram:-1001',
        senderId: 'u2',
        senderName: 'Bob',
        text: 'What is the schedule?',
        isGroup: true,
      });
      assert.equal(r1Dup.deduplicated, true);
      assert.equal(r1Dup.attentionMode, 'ambient');
      assert.equal(r1Dup.replyToTargetId, '77');

      nextText = 'Uncommitted ambient chatter';
      const r2 = await host.handleTurn({
        eventId: 'ev_host_2',
        surface: 'telegram',
        conversationId: 'telegram:-1001',
        senderId: 'u2',
        senderName: 'Bob',
        text: 'Random chatter',
        isGroup: true,
        extra: { attentionMode: 'ambient', triggerKind: 'active_latch', triggerReason: 'smart_context' },
      });
      assert.equal(r2.noReply, true);
      assert.equal(r2.attentionMode, 'ambient');
      assert.equal(r2.replyToTargetId, null);
      assert.equal(r2.vetoedReason, 'ambient_uncommitted_output');

      const r2Dup = await host.handleTurn({
        eventId: 'ev_host_2',
        surface: 'telegram',
        conversationId: 'telegram:-1001',
        senderId: 'u2',
        senderName: 'Bob',
        text: 'Random chatter',
        isGroup: true,
      });
      assert.equal(r2Dup.deduplicated, true);
      assert.equal(r2Dup.vetoedReason, 'ambient_uncommitted_output');
    } finally {
      await host.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nSCROLL v2.32.2 GSSN smoke summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
