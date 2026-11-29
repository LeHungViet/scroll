// SCROLL 2.21 -- sec 70 Global Proactive Attention Engine Smoke Suite (P01 - P16).
// 100% clock-injected, zero-dependency, pure ASCII verification of all RFC invariants.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  PROACTIVE_SIGNAL_SCHEMA,
  PROACTIVE_OUTBOX_SCHEMA,
  PROACTIVE_STORE_METHODS,
  canonicalizeEntityRef,
  computeMaterialDeltaKey,
  buildOutboundDedupeKey,
  redactSensitivePayload,
  extractStructuredFactKeys,
  numericSeparatedBigramSimhash,
  hammingDistance64,
  makeAudienceKey,
  parseAudienceKey,
  validateSignalEnvelope,
  normalizeSignalEnvelope,
  canAudienceReadSignal,
  filterSignalsByAudience,
  correlateSignalsForDelivery,
  evaluateFocusGuard,
  evaluateAttentionPolicy,
  buildAnchorDeltaBundle,
  computeCalendarJitTriggers,
  evaluateCronDoubleSend,
  getCronToolSideEffectPolicy,
  isToolAllowedForDeliveryMode,
  isValidProviderMessageId,
  validateProactiveStore,
  createProactiveStore,
  createAlertLedger,
  extractEffectiveVendor,
  computeUrgencyAndSeverity,
  importLegacyAlertCasesV1,
  createScheduler,
  parseAlertCallbackData,
  isAlertCallbackData,
  makeAlertCallbackData,
} from '../index.js';

import {
  createAlertsController,
  createProactiveStore as chatCreateProactiveStore,
  isAlertCallbackData as chatIsAlertCallbackData,
  parseAlertCallbackData as chatParseAlertCallbackData,
} from '../lib/chat-sdk/index.js';

import * as proactiveSubpath from '../lib/proactive-index.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v221-proactive-'));
}

// Fixed UTC anchor: 2026-11-30T10:00:00.000Z (Monday 10:00 UTC)
const T0 = Date.parse('2026-11-30T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function baseSignal(overrides = {}) {
  return {
    producerId: 'prod_test',
    sourceEventId: 'evt_1',
    tenantId: 't_acme',
    agentId: 'agent_alpha',
    audienceScope: 'owner_dm',
    subjectKey: 'subj:alpha',
    occurrenceKey: '2026-11-30',
    priority: 'P2',
    observedAt: T0,
    expiresAt: T0 + 24 * HOUR,
    summary: 'Acme contract review meeting scheduled',
    ...overrides,
  };
}

