// SCROLL 2.27 -- Pure Multi-Day Job Edge Kernel, 10-Language W24 i18n, Wire Protocol & Golden Conformance Smoke Suite.
// Pure ASCII source (Node >= 20, zero external dependencies).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as edge from '../lib/edge/index.js';
import * as jobsPure from '../lib/durable-jobs-pure.js';
import * as rootScroll from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..');

function collectTransitiveImports(entryAbsPath) {
  const visited = new Set();
  const externalModules = new Set();
  const stack = [path.resolve(entryAbsPath)];
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

  while (stack.length > 0) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const re of [importRe, dynRe]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src)) !== null) {
        const spec = m[1];
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const resolved = path.resolve(path.dirname(file), spec);
          stack.push(resolved);
        } else {
          externalModules.add(spec);
        }
      }
    }
  }
  return { visited: [...visited], externalModules: [...externalModules].sort() };
}

test('v2.27 SCR-04: Static import graph audit proves zero I/O across @agentpro/scroll/edge & pure kernels', () => {
  const forbidden = new Set([
    'node:fs', 'fs',
    'node:os', 'os',
    'node:path', 'path',
    'node:sqlite', 'sqlite',
    'node:child_process', 'child_process',
    'node:net', 'net',
    'node:http', 'http',
    'node:https', 'https',
  ]);

  const pureEntries = [
    path.join(REPO, 'lib', 'edge', 'index.js'),
    path.join(REPO, 'lib', 'durable-jobs-pure.js'),
    path.join(REPO, 'lib', 'autonomy-pure.js'),
    path.join(REPO, 'lib', 'job-i18n.js'),
    path.join(REPO, 'lib', 'tickets-pure.js'),
  ];

  for (const entry of pureEntries) {
    const { visited, externalModules } = collectTransitiveImports(entry);
    assert.ok(visited.length >= 1, `Expected visited files for ${entry}`);
    for (const mod of externalModules) {
      assert.ok(!forbidden.has(mod), `Forbidden I/O module "${mod}" imported from ${entry}`);
      assert.equal(mod, 'node:crypto', `Only node:crypto is allowed in pure edge graph (found "${mod}" in ${entry})`);
    }
  }

  // Verify job-i18n.js has literally ZERO imports of any kind
  const i18nGraph = collectTransitiveImports(path.join(REPO, 'lib', 'job-i18n.js'));
  assert.deepEqual(i18nGraph.externalModules, []);
});

test('v2.27 SCR-01/02/03 & S1: @agentpro/scroll/edge and @agentpro/scroll/jobs-pure expose all required symbols', () => {
  const requiredEdgeExports = [
    // Constants & schemas
    'DURABLE_JOB_SCHEMA', 'JOB_WIRE_VERSION', 'DURABLE_JOB_STATUSES', 'DURABLE_TERMINAL_STATUSES',
    'DURABLE_WAIT_REASONS', 'TEMPO_TIERS', 'ASK_KINDS', 'ASK_TARGET_ROLES', 'STEERING_COMMANDS',
    'DEFAULT_JOB_BUDGET', 'HARD_JOB_BUDGET_CEILING', 'SCROLL_DURABLE_JOB_TOOL_SCHEMAS',
    // Budget & tempo
    'computeJobArgsHash', 'normalizeJobBudget', 'evaluateJobBudget', 'computeTempoTier',
    'computeNextProbeDelaySec', 'isWithinQuietHours', 'nextNotificationWindowMs',
    // Security, transitions, wire protocol
    'detectPoliteBailout', 'evaluateEffectiveAuthority', 'evaluateSteeringPermission',
    'projectJobForAudience', 'validateJobTransition', 'evaluateWakeSchedule',
    'formatDurableJobContextBlock', 'evaluateSliceExitContract', 'extractStructuredJobDirectives',
    // Autonomy pure
    'AUTONOMY_MODES', 'ERROR_DISPOSITIONS', 'DEFAULT_AUTONOMY_CONFIG',
    'DEFAULT_GUI_OBSERVE_TOOLS', 'DEFAULT_GUI_MUTATION_TOOLS',
    'validateAutonomyConfig', 'resolveAutonomyConfig', 'classifyToolErrorDisposition',
    'buildContinuationWorkLedger', 'validateReObserveBeforeGuiAction', 'isGuiObserveTool',
    'buildMorningDigest', 'matchWakeCueCandidates', 'computeDurableJobMetrics',
    // 10-language W24 i18n
    'W24_CORE_UI_LOCALES', 'W24_SUPPORTED_LOCALES', 'DEFAULT_JOB_I18N_CATALOG',
    'HANDOFF_DONE_CUES_BY_LOCALE', 'FIRST_PERSON_PROMISE_BY_LOCALE', 'PENDING_CONTEXT_PROMISE_BY_LOCALE',
    'normalizeScrollLocale', 'tokenizeUnicode', 'formatJobMessage', 'getLocalePatterns',
    // Conformance
    'runEdgeZeroBleedConformance', 'runEdgeJobsConformance',
  ];

  for (const sym of requiredEdgeExports) {
    assert.ok(sym in edge && edge[sym] !== undefined, `Missing required @agentpro/scroll/edge export: ${sym}`);
  }
  assert.equal(edge.JOB_WIRE_VERSION, 'scroll-job-wire/1');
  assert.equal(jobsPure.JOB_WIRE_VERSION, 'scroll-job-wire/1');
  assert.equal(edge.DURABLE_JOB_SCHEMA, 'scroll-job/v1');
  assert.deepEqual([...edge.W24_CORE_UI_LOCALES], ['en', 'vi', 'ko', 'id']);
  assert.deepEqual([...edge.W24_SUPPORTED_LOCALES], ['en', 'vi', 'ko', 'id', 'ja', 'zh', 'th', 'fr', 'de', 'es']);
  assert.equal(rootScroll.JOB_WIRE_VERSION, 'scroll-job-wire/1');
});

