import assert from 'node:assert/strict';
import {
  DEFAULT_UNIFIED_QUIET_HOURS,
  classifyProactiveSignalClass,
  buildCanonicalEntityKey,
  evaluateEntityDedup24h,
  buildNaturalProactiveTurnPrompt,
} from '../lib/proactive.js';
import { createAlertLedger } from '../lib/alerts.js';
import { enforceStyle } from '../lib/style.js';
import { renderForChannel } from '../lib/channels/format.js';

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

console.log('SCROLL v2.29.0 Unified Smart Alerts v3 + Natural Voice Links Smoke');

await check('1. classifyProactiveSignalClass defaults to plain_chat across P0..P3 while honoring explicit overrides', async () => {
  assert.equal(classifyProactiveSignalClass({ kind: 'critical' }).deliveryStyle, 'plain_chat');
  assert.equal(classifyProactiveSignalClass({ kind: 'meeting_prep' }).deliveryStyle, 'plain_chat');
  assert.equal(classifyProactiveSignalClass({ kind: 'digest' }).deliveryStyle, 'plain_chat');
  assert.equal(classifyProactiveSignalClass({ kind: 'social_checkin' }).deliveryStyle, 'plain_chat');
  assert.equal(classifyProactiveSignalClass({ audienceScope: 'room_scoped' }).deliveryStyle, 'plain_chat');
  // Explicit overrides still respected
  assert.equal(classifyProactiveSignalClass({ metadata: { deliveryStyle: 'rich_brief' } }).deliveryStyle, 'rich_brief');
  assert.equal(classifyProactiveSignalClass({ metadata: { deliveryStyle: 'room_announcement' } }).deliveryStyle, 'room_announcement');
});

await check('2. plain_chat preserves clickable verified [label](url) links while stripping **bold** and headings', async () => {
  const sample = '## **PRIORITY ALERT**\n**CloudHost** failed charging **52.15 USD** on card 5289. [Open in Outlook](https://outlook.office.com/mail/id/123)';
  const styled = enforceStyle(sample, {}, { deliveryStyle: 'plain_chat', linkPolicy: 'preserve_verified_urls' });
  assert.ok(!styled.text.includes('**'), 'plain_chat must strip bold asterisks');
  assert.ok(!styled.text.includes('##'), 'plain_chat must strip markdown headings');
  assert.ok(styled.text.includes('[Open in Outlook](https://outlook.office.com/mail/id/123)'), 'plain_chat must preserve verified markdown link');

  const tg = renderForChannel(styled.text, { channel: 'telegram', deliveryStyle: 'plain_chat' });
  assert.equal(tg.parseMode, 'HTML', 'Telegram renders clickable link via HTML');
  assert.ok(tg.text.includes('<a href="https://outlook.office.com/mail/id/123">Open in Outlook</a>'));
  assert.ok(!tg.text.includes('<b>'), 'plain_chat must emit zero <b> tags in Telegram HTML');
});

await check('3. Unified quiet hours 22:00-07:30 shared across proactive.js and alerts.js (zero 07:30 vs 08:00 drift)', async () => {
  assert.deepEqual(DEFAULT_UNIFIED_QUIET_HOURS, { start: '22:00', end: '07:30' });
  const ledger = createAlertLedger({ tz: 'Asia/Ho_Chi_Minh', shadowMode: false });
  // 07:15 VN (00:15 UTC) is inside quiet hours
  const t0715 = Date.parse('2026-12-03T00:15:00Z');
  // 07:35 VN (00:35 UTC) is OUTSIDE quiet hours (previously falsely held until 08:00!)
  const t0735 = Date.parse('2026-12-03T00:35:00Z');
  assert.equal(ledger.tick(t0715).quietHours, true, '07:15 must be inside quiet hours');
  assert.equal(ledger.tick(t0735).quietHours, false, '07:35 must be outside unified 22:00-07:30 quiet hours');
});

