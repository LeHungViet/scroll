import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createHostVoiceRuntime,
  splitSmartBubbles,
  applyClaimSafeHumanTexture,
} from '../lib/voice-engine.js';
import {
  GROUP_POLICIES,
  evaluateGroupTrigger,
  isDirectedAtOther,
  isBareGroupAck,
} from '../lib/chat-sdk/group-policy.js';
import { createChannelEngine } from '../lib/channels/engine.js';
import { createChatSessionRuntime } from '../lib/chat-session.js';
import { createToolRegistry } from '../lib/tools.js';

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

console.log('SCROLL v2.28.0 Voice v4.2 + Active Group Latch & Smart Context Smoke');

await check('1. volatileTurnBlock never truncates mid-sentence and delivers all downstream cues', async () => {
  const rt = createHostVoiceRuntime({
    language: 'vi',
    strictCues: true,
    getExtraWeights: () => ({
      preset: 'ca-tinh',
      voiceMode: 'auto',
      voiceGender: 'female',
      voiceRole: 'assistant',
      humanError: true,
      adaptiveLevel: 3,
      initiative: 3,
      assertiveness: 4,
      reserve: 1,
      warmth: 5,
      wit: 4,
    }),
  });
  const before = await rt.voiceHooks.beforeTurn({
    conversationId: 'tg:group-test-1',
    text: 't\u00f3m t\u1eaft v\u1ea5n \u0111\u1ec1 n\u00e0y cho anh',
    isGroup: true,
    sender: { isOwner: true },
  });
  assert.equal(before.truncated, false, 'volatileTurnBlock must NOT truncate');
  assert.deepEqual(before.droppedCues, [], 'Zero cues may be dropped');
  assert.equal(rt.cueMetrics.truncatedCount, 0);
  assert.ok(before.includedCues.includes('voice_dna'), 'voice_dna must be included');
  assert.ok(before.includedCues.includes('humor_move'), 'humor_move must NOT be chopped off');
  assert.ok(before.includedCues.includes('icon_palette'), 'icon_palette must NOT be chopped off');
  assert.ok(before.includedCues.includes('length_cadence'), 'length_cadence must NOT be chopped off');
  assert.ok(!before.volatileTurnBlock.endsWith('\u201cD\u1ea1'), 'Must never slice mid-quote');
  assert.ok(
    !before.volatileTurnBlock.includes('g\u00f3i g\u1ecdn trong 1 tin'),
    'eq_intelligence must NOT contradict stableSystemBlock bubble splitting',
  );
});

await check('2. splitSmartBubbles splits single-paragraph prose >= 210c into 2 balanced bubbles without corrupting claims', async () => {
  const prose = 'C\u00f3 tin \u0111\u1ed3n \u0111\u00f3 anh, nh\u01b0ng ch\u01b0a c\u00f3 b\u1eb1ng ch\u1ee9ng c\u00f4ng khai n\u00e0o cho th\u1ea5y ai \u0111\u00e3 ph\u00e1 \u0111\u01b0\u1ee3c RSA-2048. K\u1ebft qu\u1ea3 v\u1eeba c\u00f4ng b\u1ed1 ch\u1ec9 l\u00e0 ph\u00e1t hi\u1ec7n l\u00fd thuy\u1ebft v\u1ec1 m\u1eadt m\u00e3 h\u1eadu l\u01b0\u1ee3ng t\u1eed, kh\u00f4ng ph\u1ea3i v\u1ec1 RSA. Ch\u01b0a c\u00f3 c\u0103n c\u1ee9 n\u00e0o cho th\u1ea5y h\u1ec7 th\u1ed1ng ng\u00e2n h\u00e0ng hay email \u0111ang b\u1ecb ph\u00e1 v\u1ee1.';
  const bubbles = splitSmartBubbles(prose, { smartBubbles: true, maxBubbles: 2 });
  assert.equal(bubbles.length, 2, `Expected 2 bubbles, got ${bubbles.length}`);
  assert.ok(bubbles[0].includes('RSA-2048'), 'RSA-2048 must remain intact');
  assert.ok(bubbles[0].length >= 55 && bubbles[1].length >= 55, 'Bubbles must be balanced');

  // Must NOT split code blocks or short messages or break decimals/abbreviations
  const codeBlock = '```js\nconst v = "2.28.0";\nconsole.log("hello world. another sentence here. more code to exceed 220 characters easily in one fenced block.");\n```';
  assert.equal(splitSmartBubbles(codeBlock, { smartBubbles: true }).length, 1);
  const shortMsg = 'Ch\u01b0a c\u00f3 b\u1eb1ng ch\u1ee9ng n\u00e0o ph\u00e1 \u0111\u01b0\u1ee3c RSA-2048 \u0111\u00e2u anh.';
  assert.equal(splitSmartBubbles(shortMsg, { smartBubbles: true }).length, 1);
});