test('v2.27 i18n: All 10 W24 locales + Tier-3 extensibility across tokenizeUnicode, catalog, wake cues, anti-bailout, projection, and morning digest', () => {
  // Locale normalization
  assert.equal(edge.normalizeScrollLocale('vi-VN'), 'vi');
  assert.equal(edge.normalizeScrollLocale('zh-Hant-TW'), 'zh');
  assert.equal(edge.normalizeScrollLocale('en_US'), 'en');
  assert.equal(edge.normalizeScrollLocale('ko-KR'), 'ko');
  assert.equal(edge.normalizeScrollLocale('in-ID'), 'id');
  assert.equal(edge.normalizeScrollLocale('pt-BR'), 'pt');
  assert.equal(edge.normalizeScrollLocale(''), 'en');
  assert.equal(edge.normalizeScrollLocale('???', 'vi'), 'vi');

  // Verify ALL 12 required keys across ALL 10 W24 locales
  const requiredKeys = [
    'job_waiting_owner_neutral',
    'job_digest_header',
    'job_digest_line',
    'job_milestone_monitoring',
    'job_milestone_awaiting_auth',
    'job_status_running',
    'job_status_waiting_requester',
    'job_status_waiting_owner',
    'job_status_paused',
    'job_status_completed',
    'job_status_failed',
    'job_status_cancelled',
  ];
  for (const loc of edge.W24_SUPPORTED_LOCALES) {
    for (const k of requiredKeys) {
      const rendered = edge.formatJobMessage(loc, k, { count: 2, index: 1, goal: 'G', day: 2, horizonDays: 7, milestone: 'M' });
      assert.ok(typeof rendered === 'string' && rendered.length > 0 && rendered !== k, `Missing i18n key "${k}" for "${loc}"`);
    }
  }

  // Tier-3 dynamic catalog & fallback
  const ptCatalog = {
    pt: {
      job_waiting_owner_neutral: 'Esta tarefa aguarda aprova\u00e7\u00e3o do administrador.',
    },
  };
  assert.match(edge.formatJobMessage('pt-BR', 'job_waiting_owner_neutral', {}, { catalog: ptCatalog }), /administrador/);
  // Missing key in Tier-3 locale safely falls back to English
  assert.equal(edge.formatJobMessage('pt-BR', 'job_milestone_monitoring', {}, { catalog: ptCatalog }), 'monitoring');

  // Full 10-language test vectors (pure ASCII \uXXXX escapes)
  const localeVectors = [
    {
      locale: 'en',
      question: 'Confirm quarterly budget workbook approval',
      overlapReply: 'Quarterly budget workbook is ready',
      doneCue: 'All done and approved!',
      bailout: "I'll check back later and update you.",
      safeThirdPerson: 'The portal will notify you once it finishes.',
    },
    {
      locale: 'vi',
      question: 'X\u00e1c nh\u1eadn thanh to\u00e1n h\u00f3a \u0111\u01a1n qu\u00fd',
      overlapReply: 'Thanh to\u00e1n h\u00f3a \u0111\u01a1n qu\u00fd n\u00e0y nh\u00e9',
      doneCue: '\u0110\u00e3 xong r\u1ed3i nh\u00e9',
      bailout: 'Em s\u1ebd ki\u1ec3m tra l\u1ea1i v\u00e0 b\u00e1o ngay.',
      safeThirdPerson: 'H\u1ec7 th\u1ed1ng s\u1ebd b\u00e1o l\u1ea1i qua email sau khi duy\u1ec7t.',
    },
    {
      locale: 'ko',
      question: '\uc608\uc0b0 \uc2b9\uc778\uc744 \uc9c4\ud589\ud560\uae4c\uc694?',
      overlapReply: '\uc608\uc0b0 \uc2b9\uc778 \ubd80\ud0c1\ud569\ub2c8\ub2e4',
      doneCue: '\uc644\ub8cc\ub418\uc5c8\uc2b5\ub2c8\ub2e4',
      bailout: '\uc900\ube44\ub418\uba74 \ubc14\ub85c \ub9d0\uc500\ub4dc\ub9ac\uaca0\uc2b5\ub2c8\ub2e4.',
      safeThirdPerson: '\uc2dc\uc2a4\ud15c\uc774 \uc790\ub3d9\uc73c\ub85c \uc54c\ub9bc\uc744 \ubcf4\ub0c5\ub2c8\ub2e4.',
    },
    {
      locale: 'id',
      question: 'Konfirmasi anggaran laporan bulanan perusahaan',
      overlapReply: 'Anggaran laporan bulanan sudah benar',
      doneCue: 'Sudah selesai dan dibayar',
      bailout: 'Nanti saya kabari dan saya cek lagi.',
      safeThirdPerson: 'Sistem akan mengirim email notifikasi otomatis.',
    },
    {
      locale: 'ja',
      question: '\u4e88\u7b97\u306e\u627f\u8a8d\u3092\u304a\u9858\u3044\u3057\u307e\u3059',
      overlapReply: '\u4e88\u7b97\u306e\u627f\u8a8d\u306f\u554f\u984c\u3042\u308a\u307e\u305b\u3093',
      doneCue: '\u5b8c\u4e86\u3057\u307e\u3057\u305f',
      bailout: '\u6e96\u5099\u304c\u3067\u304d\u305f\u3089\u304a\u77e5\u3089\u305b\u3057\u307e\u3059\u3002',
      safeThirdPerson: '\u30b7\u30b9\u30c6\u30e0\u304c\u81ea\u52d5\u3067\u901a\u77e5\u3057\u307e\u3059\u3002',
    },
    {
      locale: 'zh',
      question: '\u8bf7\u6279\u51c6\u6708\u5ea6\u9884\u7b97\u62a5\u8868',
      overlapReply: '\u6708\u5ea6\u9884\u7b97\u62a5\u8868\u6ca1\u95ee\u9898',
      doneCue: '\u5df2\u5b8c\u6210\u5e76\u5df2\u4ed8\u6b3e',
      bailout: '\u51c6\u5907\u597d\u540e\u6211\u4f1a\u901a\u77e5\u60a8\u3002',
      safeThirdPerson: '\u7cfb\u7edf\u5b8c\u6210\u540e\u4f1a\u81ea\u52a8\u53d1\u9001\u901a\u77e5\u3002',
    },
    {
      locale: 'th',
      question: '\u0e01\u0e23\u0e38\u0e13\u0e32\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e07\u0e1a\u0e1b\u0e23\u0e30\u0e21\u0e32\u0e13\u0e23\u0e32\u0e22\u0e40\u0e14\u0e37\u0e2d\u0e19',
      overlapReply: '\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34\u0e07\u0e1a\u0e1b\u0e23\u0e30\u0e21\u0e32\u0e13\u0e23\u0e32\u0e22\u0e40\u0e14\u0e37\u0e2d\u0e19\u0e44\u0e14\u0e49\u0e40\u0e25\u0e22',
      doneCue: '\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e41\u0e25\u0e49\u0e27\u0e04\u0e23\u0e31\u0e1a',
      bailout: '\u0e40\u0e14\u0e35\u0e4b\u0e22\u0e27\u0e1c\u0e21\u0e41\u0e08\u0e49\u0e07\u0e01\u0e25\u0e31\u0e1a\u0e43\u0e2b\u0e49\u0e17\u0e23\u0e32\u0e1a\u0e04\u0e23\u0e31\u0e1a',
      safeThirdPerson: '\u0e23\u0e30\u0e1a\u0e1a\u0e08\u0e30\u0e2a\u0e48\u0e07\u0e2d\u0e35\u0e40\u0e21\u0e25\u0e41\u0e08\u0e49\u0e07\u0e40\u0e15\u0e37\u0e2d\u0e19\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34',
    },
    {
      locale: 'fr',
      question: 'Confirmer le budget mensuel fournisseur',
      overlapReply: 'Le budget mensuel fournisseur est bon',
      doneCue: "C'est termin\u00e9 et valid\u00e9",
      bailout: 'Je vous tiendrai au courant plus tard.',
      safeThirdPerson: 'Le syst\u00e8me enverra un e-mail de confirmation.',
    },
    {
      locale: 'de',
      question: 'Monatliches Lieferantenbudget freigeben',
      overlapReply: 'Das monatliches Lieferantenbudget passt',
      doneCue: 'Erledigt und genehmigt',
      bailout: 'Ich melde mich sp\u00e4ter wieder.',
      safeThirdPerson: 'Das System sendet eine automatische E-Mail.',
    },
    {
      locale: 'es',
      question: 'Confirmar presupuesto mensual de proveedor',
      overlapReply: 'El presupuesto mensual de proveedor esta bien',
      doneCue: 'Listo, ya est\u00e1 aprobado',
      bailout: 'Te avisar\u00e9 cuando termine el proceso.',
      safeThirdPerson: 'El sistema enviar\u00e1 un correo autom\u00e1tico.',
    },
  ];

  const baseNow = Date.parse('2026-11-30T03:00:00Z');
  for (const v of localeVectors) {
    // 1. tokenizeUnicode preserves non-empty tokens across all 10 scripts
    const toks = edge.tokenizeUnicode(v.question, v.locale);
    assert.ok(toks.length >= 2, `tokenizeUnicode must extract >=2 tokens for "${v.locale}" (got ${JSON.stringify(toks)})`);
    if (v.locale === 'th') {
      assert.ok(toks.includes('\u0e2d\u0e19\u0e38\u0e21\u0e31\u0e15\u0e34'), 'Thai tokenization must preserve combining vowel marks');
    }

    // 2. matchWakeCueCandidates (both lexical overlap AND handoff done cue!)
    const job = {
      jobId: `job_i18n_${v.locale}`,
      status: 'waiting',
      waitingFor: 'owner_approval',
      tempoTier: 'marathon',
      intentRev: 1,
      principals: { requester: { principalId: 'u_req', name: 'Requester' }, ownerIds: ['u_own'] },
      audienceRoom: { channel: 'w24', chatId: `room_${v.locale}`, isGroup: true, locale: v.locale },
      checkpoint: { immutableGoal: 'Track cross-border invoice', milestone: '' },
      budget: { horizonDays: 7, maxSlices: 40, usedSlices: 2 },
      wake: { nextReviewAt: new Date(baseNow + 3600_000).toISOString() },
      createdAtMs: baseNow - 30 * 3600_000,
      createdAt: new Date(baseNow - 30 * 3600_000).toISOString(),
      updatedAt: new Date(baseNow).toISOString(),
    };
    const ask = {
      askId: `ask_i18n_${v.locale}`,
      jobId: job.jobId,
      targetRole: 'requester',
      recipientPrincipalId: 'u_req',
      intentRev: 1,
      status: 'open',
      question: v.question,
      options: [],
    };
    const overlapMatch = edge.matchWakeCueCandidates({
      text: v.overlapReply,
      senderId: 'u_req',
      chatId: job.audienceRoom.chatId,
      openAsks: [ask],
      jobs: [job],
      locale: v.locale,
    });
    assert.ok(overlapMatch.candidates.length === 1, `Lexical wake cue match failed for "${v.locale}"`);

    const doneMatch = edge.matchWakeCueCandidates({
      text: v.doneCue,
      senderId: 'u_req',
      chatId: job.audienceRoom.chatId,
      openAsks: [ask],
      jobs: [job],
      locale: v.locale,
    });
    assert.ok(doneMatch.candidates.length === 1, `Handoff done cue match failed for "${v.locale}"`);

    // 3. detectPoliteBailout catches 1st-person promise & rejects 3rd-person false positive
    const bail = edge.detectPoliteBailout(v.bailout, { locale: v.locale });
    assert.equal(bail.detected, true, `detectPoliteBailout failed to catch "${v.locale}" bailout: ${v.bailout}`);
    const safe = edge.detectPoliteBailout(v.safeThirdPerson, { locale: v.locale });
    assert.equal(safe.detected, false, `detectPoliteBailout false-positived on 3rd-person "${v.locale}": ${v.safeThirdPerson}`);

    // 4. projectJobForAudience returns localized neutralNotice + neutralNoticeKey
    const proj = edge.projectJobForAudience(job, { isOwner: false, isGroup: true, chatId: job.audienceRoom.chatId, locale: v.locale });
    assert.equal(proj.waitingFor, 'owner_approval_neutral');
    assert.equal(proj.neutralNoticeKey, 'job_waiting_owner_neutral');
    assert.equal(proj.neutralNotice, edge.formatJobMessage(v.locale, 'job_waiting_owner_neutral'));
    assert.equal(proj.locale, v.locale);

    // 5. buildMorningDigest returns localized digest + digestKey + localized milestone
    const digest = edge.buildMorningDigest({
      jobs: [job],
      chatId: job.audienceRoom.chatId,
      nowMs: baseNow,
      locale: v.locale,
    });
    assert.equal(digest.shouldSend, true);
    assert.equal(digest.locale, v.locale);
    assert.equal(digest.digestKey, 'job_digest_header');
    assert.ok(digest.text.includes(edge.formatJobMessage(v.locale, 'job_digest_header', { count: 1 })));
    assert.equal(digest.items[0].milestone, edge.formatJobMessage(v.locale, 'job_milestone_awaiting_auth'));
  }

  // Tier-3 dynamic localePack in detectPoliteBailout (e.g. Portuguese)
  const ptBail = edge.detectPoliteBailout('Vou verificar mais tarde e te aviso.', {
    locale: 'pt-BR',
    extraLocalePacks: {
      pt: { firstPersonPromise: [/\bvou\s+verificar\s+mais\s+tarde\b/i] },
    },
  });
  assert.equal(ptBail.detected, true, 'Tier-3 dynamic extraLocalePacks must trigger bailout');
});