async function run() {
  console.log('SCROLL 2.21 -- sec 70 Global Proactive Attention Engine (P01 - P16)');

  // ── P01: Validation (expiresAt required) & Sensitive Payload Redaction ─────
  await test('P01: requires finite expiresAt > observedAt, forbids raw bodies, redacts OTP/card/Bearer <= 240 chars', async () => {
    const missingTtl = validateSignalEnvelope({
      producerId: 'mail',
      sourceEventId: 'm1',
      subjectKey: 'mail:1',
      observedAt: T0,
      summary: 'Hello world',
    }, { nowMs: T0 });
    assert.equal(missingTtl.ok, false);
    assert.ok(missingTtl.errors.some((e) => e.includes('expiresAt')));

    const pastTtl = validateSignalEnvelope(baseSignal({ expiresAt: T0 - 1000 }), { nowMs: T0 });
    assert.equal(pastTtl.ok, false);

    assert.throws(
      () => normalizeSignalEnvelope(baseSignal({ expiresAt: undefined }), { nowMs: T0 }),
      (err) => err?.code === 'ERR_INVALID_SIGNAL_ENVELOPE'
    );

    const rawBodyCheck = validateSignalEnvelope(baseSignal({ rawBody: 'full html email' }), { nowMs: T0 });
    assert.equal(rawBodyCheck.ok, false);

    const dirty = 'Auth Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig98765 card 4111-2222-3333-4444 OTP 482913 token=sk_live_abcdefgh123456 ' + 'x'.repeat(300);
    const clean = redactSensitivePayload(dirty, { maxChars: 240 });
    assert.ok(clean.length <= 240, `expected <= 240 chars, got ${clean.length}`);
    assert.ok(!clean.includes('482913'), '6-digit OTP must be redacted');
    assert.ok(!clean.includes('4111-2222-3333-4444'), '16-digit card must be redacted');
    assert.ok(!clean.includes('eyJhbGciOiJIUzI1NiJ9'), 'Bearer JWT must be redacted');
    assert.ok(!clean.includes('sk_live_abcdefgh123456'), 'API key must be redacted');

    const env = normalizeSignalEnvelope(baseSignal({ summary: dirty }), { nowMs: T0 });
    assert.equal(env.schema, PROACTIVE_SIGNAL_SCHEMA);
    assert.ok(env.summary.length <= 240);
    assert.ok(!env.summary.includes('482913'));
    assert.ok(!env.summary.includes('4111-2222-3333-4444'));
  });

  // ── P02: Typed Entity Canonicalization + Alias Map + Short Token Rejection ─
  await test('P02: typed entity canonicalization folds diacritics, applies aliasMap, and rejects <3-char bare tokens', async () => {
    const aliasMap = {
      'org:cong ty tnhh alpha': 'org:alpha_corp',
      'org:alpha': 'org:alpha_corp',
    };
    const e1 = canonicalizeEntityRef({ kind: 'org', id: 'C\u00f4ng ty TNHH Alpha' }, { aliasMap });
    const e2 = canonicalizeEntityRef('org:Alpha', { aliasMap });
    assert.ok(e1 && e2);
    assert.equal(e1.key, 'org:alpha_corp');
    assert.equal(e2.key, 'org:alpha_corp');

    // Reject bare < 3-char tokens and untyped strings
    assert.equal(canonicalizeEntityRef('person:An'), null);
    assert.equal(canonicalizeEntityRef('project:Q1'), null);
    assert.equal(canonicalizeEntityRef({ kind: 'org', id: 'ab' }), null);
    assert.equal(canonicalizeEntityRef('untyped_alpha'), null);
    assert.equal(canonicalizeEntityRef('invalidkind:alpha_corp'), null);

    // Non-alias diacritic folding works deterministically
    const e3 = canonicalizeEntityRef('loc:H\u00e0 N\u1ed9i');
    assert.equal(e3?.key, 'loc:ha_noi');
  });

  // ── P03: AudienceLattice One-Way ACL & Host Stamp Override ─────────────────
  await test('P03: AudienceLattice enforces strict one-way room -> owner_dm and hostStamp overrides producer spoofing', async () => {
    const store = createProactiveStore({ clock: () => T0 });
    // Producer tries to spoof owner_dm -> hostStamp forces room_scoped(room_a)
    const upRoomA = store.upsertSignal(
      baseSignal({
        sourceEventId: 'spoof_1',
        tenantId: 'spoof_tenant',
        agentId: 'spoof_agent',
        audienceScope: 'owner_dm',
        subjectKey: 'grp:room_a:1',
        summary: 'Room A status update',
      }),
      {
        nowMs: T0,
        hostStamp: { tenantId: 't1', agentId: 'a1', audienceScope: 'room_scoped', roomId: 'chat_A' },
      }
    );
    assert.equal(upRoomA.signal.tenantId, 't1');
    assert.equal(upRoomA.signal.agentId, 'a1');
    assert.equal(upRoomA.signal.audienceScope, 'room_scoped');
    assert.equal(upRoomA.signal.roomId, 'chat_A');
    assert.equal(upRoomA.signal.audienceKey, 'room:chat_A');

    const upRoomB = store.upsertSignal(
      baseSignal({
        sourceEventId: 'room_b_1',
        subjectKey: 'grp:room_b:1',
        summary: 'Room B private topic',
      }),
      {
        nowMs: T0,
        hostStamp: { tenantId: 't1', agentId: 'a1', audienceScope: 'room_scoped', roomId: 'chat_B' },
      }
    );

    const upOwner = store.upsertSignal(
      baseSignal({
        sourceEventId: 'owner_1',
        subjectKey: 'mail:payroll',
        summary: 'Owner private payroll alert',
      }),
      {
        nowMs: T0,
        hostStamp: { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' },
      }
    );

    const scopeOwner = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };
    const scopeRoomA = { tenantId: 't1', agentId: 'a1', audienceScope: 'room_scoped', roomId: 'chat_A' };
    const scopeRoomB = { tenantId: 't1', agentId: 'a1', audienceScope: 'room_scoped', roomId: 'chat_B' };

    // owner_dm NEVER leaks to room_scoped(chat_A)
    assert.equal(canAudienceReadSignal(scopeRoomA, upOwner.signal), false);
    // room_scoped(chat_A) NEVER leaks to room_scoped(chat_B)
    assert.equal(canAudienceReadSignal(scopeRoomB, upRoomA.signal), false);
    assert.equal(canAudienceReadSignal(scopeRoomA, upRoomB.signal), false);
    // room_scoped(chat_A) reads its own room
    assert.equal(canAudienceReadSignal(scopeRoomA, upRoomA.signal), true);
    // owner_dm reads owner_dm + all room_scoped(*)
    assert.equal(canAudienceReadSignal(scopeOwner, upOwner.signal), true);
    assert.equal(canAudienceReadSignal(scopeOwner, upRoomA.signal), true);
    assert.equal(canAudienceReadSignal(scopeOwner, upRoomB.signal), true);

    const listA = store.listActiveSignals(scopeRoomA, { nowMs: T0 });
    assert.deepEqual(listA.map((s) => s.signalId), [upRoomA.signal.signalId]);

    const listOwner = store.listActiveSignals(scopeOwner, { nowMs: T0 });
    assert.equal(listOwner.length, 3);
  });

  // ── P04: Cross-Agent Isolation & Scoped Grants ─────────────────────────────
  await test('P04: cross-agent access defaults to DENY and honors only valid unexpired crossAgentGrants', async () => {
    const sigA = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'agent_a',
      audienceScope: 'owner_dm',
      sourceEventId: 'ca_1',
    }), { nowMs: T0 });

    const scopeBNoGrant = { tenantId: 't1', agentId: 'agent_b', audienceScope: 'owner_dm', nowMs: T0 };
    assert.equal(canAudienceReadSignal(scopeBNoGrant, sigA), false);

    // Expired grant -> still DENY
    const scopeBExpired = {
      tenantId: 't1',
      agentId: 'agent_b',
      audienceScope: 'owner_dm',
      nowMs: T0,
      crossAgentGrants: [
        { fromAgentId: 'agent_a', toAgentId: 'agent_b', audienceScope: 'owner_dm', expiresAt: T0 - 1000 },
      ],
    };
    assert.equal(canAudienceReadSignal(scopeBExpired, sigA), false);

    // Valid grant -> ALLOW
    const scopeBValid = {
      tenantId: 't1',
      agentId: 'agent_b',
      audienceScope: 'owner_dm',
      nowMs: T0,
      crossAgentGrants: [
        { fromAgentId: 'agent_a', toAgentId: 'agent_b', audienceScope: 'owner_dm', expiresAt: T0 + HOUR },
      ],
    };
    assert.equal(canAudienceReadSignal(scopeBValid, sigA), true);

    // Different tenant with matching agent grant -> DENY
    const scopeWrongTenant = { ...scopeBValid, tenantId: 't2' };
    assert.equal(canAudienceReadSignal(scopeWrongTenant, sigA), false);
  });

  // ── P05: Structured Dedup vs Reschedule (11:15-13:15 -> 11:45-13:45) ───────
  await test('P05: identical slot blocked after accepted_by_provider; reschedule changes materialDeltaKey and delivers', async () => {
    const store = createProactiveStore({ clock: () => T0 });
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };

    const sig1 = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'cal_rev1',
      subjectKey: 'cal:ev_sync',
      occurrenceKey: '2026-11-30',
      timeSpan: { startAt: '2026-11-30T11:15:00Z', endAt: '2026-11-30T13:15:00Z' },
      summary: 'Weekly sync 11:15-13:15',
    }), { nowMs: T0 });

    const claim1 = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: sig1.dedupeKey,
      subjectKey: sig1.subjectKey,
      occurrenceKey: sig1.occurrenceKey,
      materialDeltaKey: sig1.materialDeltaKey,
      summary: sig1.summary,
      nowMs: T0,
    });
    assert.equal(claim1.claimed, true);
    const conf1 = store.confirmOutboxDelivery(claim1.outboxId, { providerMessageId: 'tg_msg_1001', nowMs: T0 + 1000 });
    assert.equal(conf1.ok, true);

    // Exact same schedule -> suppressed by policy and blocked by claimOutboxSlot
    const recent = store.listRecentOutbound(audience, { nowMs: T0 + 2000 });
    const polSame = evaluateAttentionPolicy({ signal: sig1, audience, recentOutbound: recent, nowMs: T0 + 2000 });
    assert.equal(polSame.action, 'suppress');
    const claimDup = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: sig1.dedupeKey,
      nowMs: T0 + 2000,
    });
    assert.equal(claimDup.claimed, false);
    assert.equal(claimDup.existingStatus, 'accepted_by_provider');

    // Rescheduled 11:45-13:45 -> materialDeltaKey changes -> allowed!
    const sig2 = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'cal_rev2',
      revision: 2,
      subjectKey: 'cal:ev_sync',
      occurrenceKey: '2026-11-30',
      timeSpan: { startAt: '2026-11-30T11:45:00Z', endAt: '2026-11-30T13:45:00Z' },
      summary: 'Weekly sync 11:45-13:45',
    }), { nowMs: T0 + 5000 });

    assert.notEqual(sig2.materialDeltaKey, sig1.materialDeltaKey);
    assert.notEqual(sig2.dedupeKey, sig1.dedupeKey);
    const polResched = evaluateAttentionPolicy({ signal: sig2, audience, recentOutbound: recent, nowMs: T0 + 5000 });
    assert.equal(polResched.action, 'deliver');
    const claim2 = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: sig2.dedupeKey,
      nowMs: T0 + 5000,
    });
    assert.equal(claim2.claimed, true);
  });

  // ── P06: Recurring Next-Week Event (Different occurrenceKey, Identical Prose) ─
  await test('P06: recurring next-week event with identical prose and SimHash is never blocked by prior week', async () => {
    const store = createProactiveStore({ clock: () => T0 });
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };

    const week1 = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'rec_w1',
      subjectKey: 'cal:standup',
      occurrenceKey: '2026-11-30T09:00:00Z',
      summary: 'Weekly engineering standup in room beta',
      observedAt: T0,
      expiresAt: T0 + 14 * DAY,
    }), { nowMs: T0 });

    const week2 = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'rec_w2',
      subjectKey: 'cal:standup',
      occurrenceKey: '2026-12-07T09:00:00Z',
      summary: 'Weekly engineering standup in room beta',
      observedAt: T0 + 7 * DAY,
      expiresAt: T0 + 14 * DAY,
    }), { nowMs: T0 + 7 * DAY });

    // Confirm identical SimHash (distance 0) yet distinct dedupeKey via occurrenceKey!
    assert.equal(hammingDistance64(week1.semantics.textSimhash64, week2.semantics.textSimhash64), 0);
    assert.notEqual(week1.dedupeKey, week2.dedupeKey);

    const c1 = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: week1.dedupeKey,
      nowMs: T0,
    });
    store.confirmOutboxDelivery(c1.outboxId, { providerMessageId: 'tg_w1_501', nowMs: T0 + 100 });

    const recent = store.listRecentOutbound(audience, { windowMs: 14 * DAY, nowMs: T0 + 7 * DAY });
    const polW2 = evaluateAttentionPolicy({
      signal: week2,
      audience,
      recentOutbound: recent,
      nowMs: T0 + 7 * DAY,
    });
    assert.equal(polW2.action, 'deliver');
    const c2 = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: week2.dedupeKey,
      nowMs: T0 + 7 * DAY,
    });
    assert.equal(c2.claimed, true);
  });

  // ── P07: Atomic Race Claim (2 Workers -> Strictly 1 Winner) ────────────────
  await test('P07: concurrent claimOutboxSlot race yields strictly 1 winner; failed pre-send slot is reclaimable', async () => {
    const store = createProactiveStore({ clock: () => T0 });
    const dk = buildOutboundDedupeKey({ subjectKey: 'race:1', occurrenceKey: '2026-11-30', materialDeltaKey: 'mdk_1' });

    const [w1, w2] = await Promise.all([
      Promise.resolve().then(() => store.claimOutboxSlot({ tenantId: 't1', agentId: 'a1', audienceKey: 'owner_dm', dedupeKey: dk, nowMs: T0 })),
      Promise.resolve().then(() => store.claimOutboxSlot({ tenantId: 't1', agentId: 'a1', audienceKey: 'owner_dm', dedupeKey: dk, nowMs: T0 })),
    ]);

    const winners = [w1, w2].filter((r) => r.claimed);
    const losers = [w1, w2].filter((r) => !r.claimed);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].existingStatus, 'claimed');

    // Marking provably pre-send `failed` allows clean reclaim
    const failedRes = store.markOutboxResult(winners[0].outboxId, { status: 'failed', error: 'validation_error_before_http', nowMs: T0 + 50 });
    assert.equal(failedRes.ok, true);
    const reclaim = store.claimOutboxSlot({ tenantId: 't1', agentId: 'a1', audienceKey: 'owner_dm', dedupeKey: dk, nowMs: T0 + 100 });
    assert.equal(reclaim.claimed, true);
  });

  // ── P08: 2-Phase Receipt, Placeholder Rejection, `unknown` Anti-Retry & Escalation ─
  await test('P08: rejects placeholder providerMessageId, blocks retry on unknown, allows escalation P2 -> P0', async () => {
    const store = createProactiveStore({ clock: () => T0 });

    const mdkP2 = computeMaterialDeltaKey({ severity: 'P2', stage: 'reminder' });
    const dkP2 = buildOutboundDedupeKey({ subjectKey: 'inv:9001', occurrenceKey: '2026-11', materialDeltaKey: mdkP2 });

    const claim = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: dkP2,
      materialDeltaKey: mdkP2,
      severity: 'P2',
      nowMs: T0,
    });
    assert.equal(claim.claimed, true);
    assert.equal(claim.record.schema, PROACTIVE_OUTBOX_SCHEMA);
    assert.equal(claim.record.status, 'claimed');
    assert.equal(claim.record.providerMessageId, null);

    // Reject all placeholder message IDs
    for (const badId of ['', null, undefined, 'sent', 'digest', 'rollup', 'ok', 'pending', 'stub', 'placeholder']) {
      assert.equal(isValidProviderMessageId(badId), false);
      const badConf = store.confirmOutboxDelivery(claim.outboxId, { providerMessageId: badId, nowMs: T0 + 10 });
      assert.equal(badConf.ok, false);
      assert.equal(badConf.code, 'ERR_INVALID_PROVIDER_MESSAGE_ID');
    }

    // Mark uncertain network timeout as `unknown` -> blocks blind retry for SAME materialDeltaKey
    const unk = store.markOutboxResult(claim.outboxId, { status: 'unknown', error: 'ETIMEDOUT', nowMs: T0 + 20 });
    assert.equal(unk.ok, true);
    assert.equal(unk.record.status, 'unknown');

    const retrySame = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: dkP2,
      nowMs: T0 + 30,
    });
    assert.equal(retrySame.claimed, false);
    assert.equal(retrySame.existingStatus, 'unknown');

    // Escalation P2 -> P0 changes materialDeltaKey -> ALLOWED!
    const mdkP0 = computeMaterialDeltaKey({ severity: 'P0', stage: 'suspension_notice' });
    assert.notEqual(mdkP0, mdkP2);
    const dkP0 = buildOutboundDedupeKey({ subjectKey: 'inv:9001', occurrenceKey: '2026-11', materialDeltaKey: mdkP0 });
    const claimEsc = store.claimOutboxSlot({
      tenantId: 't1',
      agentId: 'a1',
      audienceKey: 'owner_dm',
      dedupeKey: dkP0,
      materialDeltaKey: mdkP0,
      severity: 'P0',
      nowMs: T0 + 40,
    });
    assert.equal(claimEsc.claimed, true);

    // Confirm with real providerMessageId -> monotonic guard prevents downgrade
    const conf = store.confirmOutboxDelivery(claimEsc.outboxId, { providerMessageId: 'tg_99812', chatId: '10001', nowMs: T0 + 50 });
    assert.equal(conf.ok, true);
    assert.equal(conf.record.status, 'accepted_by_provider');
    const downgrade = store.markOutboxResult(claimEsc.outboxId, { status: 'failed', error: 'late_err', nowMs: T0 + 60 });
    assert.equal(downgrade.ignoredAlreadyConfirmed, true);
    assert.equal(store.getOutboxEntry(claimEsc.outboxId).status, 'accepted_by_provider');
  });

  // ── P09: Read-Time Correlation Without Lifecycle Merge ─────────────────────
  await test('P09: read-time 4-axis correlation groups related signals while preserving independent caseKey and frozenAction', async () => {
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };
    const sigAlert = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'al_1',
      subjectKey: 'inv:acme-101',
      caseKey: 'case_billing_acme_101',
      entities: ['org:acme_corp', 'inv:101'],
      timeSpan: { startAt: T0 + HOUR, endAt: T0 + 2 * HOUR },
      frozenAction: { tool: 'pay_invoice', args: { invoiceId: 'INV-101' } },
      summary: 'Acme invoice INV-101 past due reminder',
    }), { nowMs: T0 });

    const sigCal = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'cal_1',
      subjectKey: 'cal:acme-review',
      caseKey: 'case_meeting_acme_202',
      entities: ['org:acme_corp'],
      timeSpan: { startAt: T0 + HOUR, endAt: T0 + 2 * HOUR },
      focusContext: { blocksFocus: true },
      frozenAction: { tool: 'calendar_rsvp', args: { eventId: 'ev_202', response: 'accepted' } },
      summary: 'Acme partner Q4 review call',
    }), { nowMs: T0 });

    const sigWeather = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'wx_1',
      subjectKey: 'wx:rain',
      semantics: { kind: 'state' },
      timeSpan: { startAt: T0 + 90 * MIN, endAt: T0 + 3 * HOUR },
      summary: 'Heavy rain expected downtown',
    }), { nowMs: T0 });

    const res = correlateSignalsForDelivery({
      anchorSignal: sigAlert,
      poolSignals: [sigAlert, sigCal, sigWeather],
      audience,
      nowMs: T0,
    });

    assert.equal(res.primarySignals.length, 1);
    assert.equal(res.contextSignals.length, 2);
    const calJoin = res.joinReasons.find((j) => j.signalId === sigCal.signalId);
    assert.ok(calJoin.axes.includes('entity_overlap'));
    assert.ok(calJoin.axes.includes('time_overlap'));
    assert.ok(calJoin.axes.includes('focus_overlap'));
    assert.deepEqual(calJoin.matchedEntities, ['org:acme_corp']);

    // Independent caseKey & frozenAction strictly preserved without merging
    const clonedCal = res.contextSignals.find((s) => s.signalId === sigCal.signalId);
    assert.equal(res.primarySignals[0].caseKey, 'case_billing_acme_101');
    assert.equal(res.primarySignals[0].frozenAction.tool, 'pay_invoice');
    assert.equal(clonedCal.caseKey, 'case_meeting_acme_202');
    assert.equal(clonedCal.frozenAction.tool, 'calendar_rsvp');
  });

  // ── P10: Expiry & Retract Exclude Signals Everywhere ───────────────────────
  await test('P10: expired and retracted signals are excluded from active queries, correlation, and anchor bundles', async () => {
    const store = createProactiveStore({ clock: () => T0 });
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };

    const sActive = store.upsertSignal(baseSignal({
      tenantId: 't1', agentId: 'a1', sourceEventId: 'live_1', subjectKey: 's:live',
      entities: ['org:acme_corp'], expiresAt: T0 + 6 * HOUR, summary: 'Live task for Acme',
    }), { nowMs: T0 }).signal;

    const sShort = store.upsertSignal(baseSignal({
      tenantId: 't1', agentId: 'a1', sourceEventId: 'short_1', subjectKey: 's:short',
      entities: ['org:acme_corp'], expiresAt: T0 + 10 * MIN, summary: 'Short lived notice for Acme',
    }), { nowMs: T0 }).signal;

    const sRetract = store.upsertSignal(baseSignal({
      tenantId: 't1', agentId: 'a1', sourceEventId: 'ret_1', subjectKey: 's:ret',
      entities: ['org:acme_corp'], expiresAt: T0 + 6 * HOUR, summary: 'Cancelled meeting for Acme',
    }), { nowMs: T0 }).signal;

    const ret = store.retractSignal({
      tenantId: 't1', agentId: 'a1', signalId: sRetract.signalId, reason: 'cancelled', nowMs: T0 + 5 * MIN,
    });
    assert.equal(ret.ok, true);
    assert.equal(ret.retractedCount, 1);

    // Advance clock to T0 + 20m -> sShort expired, sRetract retracted, ONLY sActive remains!
    const tLater = T0 + 20 * MIN;
    const active = store.listActiveSignals(audience, { nowMs: tLater });
    assert.deepEqual(active.map((s) => s.signalId), [sActive.signalId]);

    const corr = correlateSignalsForDelivery({
      anchorSignal: sActive,
      poolSignals: [sActive, sShort, store.getSignal(sRetract.signalId)],
      audience,
      nowMs: tLater,
    });
    assert.equal(corr.contextSignals.length, 0);

    const bundle = buildAnchorDeltaBundle({
      poolSignals: [sActive, sShort, store.getSignal(sRetract.signalId)],
      recentOutbound: [],
      audience,
      nowMs: tLater,
    });
    assert.deepEqual(bundle.freshSignals.map((s) => s.signalId), [sActive.signalId]);

    const pruned = store.pruneExpired(tLater);
    assert.equal(pruned.prunedCount, 1);
    assert.equal(store.getSignal(sShort.signalId), null);
  });

  // ── P11: FocusGuard & Escalation Override ──────────────────────────────────
  await test('P11: FocusGuard holds P2 deferOnFocus to focusEnd+2m, bypasses for P0 CRYPTO_VERIFIED & imminent <30m', async () => {
    const focusStart = T0;
    const focusEnd = T0 + 60 * MIN; // 10:00 - 11:00 UTC
    const nowInFocus = T0 + 20 * MIN; // 10:20 UTC
    const activeFocusBlocks = [{ startAt: focusStart, endAt: focusEnd, blocksFocus: true, subjectKey: 'cal:deep_work' }];

    // 1. P2 deferOnFocus -> hold until focusEnd + 2m (11:02 UTC)
    const p2Sig = normalizeSignalEnvelope(baseSignal({
      priority: 'P2',
      focusContext: { deferOnFocus: true },
      expiresAt: T0 + 6 * HOUR,
      summary: 'Non-urgent newsletter digest',
    }), { nowMs: nowInFocus });
    const rP2 = evaluateFocusGuard({ nowMs: nowInFocus, activeFocusBlocks, signal: p2Sig });
    assert.equal(rP2.action, 'hold');
    assert.equal(rP2.reason, 'deferred_during_focus_block');
    assert.equal(rP2.holdUntilMs, focusEnd + 2 * MIN);

    // 2. P0 CRYPTO_VERIFIED -> deliver immediately!
    const p0Sig = normalizeSignalEnvelope(baseSignal({
      priority: 'P0',
      provenance: { authGrade: 'CRYPTO_VERIFIED', trustedSource: true },
      expiresAt: T0 + 6 * HOUR,
      summary: 'Critical verified bank card charge',
    }), { nowMs: nowInFocus });
    const rP0 = evaluateFocusGuard({ nowMs: nowInFocus, activeFocusBlocks, signal: p0Sig });
    assert.equal(rP0.action, 'deliver');
    assert.equal(rP0.reason, 'p0_crypto_verified_override');

    // 3. Imminent event starting in 15m (< 30m) -> deliver immediately!
    const immSig = normalizeSignalEnvelope(baseSignal({
      priority: 'P2',
      focusContext: { deferOnFocus: true },
      timeSpan: { startAt: nowInFocus + 15 * MIN, endAt: nowInFocus + 45 * MIN },
      expiresAt: T0 + 6 * HOUR,
      summary: 'Upcoming flight boarding in 15m',
    }), { nowMs: nowInFocus });
    const rImm = evaluateFocusGuard({ nowMs: nowInFocus, activeFocusBlocks, signal: immSig });
    assert.equal(rImm.action, 'deliver');
    assert.equal(rImm.reason, 'imminent_event_within_window');

    // 4. Signal expiring before focusEnd + 2m -> drop cleanly
    const expSig = normalizeSignalEnvelope(baseSignal({
      priority: 'P2',
      focusContext: { deferOnFocus: true },
      expiresAt: nowInFocus + 10 * MIN,
      summary: 'Flash coupon expires during meeting',
    }), { nowMs: nowInFocus });
    const rExp = evaluateFocusGuard({ nowMs: nowInFocus, activeFocusBlocks, signal: expSig });
    assert.equal(rExp.action, 'drop');
  });

  // ── P12: Cron Double-Send Guard, Tool Fence & Scheduler Hardening ──────────
  await test('P12: cron double-send guard, tool side-effect fence, and scheduler deliveryMode + probeRuns separation', async () => {
    // Double-send guard
    const ds1 = evaluateCronDoubleSend({ targetChatId: '-10055', turnDeliveredTargets: ['-10055'] });
    assert.equal(ds1.suppressReply, true);
    const ds2 = evaluateCronDoubleSend({ targetChatId: '-10055', turnDeliveredTargets: ['-10099'] });
    assert.equal(ds2.suppressReply, false);

    // Side-effect tool fence
    const polPool = getCronToolSideEffectPolicy({ deliveryMode: 'pool' });
    assert.equal(polPool.allowDirectSend, false);
    assert.ok(polPool.blockedTools.includes('send_telegram_message'));
    assert.equal(isToolAllowedForDeliveryMode('send_telegram_message', { deliveryMode: 'pool' }), false);
    assert.equal(isToolAllowedForDeliveryMode('send_telegram_message', { deliveryMode: 'anchor' }), false);
    assert.equal(isToolAllowedForDeliveryMode('send_telegram_message', { deliveryMode: 'direct' }), true);
    assert.equal(isToolAllowedForDeliveryMode('read_calendar', { deliveryMode: 'pool' }), true);

    // Scheduler deliveryMode defaults + validation + probeRuns vs maxDailyRuns
    let curMs = T0;
    const sched = createScheduler({ clock: () => curMs, defaultTz: 'UTC' });
    const defJob = sched.addJob({ id: 'j_def', everyMs: 60_000, maxDailyRuns: 1, prompt: 'check' });
    assert.equal(defJob.deliveryMode, 'direct');
    assert.equal(defJob.deferOnFocus, false);

    assert.throws(
      () => sched.addJob({ id: 'j_bad', everyMs: 60_000, deliveryMode: 'invalid_mode' }),
      /invalid_delivery_mode/
    );

    const poolJob = sched.addJob({
      id: 'j_pool',
      everyMs: 60_000,
      maxDailyRuns: 1,
      deliveryMode: 'pool',
      deferOnFocus: true,
      prompt: 'monitor',
    });
    assert.equal(poolJob.deliveryMode, 'pool');
    assert.equal(poolJob.deferOnFocus, true);

    let shouldTrigger = false;
    let handlerCtx = null;
    sched.registerPrecheck('j_pool', () => (shouldTrigger ? { run: true, data: { changed: true } } : { run: false, reason: 'no_delta' }));

    // 5 silent 0-LLM probes must NEVER burn dailyRuns / maxDailyRuns = 1!
    for (let i = 0; i < 5; i++) {
      curMs += 2 * MIN;
      const tickRes = await sched.tick({ handler: async (_job, ctx) => { handlerCtx = ctx; return 'ok'; } });
      assert.equal(tickRes.triggered.filter((t) => t.jobId === 'j_pool').length, 0);
    }
    const afterProbes = sched.getJob('j_pool');
    assert.equal(afterProbes.probeRuns, 5);
    assert.equal(afterProbes.dailyProbeRuns, 5);
    assert.equal(afterProbes.dailyRuns, 0);
    assert.equal(afterProbes.llmRuns, 0);

    // Now precheck flips to true -> job executes and receives deliveryMode/deferOnFocus
    shouldTrigger = true;
    curMs += 2 * MIN;
    const tickRun = await sched.tick({ handler: async (_job, ctx) => { handlerCtx = ctx; return 'ran'; } });
    assert.equal(tickRun.triggered.some((t) => t.jobId === 'j_pool' && t.ok), true);
    assert.equal(handlerCtx.deliveryMode, 'pool');
    assert.equal(handlerCtx.deferOnFocus, true);
    const afterRun = sched.getJob('j_pool');
    assert.equal(afterRun.dailyRuns, 1);
    assert.equal(afterRun.llmRuns, 1);
    assert.equal(afterRun.probeRuns, 5);
  });

  // ── P13: Calendar 0-LLM JIT Planner ────────────────────────────────────────
  await test('P13: computeCalendarJitTriggers emits routine_zero_llm + overlay and dossier_trigger at T-35m with 0 LLM calls', async () => {
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };

    const weatherOverlay = normalizeSignalEnvelope(baseSignal({
      tenantId: 't1',
      agentId: 'a1',
      sourceEventId: 'wx_noon',
      subjectKey: 'wx:afternoon',
      semantics: { kind: 'state' },
      timeSpan: { startAt: T0, endAt: T0 + 3 * HOUR },
      summary: 'Light rain advisory 10:00-13:00',
    }), { nowMs: T0 });

    const personalEvent = {
      eventId: 'ev_dentist',
      title: 'Dentist appointment',
      startAt: T0 + 10 * MIN, // within 15m routine lead -> due = true
      endAt: T0 + 70 * MIN,
      entities: ['loc:downtown_clinic'],
    };

    const projectEvent = {
      eventId: 'ev_acme_q4',
      title: 'Acme Q4 architecture review',
      startAt: T0 + 35 * MIN, // exactly T-35m dossier lead -> due = true
      endAt: T0 + 95 * MIN,
      entities: ['org:acme_corp', 'project:cloud_v2'],
      attendees: [{ name: 'Partner Lead', external: true }],
    };

    const plan = computeCalendarJitTriggers({
      events: [personalEvent, projectEvent],
      contextSignals: [weatherOverlay],
      audience,
      nowMs: T0,
    });

    assert.equal(plan.llmCalls, 0);
    assert.equal(plan.triggers.length, 2);
    assert.equal(plan.dueTriggers.length, 2);

    const routine = plan.triggers.find((t) => t.eventId === 'ev_dentist');
    assert.equal(routine.kind, 'routine_zero_llm');
    assert.equal(routine.zeroLlm, true);
    assert.equal(routine.due, true);
    assert.equal(routine.contextOverlays.length, 1);
    assert.equal(routine.contextOverlays[0].signalId, weatherOverlay.signalId);

    const dossier = plan.triggers.find((t) => t.eventId === 'ev_acme_q4');
    assert.equal(dossier.kind, 'dossier_trigger');
    assert.equal(dossier.zeroLlm, false);
    assert.equal(dossier.leadMin, 35);
    assert.equal(dossier.due, true);
  });

  // ── P14: LLM Cannot Suppress P0/P1 + twoPhaseReceipt + Callback Parser ─────
  await test('P14: alerts-controller blocks LLM veto on P0/P1, enforces twoPhaseReceipt, and parses sa:<caseId>:<verb>', async () => {
    // Callback parser & predicate
    const cb = makeAlertCallbackData('c_a1b2c3', 'exec');
    assert.equal(cb, 'sa:c_a1b2c3:exec');
    assert.equal(isAlertCallbackData(cb), true);
    assert.deepEqual(parseAlertCallbackData(cb), { namespace: 'sa', caseId: 'c_a1b2c3', verb: 'exec' });
    assert.equal(isAlertCallbackData('admin:123:ban'), false);
    assert.equal(isAlertCallbackData('sa::done'), false);
    assert.equal(parseAlertCallbackData('invalid'), null);

    // P0/P1 immune to LLM veto + 2-phase receipt mode
    const dir = tmpDir();
    const ledger = createAlertLedger({
      stateDir: dir,
      shadowMode: false,
      digestHours: [10],
      pinnedDomains: ['bank.example.com'],
      clock: () => T0,
    });

    const p0Res = ledger.ingestSignal({
      signalId: 'p0_sec',
      source: 'gmail',
      isEmail: true,
      fromDomain: 'bank.example.com',
      authHeaders: ['mx.google.com; dkim=pass header.d=bank.example.com; dmarc=pass header.from=bank.example.com'],
      category: 'security_critical',
      stage: 'security_alert',
      baseScore: 76,
      confidence: 0.96,
      summary: 'Unauthorized wire transfer attempt',
      occurredAt: T0,
      observedAt: T0,
    });
    assert.equal(p0Res.case.severity, 'P0');

    const p1Res = ledger.ingestSignal({
      signalId: 'p1_fin',
      source: 'gmail',
      isEmail: true,
      trustedConnectorInbox: true,
      fromDomain: 'bank.example.com',
      category: 'finance_emergency',
      stage: 'payment_failed',
      summary: 'Card charge declined on production billing',
      occurredAt: T0,
      observedAt: T0,
    });
    assert.equal(p1Res.case.severity, 'P1');

    const ctrl = createAlertsController({
      ledger,
      ownerIds: ['owner_1'],
      twoPhaseReceipt: true,
      composeNotice: async () => ({ skip: true, skipReason: 'hallucinated_veto' }),
    });

    // Phase 1: sendOwnerMessage returns placeholder 'sent' -> notice MUST stay 'pending' in preparedImmediate!
    const d1 = await ctrl.dispatchDueNotices({
      nowMs: T0,
      sendOwnerMessage: async () => ({ messageId: 'sent' }),
    });
    assert.equal(d1.blockedLlmVetoes.length, 2, 'both P0 and P1 must resist LLM skip:true');
    assert.equal(d1.sentImmediate.length, 0);
    assert.equal(d1.preparedImmediate.length, 2);

    const p0Case = ledger.getCase(p0Res.case.caseId);
    assert.equal(p0Case.state, 'open');
    assert.equal(p0Case.notices[0].status, 'pending');

    // Phase 2: reject placeholder, accept real providerMessageId
    const badConfirm = ctrl.confirmNoticeDelivery(p0Case.caseId, p0Case.notices[0].noticeId, {
      providerMessageId: 'sent',
      nowMs: T0 + 1000,
    });
    assert.equal(badConfirm.ok, false);
    assert.equal(badConfirm.reason, 'invalid_provider_message_id');

    const okConfirm = ctrl.confirmNoticeDelivery(p0Case.caseId, p0Case.notices[0].noticeId, {
      providerMessageId: 'tg_real_55501',
      chatId: 'owner_1',
      nowMs: T0 + 1000,
    });
    assert.equal(okConfirm.ok, true);
    assert.equal(ledger.getCase(p0Case.caseId).notices[0].status, 'confirmed');
    assert.equal(ledger.getCase(p0Case.caseId).notices[0].providerMessageId, 'tg_real_55501');
  });

  // ── P15: Legacy Import, Cross-Host Lock Recovery, Retention & Tier-2 Anchor ─
  await test('P15: importLegacyAlertCasesV1 preserves caseIds, stale cross-host lock recovers, retention prunes, Tier-2 requires concrete anchor', async () => {
    const dir = tmpDir();
    let curMs = T0;
    const ledger = createAlertLedger({
      stateDir: dir,
      shadowMode: false,
      clock: () => curMs,
      staleLockMs: 5000,
      retentionDays: 45,
      demotionTtlDays: 30,
      billingProxies: ['myproxy.example.net'],
      categoryMultipliers: { ops_general: 1.5 },
    });

    // Injected billingProxy unwraps merchant from replyToDomain
    const vendor = extractEffectiveVendor({
      fromDomain: 'billing.myproxy.example.net',
      replyToDomain: 'support@acmevendor.io',
      billingProxies: ['myproxy.example.net'],
    });
    assert.equal(vendor, 'acmevendor.io');

    // Injected categoryMultipliers raises ops_general score
    const scoredCustom = computeUrgencyAndSeverity(
      { category: 'ops_general', signals: [{ category: 'ops_general', stage: 'reminder', occurredAt: T0 }] },
      { nowMs: T0, categoryMultipliers: { ops_general: 1.5 } }
    );
    assert.equal(scoredCustom.urgencyScore, 57);

    // Tier-2 tightening: two cross-channel signals sharing ONLY 1 tag without vendor/acct/amount/deadline MUST NOT merge!
    const sA = ledger.ingestSignal({
      signalId: 'tag_only_1',
      source: 'gmail',
      isEmail: true,
      fromDomain: 'alpha.example.org',
      category: 'ops_general',
      stage: 'reminder',
      correlationTags: ['payments'],
      summary: 'Alpha routine report ready',
      occurredAt: curMs,
      observedAt: curMs,
    });
    const sB = ledger.ingestSignal({
      signalId: 'tag_only_2',
      source: 'telegram_group',
      isGroup: true,
      containerId: '-8801',
      category: 'ops_general',
      stage: 'reminder',
      correlationTags: ['payments'],
      summary: 'Different team question in group chat',
      occurredAt: curMs + 5 * MIN,
      observedAt: curMs + 5 * MIN,
    });
    assert.equal(sB.action, 'opened', 'tag-only cross-channel without concrete anchor must NOT false-merge');
    assert.notEqual(sB.case.caseId, sA.case.caseId);

    // Close sA and apply mute, then test legacy importer preserving exact caseIds
    ledger.applyFeedback(sA.case.caseId, 'mute_sender', { actor: 'owner_1', muteDays: 10, nowMs: curMs });
    const rawJson = fs.readFileSync(path.join(dir, 'cases.json'), 'utf8');
    const imported = importLegacyAlertCasesV1(rawJson, { tenantId: 't_prod', agentId: 'bot_1', nowMs: curMs });
    assert.equal(imported.ok, true);
    assert.equal(imported.cases.length, 2);
    assert.ok(imported.cases.some((c) => c.caseId === sA.case.caseId));
    assert.ok(imported.cases.some((c) => c.caseId === sB.case.caseId));
    assert.equal(imported.mutes.length, 1);

    // Tampered checksum rejected
    const tampered = JSON.parse(rawJson);
    tampered.checksum = '0'.repeat(64);
    assert.equal(importLegacyAlertCasesV1(tampered).ok, false);

    // Cross-host stale lock recovery: simulate dead container with different hostname & live PID
    const lockDir = path.join(dir, 'alerts.lock');
    fs.mkdirSync(lockDir, { mode: 0o700 });
    fs.writeFileSync(
      path.join(lockDir, 'owner.json'),
      JSON.stringify({ token: 'stale', pid: process.pid, host: 'old-container-ephemeral-xyz', at: Date.now() - 60_000 })
    );
    const recoveredLedger = createAlertLedger({ stateDir: dir, staleLockMs: 5000, retentionDays: 45, clock: () => curMs });
    assert.equal(recoveredLedger.getStats().totalCases, 2);

    // Advance 50 days -> closed sA (>45d) & expired mute (>10d) pruned automatically on tick!
    curMs += 50 * DAY;
    const tickRes = recoveredLedger.tick(curMs);
    assert.equal(tickRes.pruned.prunedCases, 1);
    assert.equal(tickRes.pruned.prunedMutes, 1);
    assert.equal(recoveredLedger.getCase(sA.case.caseId), null);
    assert.ok(recoveredLedger.getCase(sB.case.caseId), 'open case must NOT be pruned by closed retention');
  });

  // ── P16: Store DI Validation, Append-Only JSONL Durability & Exports Parity ─
  await test('P16: validateProactiveStore DI, JSONL crash-safe reload/compact, subpath exports, and pure ASCII self-check', async () => {
    const dir = tmpDir();
    const journalPath = path.join(dir, 'proactive.jsonl');

    // DI contract check
    const store1 = createProactiveStore({ filePath: journalPath, clock: () => T0 });
    assert.deepEqual(validateProactiveStore(store1), { ok: true, missing: [] });
    const badCheck = validateProactiveStore({ upsertSignal() {} });
    assert.equal(badCheck.ok, false);
    assert.equal(badCheck.missing.length, PROACTIVE_STORE_METHODS.length - 1);

    // Write signal + outbox claim/confirm + decision
    const up = store1.upsertSignal(baseSignal({
      tenantId: 't1', agentId: 'a1', sourceEventId: 'dur_1', subjectKey: 'dur:s1',
      summary: 'Durable signal 1',
    }), { nowMs: T0 });
    const cl = store1.claimOutboxSlot({
      tenantId: 't1', agentId: 'a1', audienceKey: 'owner_dm', dedupeKey: up.signal.dedupeKey, nowMs: T0,
    });
    store1.confirmOutboxDelivery(cl.outboxId, { providerMessageId: 'tg_dur_42', nowMs: T0 + 100 });
    store1.appendDecision({
      tenantId: 't1', agentId: 'a1', audienceKey: 'owner_dm', action: 'deliver',
      reason: 'ok', signalIds: [up.signal.signalId], outboxId: cl.outboxId,
    }, { nowMs: T0 + 100 });

    // Append corrupted truncated trailing line simulating sudden power loss
    fs.appendFileSync(journalPath, '{"op":"signal_upsert","ts":123,"data":{"truncated');

    // Reload from disk -> recovers cleanly ignoring truncated tail
    const store2 = createProactiveStore({ filePath: journalPath, clock: () => T0 + 200 });
    const audience = { tenantId: 't1', agentId: 'a1', audienceScope: 'owner_dm' };
    assert.equal(store2.listActiveSignals(audience, { nowMs: T0 + 200 }).length, 1);
    const out2 = store2.listRecentOutbound(audience, { nowMs: T0 + 200 });
    assert.equal(out2.length, 1);
    assert.equal(out2[0].providerMessageId, 'tg_dur_42');
    assert.equal(store2.listDecisions(audience, { nowMs: T0 + 200 }).length, 1);

    const comp = store2.compact({ nowMs: T0 + 300 });
    assert.equal(comp.ok, true);
    assert.equal(comp.compacted, true);

    // Exports parity across root, ./chat, and ./proactive
    assert.equal(typeof chatCreateProactiveStore, 'function');
    assert.equal(typeof chatIsAlertCallbackData, 'function');
    assert.equal(typeof chatParseAlertCallbackData, 'function');
    assert.equal(proactiveSubpath.PROACTIVE_SIGNAL_SCHEMA, 'scroll-signal/v2');
    assert.equal(proactiveSubpath.PROACTIVE_OUTBOX_SCHEMA, 'scroll-outbox/v1');
    assert.equal(typeof proactiveSubpath.createProactiveStore, 'function');
    assert.equal(typeof proactiveSubpath.importLegacyAlertCasesV1, 'function');
    assert.equal(typeof proactiveSubpath.isAlertCallbackData, 'function');
    assert.equal(typeof makeAudienceKey, 'function');
    assert.equal(typeof parseAudienceKey, 'function');
    assert.equal(typeof filterSignalsByAudience, 'function');
    assert.equal(typeof extractStructuredFactKeys, 'function');
    assert.equal(typeof numericSeparatedBigramSimhash, 'function');

    // Pure ASCII self-check on all new sec 70 files (zero non-ASCII characters)
    for (const rel of ['lib/proactive.js', 'lib/proactive-store.js', 'lib/proactive-index.js', 'types/proactive.d.ts']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(/[^\x00-\x7F]/.test(content), false, `${rel} must remain 100% pure ASCII`);
    }
  });

  console.log(`\nALL ${passed}/16 sec 70 Proactive Attention gates PASSED!`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