await check('3. Everyday tech terms (RSA-2048, GPT-5) allow casual trailing-dot softening while formal invoices stay locked 0%', async () => {
  const techBubbles = [
    'C\u00f3 tin \u0111\u1ed3n \u0111\u00f3 anh, nh\u01b0ng ch\u01b0a ai ph\u00e1 \u0111\u01b0\u1ee3c RSA-2048 \u0111\u00e2u.',
    'M\u1ea5y b\u00e0i g\u1ea7n \u0111\u00e2y ch\u1ec9 n\u00f3i v\u1ec1 m\u1eadt m\u00e3 h\u1eadu l\u01b0\u1ee3ng t\u1eed th\u00f4i.',
  ];
  const techRes = applyClaimSafeHumanTexture(techBubbles, {
    enabled: true,
    allowHumanError: true,
    effectiveMode: 'vi_natural',
    language: 'vi',
    deliveryStyle: 'plain_chat',
    isSerious: false,
    isHighStakes: false,
    stance: 'collaborate',
    seed: 'tech-test',
  });
  assert.equal(techRes.trailingDotStripped, true, 'Tech-term casual chat must drop stiff trailing periods');
  assert.ok(techRes.bubbles[0].includes('RSA-2048'), 'RSA-2048 token must stay 100% untouched');
  assert.ok(!techRes.bubbles[0].endsWith('.'));
  assert.ok(!techRes.bubbles[1].endsWith('.'));

  // Formal invoice / currency / legal doc code MUST stay 0% untouched
  const invoiceRes = applyClaimSafeHumanTexture(['H\u00f3a \u0111\u01a1n INV-2026-001 t\u1ed5ng 15.500.000\u0111 \u0111\u00e3 thanh to\u00e1n xong.'], {
    enabled: true,
    allowHumanError: true,
    effectiveMode: 'vi_natural',
    language: 'vi',
    deliveryStyle: 'plain_chat',
    seed: 'inv-test',
  });
  assert.equal(invoiceRes.applied, false, 'Formal invoice + currency must stay 0% human error');
  assert.equal(invoiceRes.trailingDotStripped, false, 'Formal invoice + currency must keep crisp punctuation');
});