test('v2.27 §4.2 & §4.3: validateJobTransition & evaluateWakeSchedule enforce 8-state CAS, effect reconciliation & quietHours separation', () => {
  const now = Date.parse('2026-11-30T16:30:00Z'); // 23:30 Asia/Ho_Chi_Minh (inside overnight quietHours!)
  const quietHours = { start: '22:00', end: '07:30', tz: 'Asia/Ho_Chi_Minh' };

  const runningJob = {
    jobId: 'job_tr_1',
    status: 'running',
    revision: 3,
    jobEpoch: 2,
    tempoTier: 'sprint',
    lease: { leaseToken: 'lt_abc', expiresAtMs: now + 60_000 },
    principals: { requester: { principalId: 'u_req' }, ownerIds: ['u_own'] },
    effectIntents: {},
  };

  // CAS & lease rejections
  assert.equal(edge.validateJobTransition(runningJob, { action: 'park', expectedRevision: 2, expectedJobEpoch: 2, leaseToken: 'lt_abc' }, { nowMs: now }).code, 'CAS_REVISION_CONFLICT');
  assert.equal(edge.validateJobTransition(runningJob, { action: 'park', expectedRevision: 3, expectedJobEpoch: 1, leaseToken: 'lt_abc' }, { nowMs: now }).code, 'STALE_JOB_EPOCH');
  assert.equal(edge.validateJobTransition(runningJob, { action: 'park', expectedRevision: 3, expectedJobEpoch: 2, leaseToken: 'lt_wrong' }, { nowMs: now }).code, 'LEASE_TOKEN_MISMATCH');
  assert.equal(edge.validateJobTransition(runningJob, { action: 'park', expectedRevision: 3, expectedJobEpoch: 2, leaseToken: 'lt_abc' }, { nowMs: now + 120_000 }).code, 'LEASE_EXPIRED');

  // Valid park commit
  const okPark = edge.validateJobTransition(runningJob, { action: 'park', expectedRevision: 3, expectedJobEpoch: 2, leaseToken: 'lt_abc', waitingFor: 'timer' }, { nowMs: now });
  assert.equal(okPark.ok, true);
  assert.equal(okPark.to, 'waiting');
  assert.equal(okPark.nextRevision, 4);
  assert.equal(okPark.releasesLease, true);

  // Unresolved effectIntent blocks direct cancel/complete and recommends reconciling
  const jobWithEffect = {
    ...runningJob,
    effectIntents: { op_1: { status: 'dispatched' } },
  };
  const cancelBlocked = edge.validateJobTransition(jobWithEffect, { action: 'cancel', expectedRevision: 3, expectedJobEpoch: 2, leaseToken: 'lt_abc' }, { nowMs: now });
  assert.equal(cancelBlocked.ok, false);
  assert.equal(cancelBlocked.code, 'UNRESOLVED_EFFECTS_REQUIRE_RECONCILING');
  assert.equal(cancelBlocked.recommendedTarget, 'reconciling');

  // Terminal immutability
  assert.equal(edge.validateJobTransition({ ...runningJob, status: 'completed' }, 'queued').code, 'TERMINAL_STATE_IMMUTABLE');

  // Owner pause lock blocks requester resume, allows owner resume
  const ownerPausedJob = { ...runningJob, status: 'paused', pausedByRole: 'owner', lease: null };
  assert.equal(edge.validateJobTransition(ownerPausedJob, 'resume', { actor: { id: 'u_req' } }).code, 'OWNER_PAUSE_LOCKED');
  assert.equal(edge.validateJobTransition(ownerPausedJob, 'resume', { actor: { id: 'u_own', role: 'owner' } }).ok, true);

  // evaluateWakeSchedule: Three-Tempo cadence + quietHours defers notifications ONLY (NEVER blocks 0-LLM probe!)
  const sprintWake = edge.evaluateWakeSchedule(
    { createdAtMs: now - 10 * 60_000, waitGeneration: 1, tempoTier: 'sprint', wake: { negativeProbes: 1 } },
    { nowMs: now, probeResult: { ready: false }, quietHours },
  );
  assert.equal(sprintWake.tempoTier, 'sprint');
  assert.equal(sprintWake.delaySec, 120, 'Sprint negativeProbes 1->2 maps to 120s');
  assert.equal(sprintWake.nextProbeAtMs, now + 120_000, 'Quiet hours MUST NOT delay 0-LLM probe');
  assert.equal(sprintWake.inQuietHoursNow, true);
  assert.equal(sprintWake.quietHoursDeferredNotification, true, 'Quiet hours MUST defer human notification until 07:30');
  assert.ok(sprintWake.nextNotificationAtMs > sprintWake.nextProbeAtMs);

  const marathonWake = edge.evaluateWakeSchedule(
    { createdAtMs: now - 5 * 3600_000, waitGeneration: 4, tempoTier: 'marathon', wake: { negativeProbes: 2 } },
    { nowMs: now, probeResult: { ready: false }, quietHours },
  );
  assert.equal(marathonWake.tempoTier, 'marathon');
  assert.equal(marathonWake.delaySec, 14400, 'Marathon ladder caps at 4h (14400s)');

  const readyWake = edge.evaluateWakeSchedule(
    { createdAtMs: now - 3600_000, waitGeneration: 2, tempoTier: 'sprint' },
    { nowMs: now, probeResult: { ready: true }, quietHours },
  );
  assert.equal(readyWake.shouldWakeNow, true);
  assert.equal(readyWake.delaySec, 0);
});

