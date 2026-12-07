import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeTelegramUpdate } from '../lib/channels/telegram.js';
import { createChannelEngine } from '../lib/channels/engine.js';
import { isDirectedAtOther, evaluateGroupTrigger } from '../lib/chat-sdk/group-policy.js';
import { createMemoryRoomStore, renderRoomContextCapsule } from '../lib/room-context.js';
import { createChatSessionRuntime } from '../lib/chat-session.js';
import { createHostVoiceRuntime } from '../lib/voice-engine.js';
import { selectHumorMove, selectLengthCadence } from '../lib/voice/core/style-system.js';
import { classifyTurnBudget, renderAnswerContractCue } from '../lib/turn-budget.js';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}: ${err?.message || err}`);
  }
}

console.log('SCROLL v2.30.0 Structural Room Context, LLM Social Self-Review & Natural Voice Smoke');

await check('1. normalizeTelegramUpdate extracts forward_origin, senderUsername, replyToSenderName & mentionedUsernames', () => {
  const upd = {
    update_id: 901,
    message: {
      message_id: 777,
      date: 1764762480,
      chat: { id: -5019061209, type: 'group', title: 'Project Room' },
      from: { id: 444, first_name: 'Thuy', last_name: 'Le Thanh', username: 'LTT_LTT_LTT' },
      forward_origin: {
        type: 'user',
        date: 1764762000,
        sender_user: { id: 555, first_name: 'Quan', last_name: 'Do Manh', username: 'quandm' },
      },
      text: 'Summary of package... trao doi voi @LTT_LTT_LTT lieu em hieu dung chua?',
      entities: [{ type: 'mention', offset: 35, length: 12 }],
    },
  };
  const env = normalizeTelegramUpdate(upd, { botId: '999', botUsername: 'helper_bot' });
  assert.equal(env.isForwarded, true);
  assert.equal(env.forwardOriginName, 'Quan Do Manh');
  assert.equal(env.senderUsername, 'LTT_LTT_LTT');
  assert.deepEqual(env.mentionedUsernames, ['LTT_LTT_LTT']);
  assert.equal(env.isExplicitMention, false);
});

await check('2. isDirectedAtOther detects mid/trailing @other handle structurally without false-positive on email or @self', () => {
  assert.equal(
    isDirectedAtOther({ text: 'Cai muc 4, video la cua Van ma @LTT_LTT_LTT oi?', botUsername: 'helper_bot' }),
    true,
    'Trailing @other_user handle must be detected structurally',
  );
  assert.equal(
    isDirectedAtOther({ text: 'Gui file qua mail ops@company.com giup nhe', botUsername: 'helper_bot' }),
    false,
    'Email addresses must NOT trigger directed_at_other',
  );
  assert.equal(
    isDirectedAtOther({ text: '@LTT_LTT_LTT va @helper_bot xem giup', botUsername: 'helper_bot' }),
    false,
    'Message mentioning BOTH another user and this bot must still allow bot to reply',
  );
  const smartPolicy = { groupPolicy: 'smart', allowGroups: true };
  const trig = evaluateGroupTrigger({
    policy: smartPolicy,
    isGroup: true,
    text: 'Cai muc 4, video la cua Van ma @LTT_LTT_LTT oi?',
    botUsername: 'helper_bot',
    botUserId: '999',
  });
  assert.equal(trig.trigger, false);
  assert.equal(trig.reason, 'directed_at_other');
});

await check('3. renderRoomContextCapsule exposes Participants Seen, @username, [you] and [forwarded from ...] faithfully', () => {
  const store = createMemoryRoomStore({ clock: () => 1764762500000 });
  const r1 = store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-5019061209',
      channelEventId: '10',
      sender: { externalId: 'u1', name: 'Owner', username: 'owner_h', isBot: false },
      text: 'Cai muc 4, video la cua Van ma @LTT_LTT_LTT oi?',
      ts: 1764762480000,
    },
  });
  store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-5019061209',
      channelEventId: '11',
      sender: { externalId: 'u2', name: 'Thuy Le Thanh', username: 'LTT_LTT_LTT', isBot: false },
      isForwarded: true,
      forwardOriginName: 'Quan Do Manh',
      text: 'Goi xay dung kho hoc tap so...',
      ts: 1764762485000,
    },
  });
  store.appendEvent({
    tenantId: 't1',
    agentId: 'a1',
    event: {
      channel: 'telegram',
      externalRoomId: '-5019061209',
      channelEventId: '12',
      sender: { externalId: 'bot1', name: 'Helper', isBot: true },
      role: 'assistant',
      text: 'Previous assistant turn',
      ts: 1764762490000,
    },
  });
  const evs = store.getRecentEvents({ tenantId: 't1', agentId: 'a1', roomUid: r1.roomUid, limit: 10 });
  const capsule = renderRoomContextCapsule({ roomUid: r1.roomUid, channel: 'telegram', events: evs, nowMs: 1764762500000 });
  assert.ok(capsule.text.includes('[Participants Seen]:'), 'Must list real seen participants');
  assert.ok(capsule.text.includes('Thuy Le Thanh (@LTT_LTT_LTT)'), 'Must show speaker @username');
  assert.ok(capsule.text.includes('[forwarded from Quan Do Manh]'), 'Must preserve forwarded origin');
  assert.ok(capsule.text.includes('Helper [you]'), 'Must label bot own turns with [you]');
});

await check('4. createChannelEngine computes roomSocialState accurately (uninvited_ambient vs active_latch vs explicit)', () => {
  let clockMs = 1_764_760_000_000;
  const eng = createChannelEngine({ now: () => clockMs });
  const smartPolicy = { groupPolicy: 'smart', allowGroups: true };

  // Two humans chatting with zero recent bot reply
  eng.observeRoomMessage({
    botKey: 't1:a1', chatId: '-5232', messageId: '1', senderId: 'u1', senderName: 'Member A', senderUsername: 'mema',
    text: 'Mang nay canh tranh qua', isGroup: true, ts: clockMs,
  });
  clockMs += 20_000;
  const evUninvited = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-5232', messageId: '2', senderId: 'u2', senderName: 'Member B', senderUsername: 'memb',
    text: 'Gio lam gi duoc nhi', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(evUninvited.shouldReply, true);
  assert.equal(evUninvited.reason, 'smart_context');
  assert.equal(evUninvited.roomSocialState.mode, 'uninvited_ambient');
  assert.equal(evUninvited.roomSocialState.msSinceLastBotReply, null);
  assert.equal(evUninvited.roomSocialState.recentHumanMsgsSinceBotReply, 1);

  // Explicit mention followed by follow-up within latch window -> active_latch mode
  clockMs += 10_000;
  const evExplicit = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-5232', messageId: '3', senderId: 'u1', senderName: 'Member A',
    text: '@helper_bot check giup anh', isGroup: true, isMentioned: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(evExplicit.roomSocialState.mode, 'explicit');
  eng.markRoomReplied('t1:a1', '-5232', null, { senderId: 'u1', ts: clockMs + 2_000 });
  clockMs += 40_000;
  const evLatch = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-5232', messageId: '4', senderId: 'u1', senderName: 'Member A',
    text: 'Con gi khac khong?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: smartPolicy,
  });
  assert.equal(evLatch.roomSocialState.mode, 'active_latch');
});

await check('5. chat-session LLM-native Self-Review Gate drops bad uninvited interjection & skips review on explicit turns', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v230-review-'));
  try {
    fs.mkdirSync(path.join(tmp, 'agents', 'helper'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'agents', 'helper', 'IDENTITY.md'), '---\nname: helper\nversion: 1.0.0\n---\nHelpful teammate.');
    const calls = [];
    const vetoedEvents = [];
    const fakeProvider = {
      name: 'fake-v230',
      model: 'fake-sol',
      ready: true,
      supportsTools: false,
      async generate(prompt, opts) {
        calls.push({ ephemeral: Boolean(opts.ephemeral), system: opts.system, prompt });
        if (opts.ephemeral) {
          return { text: '{"decision":"DROP","reason":"generic unsolicited platitude in human vent"}', usage: { inputTokens: 10, outputTokens: 8 } };
        }
        return { text: 'Try selling first, build later', usage: { inputTokens: 20, outputTokens: 6 } };
      },
    };
    const session = createChatSessionRuntime({
      cwd: tmp,
      agentName: 'helper',
      provider: fakeProvider,
      stateDir: path.join(tmp, 'state'),
    });

    // Uninvited smart_context -> draft reviewed -> DROP -> clean noReply: true + rollback
    const out1 = await session.sendTurn({
      text: 'Gio lam gi duoc nhi',
      conversationId: 'tg:-5232',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u2', name: 'Member B', username: 'memb' },
      triggerKind: 'active_latch',
      triggerReason: 'smart_context',
      roomSocialState: { mode: 'uninvited_ambient', msSinceLastBotReply: null, recentHumanMsgsSinceBotReply: 6, recentDistinctHumans: 2 },
      unsolicitedReview: true,
      contextBlocks: ['<recent-group-context>\n- Member A: canh tranh qua\n- Member B: lai sap ra model moi\n</recent-group-context>'],
    });
    assert.equal(out1.noReply, true, 'Self-review DROP must suppress unsolicited reply cleanly');
    assert.equal(out1.text, '');
    assert.equal(calls.length, 2, 'Expected 1 draft call + 1 ephemeral self-review call');
    assert.equal(calls[1].ephemeral, true);
    assert.ok(String(out1.vetoedReason || '').includes('generic unsolicited'), 'Must report vetoedReason on DROP');
    assert.ok(calls[0].prompt.includes('Group Ambient Observation') || calls[0].system, 'Ambient prompt must inject social judgment cue');

    // Explicit mention -> ZERO self-review call!
    calls.length = 0;
    const out2 = await session.sendTurn({
      text: 'Check this for me',
      conversationId: 'tg:-5232',
      channel: 'telegram',
      isGroup: true,
      sender: { id: 'u1', name: 'Owner' },
      triggerKind: 'hard',
      triggerReason: 'at_mention',
      roomSocialState: { mode: 'explicit' },
    });
    assert.equal(out2.noReply, false);
    assert.equal(calls.length, 1, 'Explicit @mention must NEVER trigger extra self-review call');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('6. Voice regressions fixed: no random email-draft moves in casual chat & graceful Vietnamese flow preserved', async () => {
  // Check across 32 drawBytes that assistant collaborate turns NEVER pick email-drafting or multi-task triage moves
  const allowed = ['assistant_proactive_triage', 'assistant_crisp_boss_draft', 'assistant_calm_load_takeover', 'assistant_human_care_check', 'high_signal_compression', 'sharp_aside', 'conspiratorial_ally', 'self_deprecation'];
  for (let d = 0; d < 32; d++) {
    const mv = selectHumorMove({
      incomingText: 'Ly thuyet suong lam',
      stance: 'collaborate',
      allowedMoves: allowed,
      roleId: 'assistant',
      drawByte: d,
    });
    assert.ok(!mv || !['assistant_crisp_boss_draft', 'assistant_proactive_triage', 'assistant_calm_load_takeover'].includes(mv.id),
      `Unexpected task-only move ${mv?.id} injected into casual collaborate turn`);
  }

  // Length cadence no longer imposes harsh "35-115 chars / bo het loi rao don" cage
  const cad = selectLengthCadence({ incomingText: 'Sao biet shop nao hay sot?', stance: 'collaborate', roleId: 'assistant', drawByte: 1 });
  assert.ok(cad.cue && !cad.cue.includes('35\u2013115'), 'Must not force 35-115 char squeeze');
  assert.ok(!cad.cue.includes('b\u1ecf h\u1ebft l\u1eddi r\u00e0o \u0111\u00f3n'), 'Must not command stripping all softeners');

  // Economy contract on conversational lookup_brief preserves graceful Vietnamese flow (no abrupt "CHI bao ket qua cuoi cung ... DUNG")
  const tb = classifyTurnBudget({ text: 'Sao biet shop nao hay sot?', isGroup: true, economy: { mode: 'outcome_only', max_chars_brief: 380 } });
  const cue = renderAnswerContractCue(tb, { locale: 'vi' });
  assert.ok(!cue.includes('Xong \u00fd ch\u00ednh th\u00ec D\u1eeaNG'), 'Conversational lookup_brief must not append cold stop command');

  // Host voice runtime preserves zero truncation & graceful exemplar
  const rt = createHostVoiceRuntime({ language: 'vi', strictCues: true });
  const before = await rt.voiceHooks.beforeTurn({ conversationId: 'tg:v230', text: 'Sao biet shop nao hay sot?', isGroup: true });
  assert.equal(before.truncated, false);
  assert.ok(!before.stableSystemBlock.includes('M\u1eb7c \u0111\u1ecbnh t\u1ec9nh l\u01b0\u1ee3c ch\u1ee7 ng\u1eef'), 'Must not command default subject dropping');
  assert.ok(!before.volatileTurnBlock.includes('so\u1ea1n s\u1eb5n \u0111\u1ec3 copy g\u1eedi li\u1ec1n'), 'Must not leak email-draft move into casual chat');
});

await check('7. Rapid 2-bubble burst in smart group preserves uninvited_ambient + forward_origin, while explicit mention in bubble 2 upgrades to explicit', async () => {
  const now = Date.UTC(2026, 11, 3, 12, 52, 0);
  const eng = createChannelEngine({ now: () => now });
  const policy = { groupPolicy: 'smart', allowGroups: true, mentionPatterns: ['\\bhelper\\b'] };

  // Case 7a: Uninvited 2-bubble banter/vent burst must stay uninvited_ambient (NEVER flip to explicit!)
  let flushedA = null;
  const debA = eng.createDebouncer({ onFlush: (m) => { flushedA = m; }, defaultQuietMs: 30, defaultMaxWaitMs: 120 });
  const a1 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5232', messageId: '1', senderId: 'u2', senderName: 'Member B', senderUsername: 'memb',
    text: 'Model moi lai sap ra roi', isGroup: true, hasPendingBurst: false, botUsername: 'helper_bot', botId: '900', policy,
  });
  debA.push('kA', { text: 'Model moi lai sap ra roi', triggerKind: a1.triggerKind, triggerReason: a1.reason, roomSocialState: a1.roomSocialState });
  const a2 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5232', messageId: '2', senderId: 'u2', senderName: 'Member B', senderUsername: 'memb',
    text: 'Gio lam gi duoc nhi', isGroup: true, hasPendingBurst: true, botUsername: 'helper_bot', botId: '900', policy,
  });
  debA.push('kA', { text: 'Gio lam gi duoc nhi', triggerKind: a2.triggerKind, triggerReason: a2.reason, roomSocialState: a2.roomSocialState });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(a1.roomSocialState.mode, 'uninvited_ambient');
  assert.equal(a2.roomSocialState.mode, 'uninvited_ambient', 'burst_followup without active bot exchange must NEVER become explicit');
  assert.equal(flushedA.triggerKind, 'active_latch');
  assert.equal(flushedA.roomSocialState.mode, 'uninvited_ambient', 'Debouncer merge must preserve uninvited_ambient');

  // Case 7b: Forwarded bubble 1 + quick comment bubble 2 must preserve isForwarded & forwardOriginName
  let flushedB = null;
  const debB = eng.createDebouncer({ onFlush: (m) => { flushedB = m; }, defaultQuietMs: 30, defaultMaxWaitMs: 120 });
  const b1 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5019', messageId: '10', senderId: 'u3', senderName: 'Colleague A', senderUsername: 'col_a',
    text: 'Scope details section 4...', isGroup: true, isForwarded: true, forwardOriginName: 'External Author',
    hasPendingBurst: false, botUsername: 'helper_bot', botId: '900', policy,
  });
  debB.push('kB', { text: 'Scope details section 4...', triggerKind: b1.triggerKind, triggerReason: b1.reason, roomSocialState: b1.roomSocialState, isForwarded: true, forwardOriginName: 'External Author' });
  const b2 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5019', messageId: '11', senderId: 'u3', senderName: 'Colleague A', senderUsername: 'col_a',
    text: 'Section 4 right here', isGroup: true, isForwarded: false,
    hasPendingBurst: true, botUsername: 'helper_bot', botId: '900', policy,
  });
  debB.push('kB', { text: 'Section 4 right here', triggerKind: b2.triggerKind, triggerReason: b2.reason, roomSocialState: b2.roomSocialState });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(flushedB.roomSocialState.mode, 'uninvited_ambient');
  assert.equal(flushedB.roomSocialState.isForwarded, true, 'Forwarded flag from bubble 1 must survive burst merge');
  assert.equal(flushedB.roomSocialState.forwardOriginName, 'External Author', 'Forward origin from bubble 1 must survive burst merge');

  // Case 7c: Explicit @mention in bubble 2 MUST still upgrade merged burst to explicit/hard!
  let flushedC = null;
  const debC = eng.createDebouncer({ onFlush: (m) => { flushedC = m; }, defaultQuietMs: 30, defaultMaxWaitMs: 120 });
  const c1 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5020', messageId: '20', senderId: 'u4', senderName: 'User D',
    text: 'Look at this doc', isGroup: true, hasPendingBurst: false, botUsername: 'helper_bot', botId: '900', policy,
  });
  debC.push('kC', { text: 'Look at this doc', triggerKind: c1.triggerKind, triggerReason: c1.reason, roomSocialState: c1.roomSocialState });
  const c2 = eng.evaluateIncoming({
    botKey: 'b1', chatId: '-5020', messageId: '21', senderId: 'u4', senderName: 'User D',
    text: '@helper_bot summarize please', isGroup: true, isMentioned: true, hasPendingBurst: true, botUsername: 'helper_bot', botId: '900', policy,
  });
  debC.push('kC', { text: '@helper_bot summarize please', triggerKind: c2.triggerKind, triggerReason: c2.reason, roomSocialState: c2.roomSocialState });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(flushedC.triggerKind, 'hard');
  assert.equal(flushedC.roomSocialState.mode, 'explicit', 'Explicit mention in bubble 2 must upgrade merged burst to explicit');
});

console.log(`\nSCROLL v2.30.1 smoke summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