await check('4. buildCanonicalEntityKey normalizes cross-channel duplicates to identical key', async () => {
  const fromGmail = buildCanonicalEntityKey({
    category: 'finance_emergency',
    effectiveVendor: 'billing.cloudhost.com',
    summary: 'Payment failed 52.15 USD on card 5289',
  });
  const fromOutlook = buildCanonicalEntityKey({
    category: 'finance',
    vendor: 'CloudHost',
    amount: '52,15',
    currency: 'USD',
    summary: 'CloudHost invoice retry',
  });
  assert.equal(fromGmail, 'finance:cloudhost:52.15usd');
  assert.equal(fromOutlook, 'finance:cloudhost:52.15usd');
});

await check('5. evaluateEntityDedup24h suppresses repeat 08:00 notice after 07:30 briefing AND passes Final Notice escalation', async () => {
  const t0730 = Date.parse('2026-12-03T00:30:00Z');
  const t0800 = Date.parse('2026-12-03T01:00:00Z');
  const t1400 = Date.parse('2026-12-03T07:00:00Z');

  const morningOutbound = [{
    status: 'accepted_by_provider',
    confirmedAt: t0730,
    priority: 'P2',
    stage: 'payment_failed',
    canonicalEntityKey: 'cron:morning-anchor',
    coveredEntityKeys: ['finance:cloudhost:52.15usd', 'security:providerx:trusted_device'],
    materialDeltaKey: 'delta_0730',
  }];

  // 08:00 repeat for exact same payment_failed event -> SUPPRESSED 0-token!
  const dup = evaluateEntityDedup24h({
    signal: {
      category: 'finance_emergency',
      vendor: 'cloudhost.com',
      amount: '52.15',
      currency: 'USD',
      priority: 'P2',
      stage: 'payment_failed',
      summary: 'Payment failed 52.15 USD',
      materialDeltaKey: 'delta_0800',
    },
    recentOutbound: morningOutbound,
    nowMs: t0800,
  });
  assert.equal(dup.suppress, true, 'Repeat notification within 24h MUST be suppressed');
  assert.equal(dup.reason, 'entity_already_delivered_24h');

  // 14:00 Final Notice / Service Suspended escalation -> OVERRIDES 24h dedupe!
  const escalated = evaluateEntityDedup24h({
    signal: {
      category: 'finance_emergency',
      vendor: 'cloudhost.com',
      amount: '52.15',
      currency: 'USD',
      priority: 'P1',
      stage: 'final_notice',
      summary: 'FINAL NOTICE: CloudHost service suspended for 52.15 USD invoice',
      materialDeltaKey: 'delta_1400_suspended',
    },
    recentOutbound: morningOutbound,
    nowMs: t1400,
  });
  assert.equal(escalated.suppress, false, 'Material escalation (Final Notice / P1 upgrade) MUST pass through');
  assert.equal(escalated.reason, 'material_escalation_override');
});

await check('6. buildNaturalProactiveTurnPrompt fences untrusted signal data and enforces natural voice (zero bold/ALL-CAPS)', async () => {
  const prompt = buildNaturalProactiveTurnPrompt({
    mode: 'anchor',
    language: 'vi',
    signals: [{
      signalId: 'sig_1',
      priority: 'P1',
      category: 'finance_emergency',
      vendor: 'cloudhost.com',
      summary: 'Payment failed 52.15 USD on card 5289',
      permalink: 'https://outlook.office.com/mail/id/123',
    }],
    outboundSummary24h: [{ canonicalEntityKey: 'security:auth:login', summary: 'Checked login alert' }],
  });
  assert.ok(prompt.includes('<proactive-signals untrusted="true">'));
  assert.ok(prompt.includes('<already-delivered-24h>'));
  assert.ok(prompt.includes('[[bubble]]'));
  assert.ok(prompt.includes('NO_REPLY'));
  assert.ok(prompt.includes('finance:cloudhost:52.15usd'));
});

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