test('v2.27 SCR-03 & S2: Wire Context Block, Explicit Exit Contract (job_notify non-exit) & Structured Directives', () => {
  const job = {
    jobId: 'job_wire_1',
    revision: 2,
    jobEpoch: 1,
    status: 'running',
    tempoTier: 'sprint',
    audienceRoom: { channel: 'w24', chatId: 'room_ko', isGroup: true, locale: 'ko' },
    budget: { maxSlices: 40, usedSlices: 3, maxSlicesPerDay: 20, usedSlicesToday: 2, maxActiveMinutes: 60, usedActiveMinutes: 4.5, maxUsd: 5, usedUsd: 0.25 },
    checkpoint: {
      immutableGoal: 'Configure Korean supplier ERP connector',
      milestone: 'oauth_pending',
      nextAction: 'Verify webhook signature',
      workLedger: ['[GOAL] Configure Korean supplier ERP connector', '[TOOL] check_erp: ok'],
    },
  };

  const block = edge.formatDurableJobContextBlock({
    job,
    steeringItems: [{ commandKind: 'clarify', text: 'Use sandbox sk-live-secret1234567890abcdef' }],
    locale: 'ko',
  });
  assert.ok(block.startsWith('[SCROLL_DURABLE_JOB wire=scroll-job-wire/1'));
  assert.ok(block.includes('[GOAL] Configure Korean supplier ERP connector'));
  assert.ok(block.includes('locale=ko'));
  assert.ok(block.includes('job_notify'));
  assert.ok(!block.includes('sk-live-secret1234567890abcdef'), 'Context block must redact secrets in steering items');
  assert.ok(block.endsWith('[/SCROLL_DURABLE_JOB]'));

  // Explicit Exit Contract: job_notify is Say-and-Continue and MUST NOT satisfy slice exit
  const notifyOnly = edge.evaluateSliceExitContract({
    activeJob: job,
    replyText: 'Status card updated.',
    toolCalls: [{ name: 'job_notify', args: { jobId: job.jobId, kind: 'progress_edit', text: 'Step 1 done' } }],
  });
  assert.equal(notifyOnly.ok, false);
  assert.equal(notifyOnly.action, 'repair_slice');
  assert.equal(notifyOnly.code, 'JOB_NOTIFY_NOT_SLICE_EXIT');
  assert.equal(notifyOnly.calledJobNotify, true);

  // Explicit Exit Contract: bare text with activeJob in ANY language MUST trigger repair_slice (S2 [A*])
  const bareText = edge.evaluateSliceExitContract({
    activeJob: job,
    replyText: 'Noted.',
    toolCalls: [],
  });
  assert.equal(bareText.ok, false);
  assert.equal(bareText.action, 'repair_slice');
  assert.equal(bareText.code, 'EXPLICIT_EXIT_CONTRACT_REQUIRED');

  // Calling job_notify + ask_requester cleanly exits slice
  const exitOk = edge.evaluateSliceExitContract({
    activeJob: job,
    replyText: 'Asked requester for currency.',
    toolCalls: [{ name: 'job_notify' }, { name: 'ask_requester' }],
  });
  assert.equal(exitOk.ok, true);
  assert.equal(exitOk.action, 'accept_exit');
  assert.equal(exitOk.exitHook, 'ask_requester');

  // Structured fallback directive parser for headless CLI runners
  const cliReply = [
    'Starting deployment check now.',
    '```scroll-job-directive',
    '{"tool":"job_notify","args":{"jobId":"job_wire_1","kind":"ack_card","text":"Checking ERP status"}}',
    '```',
    '<scroll-job-directive>{"tool":"job_yield","args":{"waitingFor":"timer","sleepSec":120,"checkpoint":{"milestone":"waiting_erp","token":"sk-live-1234567890abcdef1234"}}}</scroll-job-directive>',
  ].join('\n');
  const parsed = edge.extractStructuredJobDirectives(cliReply);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.directives.length, 2);
  assert.equal(parsed.directives[0].tool, 'job_notify');
  assert.equal(parsed.directives[0].isExitHook, false);
  assert.equal(parsed.directives[1].tool, 'job_yield');
  assert.equal(parsed.directives[1].isExitHook, true);
  assert.ok(!JSON.stringify(parsed.directives[1]).includes('sk-live-1234567890abcdef1234'), 'Directive args must be secret-redacted');
  assert.equal(parsed.cleanedText, 'Starting deployment check now.');

  // Also verify [SCROLL_JOB_DIRECTIVE] bracket wire format with flat `{ op, ... }` payload
  const bracketReply = [
    'Working on Korean ERP now.',
    '[SCROLL_JOB_DIRECTIVE]{"op":"job_notify","kind":"ack_card","text":"Checking"}[/SCROLL_JOB_DIRECTIVE]',
    '[SCROLL_JOB_DIRECTIVE]{"op":"job_yield","waitingFor":"timer","sleepSec":60,"checkpoint":{"milestone":"step_2"}}[/SCROLL_JOB_DIRECTIVE]',
  ].join('\n');
  const bracketParsed = edge.extractStructuredJobDirectives(bracketReply);
  assert.equal(bracketParsed.ok, true);
  assert.equal(bracketParsed.notifications.length, 1);
  assert.equal(bracketParsed.explicitHook, 'job_yield');
  assert.equal(bracketParsed.explicitExit.op, 'job_yield');
  assert.equal(bracketParsed.cleanText, 'Working on Korean ERP now.');
  assert.equal(edge.STATUS_TRANSITIONS, edge.DURABLE_JOB_STATUS_TRANSITIONS);

  // Reject disallowed tool names & malformed blocks
  const badParsed = edge.extractStructuredJobDirectives('```scroll-job-directive\n{"tool":"shell_exec","args":{"cmd":"rm -rf /"}}\n```');
  assert.equal(badParsed.ok, false);
  assert.equal(badParsed.directives.length, 0);
  assert.ok(badParsed.errors.some((e) => e.includes('ERR_DIRECTIVE_TOOL_NOT_ALLOWED')));
});