await check('4. GROUP_POLICIES includes smart + evaluateGroupTrigger handles smart context vs directed-at-other vs bare ack', async () => {
  assert.ok(GROUP_POLICIES.includes('smart'));
  assert.equal(isBareGroupAck('ok'), true);
  assert.equal(isBareGroupAck('haha'), true);
  assert.equal(isBareGroupAck('RSA2048 bi pha chua?'), false);
  assert.equal(isDirectedAtOther({ text: '@other_person di an khong', botUsername: 'helper_bot' }), true);
  assert.equal(isDirectedAtOther({ text: 'AT \u01a1i ki\u1ec3m tra h\u00f3a \u0111\u01a1n', botUsername: 'helper_bot' }), true);
  assert.equal(isDirectedAtOther({ text: 'H\u00f9ng \u01a1i tr\u01b0a nay \u0103n ph\u1edf kh\u00f4ng', botUsername: 'helper_bot' }), true);
  assert.equal(isDirectedAtOther({ text: 'em \u01a1i xem gi\u00fap anh', botUsername: 'helper_bot' }), false);
  assert.equal(isDirectedAtOther({ text: 'tr\u1eddi \u01a1i c\u00e1i RSA-2048 n\u00e0y l\u00e0 sao', botUsername: 'helper_bot' }), false);
  assert.equal(isDirectedAtOther({ text: 'hoi tiep', botUsername: 'helper_bot', botUserId: '100', replyToUserId: '200' }), true);
  assert.equal(isDirectedAtOther({ text: 'hoi tiep', botUsername: 'helper_bot', botUserId: '100', replyToUserId: '100' }), false);

  const smartPolicy = { groupPolicy: 'smart', allowGroups: true, mentionPatterns: ['\\bhelper\\b'] };
  const tExplicit = evaluateGroupTrigger({ policy: smartPolicy, isGroup: true, text: '@helper_bot xem giup', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(tExplicit.trigger, true);
  assert.equal(tExplicit.triggerKind, 'hard');

  const tAmbient = evaluateGroupTrigger({ policy: smartPolicy, isGroup: true, text: 'Hinh nhu RSA2048 bi pha roi dung khong', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(tAmbient.trigger, true);
  assert.equal(tAmbient.reason, 'smart_context');
  assert.equal(tAmbient.triggerKind, 'active_latch');

  const tOther = evaluateGroupTrigger({ policy: smartPolicy, isGroup: true, text: '@colleague_bot check this', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(tOther.trigger, false);
  assert.equal(tOther.reason, 'directed_at_other');

  const tAck = evaluateGroupTrigger({ policy: smartPolicy, isGroup: true, text: 'ok', botUsername: 'helper_bot', botUserId: '100' });
  assert.equal(tAck.trigger, false);
  assert.equal(tAck.reason, 'bare_group_ack');
});

await check('5. Active Conversation Latch in mention mode wakes follow-up within 4 min and skips off-target/expired/cap', async () => {
  let clockMs = 1_700_000_000_000;
  const eng = createChannelEngine({ now: () => clockMs });
  const mentionPolicy = { groupPolicy: 'mention', allowGroups: true, activeLatchEnabled: true, activeLatchWindowMs: 240_000 };

  // Before any bot reply, unmentioned message stays silent
  const r0 = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '1', senderId: 'u1', senderName: 'Owner',
    text: 'Hinh nhu RSA2048 bi pha roi dung khong', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(r0.shouldReply, false);

  // Explicit mention wakes hard turn
  const r1 = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '2', senderId: 'u1', senderName: 'Owner',
    text: '@helper_bot tom tat bai nay', isGroup: true, isMentioned: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(r1.shouldReply, true);
  assert.equal(r1.triggerKind, 'hard');

  // Bot delivers reply -> opens latch window
  clockMs += 5_000;
  eng.markRoomReplied('t1:a1', '-1001', null, { senderId: 'u1', ts: clockMs });

  // 2 minutes later, same user asks follow-up WITHOUT @tag or Reply -> active_latch fires!
  clockMs += 120_000;
  const r2 = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '3', senderId: 'u1', senderName: 'Owner',
    text: 'Hinh nhu co tin don RSA2048 bi pha roi dung khong', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(r2.shouldReply, true);
  assert.equal(r2.reason, 'active_latch');
  assert.equal(r2.triggerKind, 'active_latch');
  assert.equal(r2.isContextualGate, true);

  // Reply directly to ANOTHER human in the same room -> ignored even during latch!
  const rOther = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '4', senderId: 'u1', senderName: 'Owner',
    text: 'Trua nay an gi nhi?', isGroup: true, botUsername: 'helper_bot', botId: '999', replyToUserId: 'u2', policy: mentionPolicy,
  });
  assert.equal(rOther.shouldReply, false);

  // Peer bot explicitly claims messageId=4b -> bot t1:a1 active_latch MUST NOT double-fire on same messageId!
  const rPeerClaim = eng.evaluateIncoming({
    botKey: 't1:a2', chatId: '-1001', messageId: '4b', senderId: 'u1', senderName: 'Owner',
    text: '@peer_bot check nhanh giup', isGroup: true, isMentioned: true, botUsername: 'peer_bot', botId: '888', policy: mentionPolicy,
  });
  assert.equal(rPeerClaim.shouldReply, true);
  const rCollisionCheck = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '4b', senderId: 'u1', senderName: 'Owner',
    text: 'check nhanh giup', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(rCollisionCheck.shouldReply, false, 'Peer-claimed messageId must NEVER trigger another bot active_latch');
  assert.equal(rCollisionCheck.reason, 'claimed_by_peer_bot');

  // After 4 min window expires -> latch closes!
  clockMs += 300_000;
  const rExpired = eng.evaluateIncoming({
    botKey: 't1:a1', chatId: '-1001', messageId: '5', senderId: 'u1', senderName: 'Owner',
    text: 'Con gi khac khong?', isGroup: true, botUsername: 'helper_bot', botId: '999', policy: mentionPolicy,
  });
  assert.equal(rExpired.shouldReply, false);
});

await check('6. chat-session active_latch injects Selective Silence cue, locks write tools, forwards rawUserText & rolls back NO_REPLY cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v228-latch-'));
  try {
    fs.mkdirSync(path.join(tmp, 'agents', 'helper'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'agents', 'helper', 'IDENTITY.md'), '---\nname: helper\nversion: 1.0.0\n---\nYou are a helpful assistant.');
    const captured = [];
    let writeExecuted = false;
    let writeToolBlockedResult = null;
    const fakeProvider = {
      name: 'fake-v228',
      model: 'fake-sol',
      ready: true,
      supportsTools: true,
      async generate(prompt, opts) {
        captured.push({ prompt, rawUserText: opts.rawUserText, messages: opts.messages, tools: opts.tools });
        if (typeof opts.onToolCall === 'function') {
          writeToolBlockedResult = await opts.onToolCall({ tool: 'demo_write', arguments: {}, callId: 'c1' });
        }
        return { text: 'NO_REPLY', usage: { inputTokens: 10, outputTokens: 2 } };
      },
    };
    const tools = createToolRegistry();
    tools.register({
      name: 'demo_write',
      description: 'Write tool that must be blocked on active_latch',
      readOnly: false,
      sideEffect: true,
      tier: 'write',
      parameters: { type: 'object', properties: {} },
      execute: async () => { writeExecuted = true; return { ok: true }; },
    });
    const session = createChatSessionRuntime({
      cwd: tmp,
      agentName: 'helper',
      provider: fakeProvider,
      tools,
      stateDir: path.join(tmp, 'state'),
    });
    const out = await session.sendTurn({
      text: 'Trua nay hai ong di an pho khong?',
      conversationId: 'tg:-1001',
      channel: 'telegram',
      isGroup: true,
      triggerKind: 'active_latch',
      sender: { id: 'u1', name: 'Owner', isOwner: true },
      contextBlocks: ['<recent-group-context>\n- Member: Hello\n</recent-group-context>'],
    });
    assert.equal(out.noReply, true, 'NO_REPLY sentinel must set out.noReply=true');
    assert.equal(out.text, '', 'NO_REPLY must return empty text');
    assert.deepEqual(out.bubbles, [], 'NO_REPLY must return empty bubbles');
    assert.equal(out.turnClassification?.writeToolsAllowed, false, 'active_latch must lock writeToolsAllowed=false');
    assert.equal(writeExecuted, false, 'Mutating write tool MUST NOT execute on active_latch');
    assert.equal(writeToolBlockedResult?.ok, false, 'Mutating write tool call MUST be rejected on active_latch');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].rawUserText, 'Trua nay hai ong di an pho khong?', 'rawUserText must be unwrapped user message');
    const lastMsg = String(captured[0].messages?.at(-1)?.content || '');
    assert.ok(lastMsg.includes('[Group Contextual Gate -- Selective Silence]'), 'Must inject Selective Silence cue on active_latch');
    assert.ok(lastMsg.includes('<recent-group-context>'), 'Must still deliver contextBlocks to LLM in Region C');
    // Verify 0 history pollution on NO_REPLY rollback
    const histFile = path.join(tmp, 'state', 'sessions', `${encodeURIComponent('tg:-1001')}.jsonl`);
    const histLines = fs.existsSync(histFile) ? fs.readFileSync(histFile, 'utf8').trim().split('\n').filter(Boolean) : [];
    assert.equal(histLines.length, 0, 'NO_REPLY rollback must leave zero polluted history lines');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
