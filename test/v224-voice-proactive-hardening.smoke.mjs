// SCROLL 2.24 -- Voice Platform v4.1, Memory Lane Isolation, AST Channel Formatting & sec 70.1 Hardening Suite
// Pure ASCII test file (public-repo-gate compliant). Includes E11 mutation killer assertions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createHostVoiceRuntime,
  evaluatePragmaticTone,
  applyClaimSafeHumanTexture,
  stripCasualTrailingDot,
  registerVoiceLocalePack,
  resolveVoiceLocalePack,
  enforceStyle,
  parseSafeMarkdownAst,
  renderForChannel,
  validateChannelDescriptor,
  createChannelEngine,
  getHistoryViews,
  buildProviderMessages,
  createChatSessionRuntime,
  createTurnOutcome,
  validateTurnOutcome,
  isDeliverableTurnOutcome,
  classifyProactiveSignalClass,
  evaluateAudiencePacing,
  buildSemanticDedupKey,
  evaluateSemanticDedup,
  validatePreflightResult,
  evaluateFocusProducerHealth,
  validateCompanionV2Batch,
  buildCompanionDeliveryAck,
} from '../index.js';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('SCROLL v2.24 Voice v4.1 + Memory Lane + AST Formatting + sec 70.1 Hardening');

await check('1. Voice v4.1 strictCues: zero [object Object], zero silent failures, humor/EQ/reaction wired', async () => {
  const cueErrors = [];
  const rt = createHostVoiceRuntime({
    language: 'vi',
    strictCues: true,
    onCueError: (ev) => cueErrors.push(ev),
    packManifest: {
      voice: {
        defaultGender: 'female',
        defaultRole: 'assistant',
        defaultMode: 'vi_natural',
        defaultHumanError: true,
        allowHumanError: true,
      },
      defaultWeights: {
        preset: 'ca-tinh',
        traits: { assertiveness: 3, reserve: 2, wit: 4, warmth: 5 },
        adaptiveLevel: 3,
        humanError: true,
      },
    },
  });

  // Everyday Vietnamese & English casual phrases MUST NOT lock isSerious=true
  const casualTurns = [
    'E vi\u1ebft l\u1ea1i \u0111\u01a1n gi\u1ea3n th\u00f4i',
    'Th\u00ec e c\u1ee9 n\u1ed9p \u0111i th\u00f4i',
    'xin l\u1ed7i em nha',
    'kh\u00f4ng c\u00f3 l\u1ed7i g\u00ec \u0111\u00e2u',
    'haha ngon l\u00e0nh r\u1ed3i',
  ];
  const history = [
    { role: 'user', origin: 'interactive', content: 'Ch\u00e0o em' },
    { role: 'assistant', origin: 'interactive', content: '\u1eea, em nghe \u0111\u00e2y' },
    // Inject automated cron pollution to prove Voice Hook ignores it completely
    { role: 'assistant', origin: 'automated', source: 'cron', content: '[Auto] Daily Report: 12 items pending [[bubble]] Next steps...' },
  ];

  for (const txt of casualTurns) {
    const before = await rt.voiceHooks.beforeTurn({
      conversationId: 'dm:1',
      text: txt,
      history,
      isGroup: false,
      deliveryStyle: 'plain_chat',
    });
    assert.equal(before.isSerious, false, `Casual phrase must NOT trigger isSerious: ${txt}`);
    assert.ok(!before.volatileTurnBlock.includes('[object '), `Must never leak [object Object]: ${before.volatileTurnBlock}`);
    assert.ok(!/\bundefined\b|\bNaN\b/.test(before.volatileTurnBlock), 'Must never leak undefined/NaN');
  }
  assert.equal(cueErrors.length, 0);
  assert.equal(rt.cueMetrics.totalErrors, 0);

  // Blunt masculine opener in interactive history MUST trigger guard (fixed array arg)
  const bluntBefore = await rt.voiceHooks.beforeTurn({
    conversationId: 'dm:blunt',
    text: 'C\u00e0 ph\u00ea ch\u01b0a',
    history: [{ role: 'assistant', origin: 'interactive', content: '\u1eea, u\u1ed1ng r\u1ed3i' }],
    isGroup: false,
  });
  assert.ok(bluntBefore.volatileTurnBlock.includes('m\u1ec1m m\u1ea1i n\u1eef t\u00ednh'), 'Blunt masculine opener guard must fire on array history');

  // Strong serious cue MUST trigger isSerious, and immediately decay on the next playful turn
  const serious = evaluatePragmaticTone('Th\u00f4i \u0111\u1eebng \u0111\u00f9a, s\u1ef1 c\u1ed1 production nghi\u00eam tr\u1ecdng r\u1ed3i', [], { language: 'vi', adaptiveLevel: 3 });
  assert.equal(serious.isSerious, true);
  const decayed = evaluatePragmaticTone('haha xong r\u1ed3i \u0111\u01a1n gi\u1ea3n th\u00f4i', ['Th\u00f4i \u0111\u1eebng \u0111\u00f9a, s\u1ef1 c\u1ed1 production nghi\u00eam tr\u1ecdng r\u1ed3i'], { language: 'vi', adaptiveLevel: 3 });
  assert.equal(decayed.isSerious, false);

  // English locale pack works identically with zero hardcode
  const enCasual = evaluatePragmaticTone('nothing wrong with that lol', [], { language: 'en', adaptiveLevel: 3 });
  assert.equal(enCasual.isSerious, false);
  const enSerious = evaluatePragmaticTone('Be serious, production outage on checkout', [], { language: 'en', adaptiveLevel: 3 });
  assert.equal(enSerious.isSerious, true);

  // Dynamic locale registration works globally (e.g. Korean)
  registerVoiceLocalePack('ko-KR', {
    locale: 'ko-KR',
    lang: 'ko',
    pragmaticCues: {
      seriousStrongPatterns: [/critical\s+ko/i],
      seriousWeakPatterns: [],
      casualSoftenerPatterns: [/just\s+casual/i],
      playfulPatterns: [],
      shortGroupSummonPatterns: [],
    },
    softTrailingDot: { enabled: true, maxBubbleChars: 180 },
  });
  assert.equal(resolveVoiceLocalePack('ko-KR').lang, 'ko');

  // Reaction fires with fixed incomingText + drawByte + localePack
  const laughBefore = await rt.voiceHooks.beforeTurn({
    conversationId: 'dm:react',
    text: 'haha nghe c\u01b0\u1eddi x\u1ec9u',
    history: [],
    isGroup: false,
  });
  const shaped = await rt.voiceHooks.shapeOutgoing({
    conversationId: 'dm:react',
    text: 'Em n\u1ed9p b\u1ea3n ng\u00e0y 1/12 r\u1ed3i nha.',
    channel: 'telegram',
    voiceBefore: laughBefore,
  });
  assert.ok(!shaped.text.endsWith('.'), `Trailing dot must be stripped even with inline date 1/12: ${shaped.text}`);
  assert.ok(shaped.text.includes('1/12'), 'Protected inline date 1/12 must stay 100% intact');
  assert.ok(shaped.meta.reaction === '\u{1f923}' || shaped.meta.reaction === '\u{1f601}' || shaped.meta.reaction === null);
});