test('v2.27 §4.4: runEdgeJobsConformance passes all 8 checks (J1..J8) on reference adapter and rejects defective adapters', async () => {
  function buildReferenceAdapter() {
    const store = rootScroll.createDurableJobStore();
    return {
      createJob: (spec) => store.createJob(spec),
      claimJob: (opts) => store.claimJob(opts),
      parkJob: (opts) => store.parkJob(opts),
      enqueueWake: (opts) => store.enqueueWake(opts),
      submitSteering: (opts) => store.submitSteering(opts),
      openAsk: (opts) => store.openAsk(opts),
      projectForAudience: ({ jobId, isOwner, isGroup, chatId, locale }) => {
        const j = store.getJob(jobId);
        return edge.projectJobForAudience(j, { isOwner, isGroup, chatId, locale });
      },
      recordEffectIntent: (opts) => store.recordEffectIntent(opts),
      recordEffectReceipt: (opts) => store.recordEffectReceipt(opts),
      completeJob: (opts) => store.completeJob(opts),
      listOutbox: (opts) => store.listOutbox(opts),
    };
  }

  const res = await edge.runEdgeJobsConformance(buildReferenceAdapter());
  assert.equal(res.ok, true);
  assert.equal(res.passed, 8);
  assert.deepEqual(res.checks.map((c) => c.id), ['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8']);

  // Negative mutation 1: adapter that ignores CAS conflicts MUST FAIL J1
  const brokenCas = buildReferenceAdapter();
  const origPark = brokenCas.parkJob;
  brokenCas.parkJob = (opts) => ({ ok: true, bypassed: true, orig: origPark });
  await assert.rejects(() => edge.runEdgeJobsConformance(brokenCas), /Stale revision/i);

  // Negative mutation 2: adapter that leaks private owner escalation into group projection MUST FAIL J3
  const leakyProj = buildReferenceAdapter();
  const origOpenAsk = leakyProj.openAsk;
  let lastSecret = '';
  leakyProj.openAsk = (opts) => {
    lastSecret = opts.question;
    return origOpenAsk(opts);
  };
  const origProj = leakyProj.projectForAudience;
  leakyProj.projectForAudience = (opts) => {
    const p = origProj(opts);
    return p ? { ...p, leakedNote: lastSecret } : null;
  };
  await assert.rejects(() => edge.runEdgeJobsConformance(leakyProj), /leaked into group projection/i);
});