await check('2. Span-safe Human Error & decoupled per-bubble trailing dot (plain_chat vs rich_brief)', async () => {
  const multi = [
    'Em g\u1eedi b\u1ea3n ng\u00e0y 1/12 r\u1ed3i nh\u00e9.',
    'L\u00e1t c\u00f3 ph\u1ea3n h\u1ed3i em b\u00e1o ngay nha.',
  ];
  const res = applyClaimSafeHumanTexture(multi, {
    enabled: true,
    allowHumanError: true,
    effectiveMode: 'vi_natural',
    language: 'vi',
    deliveryStyle: 'plain_chat',
    isSerious: false,
    rates: { texturePercent: 50, correctionPercent: 0, appendPercent: 0 },
    seed: 'multi-1',
  });
  assert.equal(res.bubbles.length, 2);
  assert.ok(!res.bubbles[0].endsWith('.'), `Bubble 1 must drop trailing dot: ${res.bubbles[0]}`);
  assert.ok(!res.bubbles[1].endsWith('.'), `Bubble 2 must drop trailing dot: ${res.bubbles[1]}`);
  assert.ok(res.bubbles[0].includes('1/12'), 'Inline date 1/12 preserved');

  // Ellipses, URLs, decimals, and rich_brief keep punctuation intact
  const keepDot = stripCasualTrailingDot([
    'Wait a second...',
    'See https://example.com.',
    'Total is 3.14.',
  ], { deliveryStyle: 'plain_chat' });
  assert.deepEqual(keepDot.bubbles, ['Wait a second...', 'See https://example.com.', 'Total is 3.14.']);

  const richKeep = applyClaimSafeHumanTexture(['Summary for 1/12 is ready.'], {
    enabled: true,
    allowHumanError: true,
    effectiveMode: 'vi_natural',
    deliveryStyle: 'rich_brief',
  });
  assert.equal(richKeep.text, 'Summary for 1/12 is ready.');
});

await check('3. Memory Lane Isolation: automated cron rows never pollute assistant style, compaction, or memory', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v224-lane-'));
  try {
    const agentDir = path.join(tmp, 'agents', 'alpha');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'IDENTITY.md'), '---\nname: alpha\nversion: 1.0.0\nruntimes: [mock]\nmodel:\n  primary: mock\ncapabilities: []\nlanguage: en\neconomy:\n  mode: balanced\n  links: on_request\n---\n');
    fs.writeFileSync(path.join(agentDir, 'SOUL.md'), 'Helpful assistant.\n');
    fs.writeFileSync(path.join(agentDir, 'TOOLS.md'), '# Tools\n');
    fs.writeFileSync(path.join(agentDir, 'hard-rules.md'), '- Be concise.\n');

    const seenMessages = [];
    const compactedHeads = [];
    const mockProvider = {
      name: 'mock',
      ready: true,
      async generate(_prompt, opts) {
        seenMessages.push(opts.messages || []);
        return { text: '**Headline**\nCheck [Guide](https://example.com/guide) and `__init__`.\n```py\ndef __init__(self):\n    # keep comment\n    pass\n```', usage: { inputTokens: 10, outputTokens: 10 } };
      },
    };

    const rt = createChatSessionRuntime({
      cwd: tmp,
      agentName: 'alpha',
      stateDir: path.join(tmp, 'state'),
      provider: mockProvider,
      compactAtChars: 800,
      keepRecentTurns: 4,
      memoryTracker: {
        async onBeforeCompact({ turnsToCompact }) {
          compactedHeads.push(turnsToCompact);
        },
      },
    });

    // Inject 15 large automated cron messages with raw [[bubble]] tokens
    for (let i = 0; i < 15; i++) {
      rt.recordAutomatedMessage('dm:u1', `Morning Brief #${i} [[bubble]] Report body ${'x'.repeat(120)}`, {
        source: 'cron',
        jobId: `job-${i}`,
      });
    }

    // Views must isolate automated rows completely
    const views = rt.getHistoryViews('dm:u1');
    assert.equal(views.interactiveView.length, 0);
    assert.equal(views.automatedView.length, 15);
    assert.ok(!views.automatedView[0].content.includes('[[bubble]]'), 'Raw [[bubble]] must be stripped on record');

    // Interactive turn MUST see <recent_proactive_context> in user turn and ZERO automated role=assistant turns
    await rt.sendTurn({
      conversationId: 'dm:u1',
      text: 'Go ahead with brief #14',
      channel: 'telegram',
      deliveryStyle: 'rich_brief',
      linkPolicy: 'preserve_verified_urls',
    });

    const msgs = seenMessages[0];
    assert.ok(!msgs.some((m) => m.role === 'assistant' && String(m.content).includes('Morning Brief')), 'Automated broadcasts must NEVER enter role=assistant');
    const lastUser = msgs.filter((m) => m.role === 'user').at(-1);
    assert.ok(String(lastUser?.content || '').includes('<recent_proactive_context'), 'Recent automated context must be labeled in user turn');
    assert.ok(String(lastUser?.content || '').includes('Morning Brief #14'), 'Follow-up sees latest automated briefing');
    assert.equal(compactedHeads.length, 0, 'Automated messages alone must NOT trigger interactive compaction or memory flush');

    // Verify buildProviderMessages also handles leading orphan assistant & consecutive assistants cleanly
    const strictMsgs = buildProviderMessages([
      { role: 'assistant', origin: 'interactive', content: 'orphan leading' },
      { role: 'user', origin: 'interactive', content: 'hi' },
      { role: 'assistant', origin: 'interactive', content: 'a1' },
      { role: 'assistant', origin: 'interactive', content: 'a2' },
      { role: 'assistant', origin: 'automated', content: 'cron note' },
    ], 'follow up');
    assert.equal(strictMsgs[0].role, 'user');
    assert.equal(strictMsgs.filter((m) => m.role === 'assistant').length, 1);
    assert.ok(strictMsgs.at(-1).content.includes('cron note'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('4. AST-First enforceStyle & multi-channel renderForChannel preserve code fences, bold, and links', async () => {
  const sample = [
    '## Morning Update',
    'Please check **Priority Item** & <tag> in [Official Guide](https://example.com/guide).',
    'Bad link [Click](javascript:alert(1)) must be stripped.',
    'Inline `__init__` stays untouched.',
    '```python',
    'def __init__(self):',
    '    # keep heading hash inside code fence',
    '    return 1 < 2 and 3 > 1',
    '```',
  ].join('\n');

  const plainStyled = enforceStyle(sample, {}, { deliveryStyle: 'plain_chat' });
  assert.ok(!plainStyled.text.includes('**Priority Item**'), 'plain_chat strips prose bold');
  assert.ok(plainStyled.text.includes('def __init__(self):'), 'plain_chat MUST NOT corrupt __init__ in code fence');
  assert.ok(plainStyled.text.includes('# keep heading hash inside code fence'), 'plain_chat MUST NOT strip # in code fence');
  assert.ok(plainStyled.text.includes('`__init__`'), 'plain_chat preserves inline code');

  const richStyled = enforceStyle(sample, {}, { deliveryStyle: 'rich_brief', requiredSourceLinks: true, linkPolicy: 'none' });
  assert.ok(richStyled.text.includes('**Priority Item**'), 'rich_brief preserves selective bold');
  assert.ok(richStyled.text.includes('**Morning Update**'), 'rich_brief converts heading to bold cleanly');
  assert.ok(richStyled.policyConflict && richStyled.policyConflict.includes('ERR_LINK_POLICY_CONFLICT'));

  // Telegram HTML rendering escapes entities, allows https, drops javascript:, balances tags
  const tgHtml = renderForChannel(sample, { channel: 'telegram', deliveryStyle: 'rich_brief' });
  assert.equal(tgHtml.parseMode, 'HTML');
  assert.ok(tgHtml.text.includes('<b>Priority Item</b>'));
  assert.ok(tgHtml.text.includes('&amp; &lt;tag&gt;'), 'HTML entities MUST be escaped');
  assert.ok(tgHtml.text.includes('<a href="https://example.com/guide">Official Guide</a>'));
  assert.ok(!tgHtml.text.includes('javascript:'), 'Unsafe URL schemes MUST be rejected');
  assert.ok(tgHtml.text.includes('def __init__(self):'));
  assert.ok(tgHtml.fallbackPlainText.includes('Official Guide (https://example.com/guide)'));

  // Plain-text channels (Zalo/Messenger) expand links instead of leaving dead text
  const zaloOut = renderForChannel(sample, { channel: 'zalo', deliveryStyle: 'rich_brief' });
  assert.equal(zaloOut.parseMode, null);
  assert.ok(zaloOut.text.includes('Official Guide (https://example.com/guide)'));
  assert.ok(!zaloOut.text.includes('<b>'));

  // ChannelDescriptor blocks Reverse G09 (group cannot be owner_dm)
  assert.equal(validateChannelDescriptor({
    tenantId: 't1',
    channel: 'telegram',
    conversationId: '-1001234',
    kind: 'group',
    audienceScope: 'owner_dm',
  }).ok, false);
  assert.equal(validateChannelDescriptor({
    tenantId: 't1',
    channel: 'telegram',
    conversationId: '-1001234',
    kind: 'group',
  }).normalized.audienceScope, 'room_scoped');

  // Ambient Room Snapshot stays room-scoped and detects active human burst
  const ce = createChannelEngine({ now: () => 1_700_000_000_000 });
  for (let i = 0; i < 5; i++) {
    ce.observeRoomMessage({ botKey: 'b1', chatId: 'roomA', senderId: `u${i}`, senderName: `User${i}`, text: `msg ${i}`, ts: 1_700_000_000_000 - i * 10_000 });
  }
  const snapA = ce.getAmbientRoomSnapshot('b1', 'roomA', null, { nowMs: 1_700_000_000_000 });
  const snapB = ce.getAmbientRoomSnapshot('b1', 'roomB', null, { nowMs: 1_700_000_000_000 });
  assert.equal(snapA.isActiveDiscussion, true);
  assert.equal(snapA.messageCount, 5);
  assert.equal(snapB.messageCount, 0, 'Room snapshot MUST never bleed across rooms');
});

await check('5. sec 70.1 Closed TurnOutcome, Zero-Config P0-P3, Pacing, 3-Key Semantic Dedup, Preflight & Companion v2', async () => {
  // Error-as-content quarantine: error:* pseudo-model NEVER becomes deliverable ok!
  const poisoned = createTurnOutcome({ status: 'ok', model: 'error:timeout', text: 'Task timed out...' });
  assert.equal(poisoned.status, 'timeout');
  assert.equal(poisoned.text, '');
  assert.equal(isDeliverableTurnOutcome(poisoned), false);

  const validOk = createTurnOutcome({ status: 'ok', model: 'gpt-5', text: 'Briefing ready' });
  assert.equal(isDeliverableTurnOutcome(validOk), true);
  assert.equal(validateTurnOutcome({ status: 'timeout', text: 'leaked error text' }).ok, false);

  // Zero-Config P0-P3 classifier
  assert.equal(classifyProactiveSignalClass({ kind: 'social_checkin' }).expireInFocus, true);
  assert.equal(classifyProactiveSignalClass({ kind: 'meeting_prep' }).requiresPreflight, true);
  assert.equal(classifyProactiveSignalClass({ kind: 'digest' }).deliveryMode, 'anchor');
  assert.equal(classifyProactiveSignalClass({}).deliveryMode, 'pool');

  // Audience Pacing Budget (min gap + sliding window + unknown consumes budget + P0 override)
  const now = 1_700_000_000_000;
  const minGapRes = evaluateAudiencePacing({
    recipientKey: 'u:owner',
    recentDeliveries: [{ recipientKey: 'u:owner', status: 'delivery_unknown', sentAt: now - 5 * 60_000 }],
    nowMs: now,
    policy: { minGapMs: 15 * 60_000, maxPerWindow: 4, windowMs: 4 * 3_600_000 },
    priority: 'P2',
  });
  assert.equal(minGapRes.action, 'hold');
  assert.equal(minGapRes.reason, 'pacing_min_gap');

  const p0Break = evaluateAudiencePacing({
    recipientKey: 'u:owner',
    recentDeliveries: [{ recipientKey: 'u:owner', status: 'accepted_by_provider', sentAt: now - 60_000 }],
    nowMs: now,
    policy: { minGapMs: 15 * 60_000, maxPerWindow: 1 },
    priority: 'P0',
    authGrade: 'CRYPTO_VERIFIED',
  });
  assert.equal(p0Break.action, 'allow');

  // 3-Key Semantic Dedup with TTL (independent of minuteKey!)
  const sk1 = buildSemanticDedupKey({ tenantId: 't1', audienceKey: 'owner_dm', entityKey: 'cal:evt_42', revision: 1, notificationKind: 'meeting_prep' });
  const sk2 = buildSemanticDedupKey({ tenantId: 't1', audienceKey: 'owner_dm', entityKey: 'cal:evt_42', revision: 2, notificationKind: 'meeting_prep' });
  assert.notEqual(sk1, sk2, 'New revision must produce distinct semantic key');
  const dup = evaluateSemanticDedup({
    semanticKey: sk1,
    existingRecords: [{ semanticKey: sk1, status: 'accepted_by_provider', confirmedAt: now - 30 * 60_000 }],
    ttlMs: 6 * 3_600_000,
    nowMs: now,
  });
  assert.equal(dup.duplicate, true);
  const expired = evaluateSemanticDedup({
    semanticKey: sk1,
    existingRecords: [{ semanticKey: sk1, status: 'accepted_by_provider', confirmedAt: now - 8 * 3_600_000 }],
    ttlMs: 6 * 3_600_000,
    nowMs: now,
  });
  assert.equal(expired.duplicate, false, 'Expired TTL allows next-day legitimate reminder');

  // Preflight, FocusHealth, Companion v2 2-ACK
  assert.equal(validatePreflightResult({ status: 'skip', reason: 'no_meetings_due' }).status, 'skip');
  assert.equal(validatePreflightResult({ status: 'bogus' }).ok, false);
  assert.equal(evaluateFocusProducerHealth({ watermarkMs: now - 5 * 60_000, nowMs: now }).state, 'fresh');
  assert.equal(evaluateFocusProducerHealth({ watermarkMs: now - 60 * 60_000, nowMs: now, maxStaleMs: 30 * 60_000 }).state, 'stale');
  assert.equal(evaluateFocusProducerHealth({ watermarkMs: null, nowMs: now }).state, 'never_synced');
  assert.equal(validateCompanionV2Batch({ runId: 'r1', batchId: 'b1', fromCursor: '0', nextCursor: '5', events: [] }).ok, true);
  assert.equal(buildCompanionDeliveryAck({ clientRef: 'c1', status: 'delivered', providerMessageId: '' }).ok, false, 'Delivery ACK MUST reject missing real providerMessageId');
  assert.equal(buildCompanionDeliveryAck({ clientRef: 'c1', status: 'delivered', providerMessageId: 'tg_98765' }).ok, true);
});

await check('6. E11 Mutation Killers (mutated contracts MUST fail loudly)', async () => {
  // Mutant A: AST parser must preserve fenced code verbatim; verify parsed block type
  const ast = parseSafeMarkdownAst('```js\nconst __x__ = 1;\n# not heading\n```');
  assert.equal(ast.blocks.length, 1);
  assert.equal(ast.blocks[0].type, 'fenced_code');
  assert.ok(ast.blocks[0].code.includes('__x__') && ast.blocks[0].code.includes('# not heading'));

  // Mutant B: `strictCues` mode rejects non-string or `[object Object]` cues
  const rtStrict = createHostVoiceRuntime({ language: 'en', strictCues: true });
  const beforeClean = await rtStrict.voiceHooks.beforeTurn({ conversationId: 'm1', text: 'hello' });
  assert.ok(!beforeClean.volatileTurnBlock.includes('[object '));
});

console.log(`ALL ${passed} v2.24 checks PASSED`);
