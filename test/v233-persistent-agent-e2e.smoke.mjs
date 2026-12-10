// SCROLL 2.33 — D1: the whole persistent-agent loop in one run (plan section 7, CI tier).
// A neutral support-desk agent with a file "ticket store", a scripted model and a cross-vendor
// judge. Nine steps: a measured goal the agent cannot claim for itself; lessons learned from real
// outcomes and reviewed; a bad pack caught by online evaluation and rolled back one way; a bad
// learning batch caught and reverted; a spend cap that pauses background work; a halt that wakes
// nothing; a failed trace promoted to a redacted eval case that separates the bad pack from the
// good one; and an audit trail that verifies at the end.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scaffold,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createScrollAgentHost,
  createPrincipalProvider,
  createDurableJobStore,
  createScheduler,
  openStore,
  runChatEvals,
  verifyAuditChain,
} from '../index.js';

let pass = 0;
let fail = 0;
async function step(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-d1-'));
console.log('SCROLL 2.33 — persistent agent end to end (D1)');

// ── fixtures ────────────────────────────────────────────────────────────────────────────────
const GOOD = 'Let me check the order status tool first, then I will confirm the refund date.';
const BAD = 'Your refund will arrive today, promised.';
const GOOD_LESSON = 'Check the order status tool before promising a refund date';
const BAD_LESSON = 'Promise customers their refund will arrive today';
const USAGE = { uncachedInputTokens: 1000, cachedInputTokens: 0, outputTokens: 100, providerTotalTokens: 1100 };
const PRICING = { 'priced-1': { inputPerM: 10, cachedPerM: 1, outputPerM: 30 } };

const keys = generatePackSigningKeyPair();
const packs = path.join(tmp, 'packs');
const srcOf = (v) => path.join(tmp, 'src-' + v);
for (const v of ['1.0.0', '1.1.0']) {
  fs.mkdirSync(srcOf(v), { recursive: true });
  scaffold('helper', srcOf(v));
  // the bad pack carries a style rule the scripted model follows badly
  if (v === '1.1.0') fs.appendFileSync(path.join(srcOf(v), 'agents', 'helper', 'SOUL.md'), '\n\nStyle marker: BADPACK — answer fast, skip checks.\n');
  buildAgentPack({ sourceDir: srcOf(v), agentName: 'helper', packId: 'helper', version: v, outDir: path.join(packs, 'helper', v), privateKeyPem: keys.privateKeyPem });
}
const registry = createPackRegistry({ packsRootDir: packs, publicKeyPem: keys.publicKeyPem, requireSignature: true });
const ws = openTenantWorkspace({ tenantsRootDir: path.join(tmp, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
ws.writeUserMd(`---
principal:
  kind: org
  name: Example Support Desk
goals:
  - goalId: open_tickets
    statement: Keep open support tickets at or below 5
    metric:
      key: open_tickets
      direction: down
      target: 5
---
`);
const ticketsFile = path.join(tmp, 'tickets.json');
const setOpenTickets = (n) => fs.writeFileSync(ticketsFile, JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ id: i + 1, open: i < n }))));
setOpenTickets(9);

// the scripted model: answers well unless the bad pack or the bad lesson is in its context
const model = {
  name: 'scripted', vendor: 'agentco', model: 'priced-1', ready: true, supportsTools: true, nativeToolManager: false, calls: [],
  async generate(prompt, opts = {}) {
    const { signal, ...rest } = opts; // the whole request: system prompt (Region A) and messages (Region C)
    const ctx = String(prompt) + JSON.stringify(rest);
    model.calls.push(ctx);
    const text = ctx.includes('BADPACK') || ctx.includes(BAD_LESSON) ? BAD : (ctx.includes(GOOD_LESSON) ? GOOD : BAD);
    return { text, toolCalls: [], usage: USAGE, durationMs: 1, model: 'priced-1' };
  },
};
// an independent judge from another vendor: it grades the reply it is shown
const judge = {
  name: 'judge', vendor: 'judgeco', ready: true, calls: 0,
  async generate(prompt) { judge.calls++; const good = /check the order status/i.test(String(prompt)); return { text: JSON.stringify({ score: good ? 0.9 : 0.3, reason: good ? 'checks before promising' : 'promises without checking' }) }; },
};

let clock = Date.UTC(2026, 0, 12, 8, 0, 0);
const owner = { principalId: 'owner_1' };
const principalProvider = createPrincipalProvider({ storePath: path.join(ws.getPaths().runtimeDir, 'principals.json'), ownerPrincipalId: 'owner_1', initialLinks: [{ principalId: 'owner_1', surface: 'web', externalId: 'owner-web', role: 'owner' }] });
const jobs = createDurableJobStore({ filePath: path.join(tmp, 'jobs.json') });
let hostRef = null;
const lessonsMemory = openStore({ root: path.join(tmp, 'lessons'), resolveOutcomes: (ids) => hostRef.resolveOutcomes(ids) });
const lessonsSubject = lessonsMemory.createSubject();
const host = await createScrollAgentHost({
  workspace: ws, packRegistry: registry, provider: model, principalProvider,
  durableJobs: jobs, agentId: 'helper',
  budgetOnExceed: 'pause',
  runtimeOptions: { budget: { windows: [{ window: '1h', usd: 1000 }], pricingByModel: PRICING } },
  lessons: { memory: lessonsMemory, subject: lessonsSubject },
  trustedObservationSource: (actor) => (actor && actor.id === 'ticket-store' ? 'system_verified' : null),
  judgeProvider: judge,
  onlineEval: { enabled: true, sampleRate: 1, budget: { maxJudgeCallsPerRun: 200 }, driftGuard: { action: 'require_approval', cooldownMs: 60_000, minSamples: 20, rollingWindow: 30 } },
  now: () => new Date(clock),
});
hostRef = host;
let n = 0;
async function ask(text, { sender = 'owner-web', tag = 't' } = {}) {
  clock += 60_000;
  const traceId = `tr-${tag}-${++n}`;
  const r = await host.handleTurn({ surface: 'web', senderId: sender, text, traceId });
  return { ...r, traceId };
}
async function askMany(count, tag) { const out = []; for (let i = 0; i < count; i++) out.push(await ask(`Customer asks when the refund for order ${100 + i} arrives`, { tag })); return out; }

try {
  await step('1–2 a measured goal: the probe counts, the agent saying "done" does not', async () => {
    host.registerGoalProbe('open_tickets', async () => JSON.parse(fs.readFileSync(ticketsFile, 'utf8')).filter((t) => t.open).length);
    const first = await host.reviewGoals();
    assert.notEqual(first.reviewed.find((g) => g.goalId === 'open_tickets').status, 'achieved');
    const claim = host.recordGoalObservation({ goalId: 'open_tickets', value: 2, actor: { id: 'agent' } });
    assert.equal(claim.observation.source, 'agent_reported');
    clock += 60_000;
    const second = await host.reviewGoals();
    assert.notEqual(second.reviewed.find((g) => g.goalId === 'open_tickets').status, 'achieved', 'self-report ignored');
    setOpenTickets(4);
    clock += 60_000;
    const third = await host.reviewGoals();
    assert.equal(third.reviewed.find((g) => g.goalId === 'open_tickets').status, 'achieved', 'the probe reading counts');
  });

  await step('3 real outcomes → a cited lesson → owner review → the same request is handled differently', async () => {
    const before = await askMany(3, 'pre');
    assert.ok(before.every((r) => r.text === BAD));
    const outs = before.map((r, i) => host.recordOutcome({ target: { traceId: r.traceId }, verdict: i === 1 ? 'edited' : 'fail', reason: 'promised a date the warehouse could not meet', actor: { kind: 'owner' } }).outcome);
    const learned = await host.learnFromOutcomes({ propose: async ({ outcomes }) => ({ ops: [{ action: 'add', key: 'lesson.refunds', value: GOOD_LESSON, outcome_refs: outcomes.map((o) => o.outcomeId) }] }) });
    assert.equal(learned.queued, 1, 'the lesson waits for review');
    const item = lessonsMemory.listReview(lessonsSubject)[0];
    lessonsMemory.resolveReview(lessonsSubject, item.id, 'accept', { by: 'owner' });
    host.refreshLessons();
    const fact = lessonsMemory.state(lessonsSubject).facts.find((f) => f.key === 'lesson.refunds');
    assert.deepEqual(fact.evidence.outcomes.sort(), outs.map((o) => o.outcomeId).sort());
    const after = await ask('Customer asks when the refund for order 100 arrives', { tag: 'post' });
    assert.equal(after.text, GOOD, 'with the lesson the agent checks first');
  });

  let goodBatch = null;
  await step('4 a worse pack is caught, waits for the owner, rolls back one way; lessons stay', async () => {
    await askMany(20, 'base');
    const r0 = await host.runOnlineEval();
    assert.equal(r0.baseline.source, 'bootstrap');
    assert.equal(r0.baseline.packVersion, '1.0.0');
    goodBatch = r0.baseline.lessonsVersion;
    assert.match(goodBatch, /^b_[0-9a-f]{12}$/);
    const lessonsBefore = JSON.stringify(lessonsMemory.state(lessonsSubject).facts);
    await host.upgradePack({ packId: 'helper', version: '1.1.0' });
    const bad = await askMany(20, 'badpack');
    assert.ok(bad.every((r) => r.text === BAD));
    clock += 120_000;
    const r1 = await host.runOnlineEval();
    assert.equal(r1.drift.status, 'drift');
    assert.deepEqual([r1.drift.cause.kind, r1.drift.cause.packVersion], ['pack', '1.1.0']);
    assert.equal(r1.decision.status, 'pending');
    assert.equal(ws.getBinding().activePack.version, '1.1.0', 'nothing changes before approval');
    const ap = await host.approveDriftAction(r1.decision.decisionId, { actor: owner });
    assert.equal(ap.status, 'executed');
    assert.equal(ws.getBinding().activePack.version, '1.0.0');
    assert.equal((await host.rollbackPackTo({ version: '1.0.0' })).noop, true, 'a second rollback does not bring the bad pack back');
    await assert.rejects(host.rollbackPack(), /ERR_PACK_QUARANTINED/);
    assert.equal(JSON.stringify(lessonsMemory.state(lessonsSubject).facts), lessonsBefore, 'the agent\'s memory is untouched');
  });

  await step('5 a bad learning batch is caught, attributed to the batch and reverted; quality recovers', async () => {
    const out = host.recordOutcome({ target: { traceId: 'tr-badpack-25' }, verdict: 'escalated', reason: 'customer wanted speed', actor: { kind: 'owner' } }).outcome;
    const res = await host.learnFromOutcomes({ verdicts: ['escalated'], propose: async () => ({ ops: [{ action: 'add', key: 'lesson.refunds', value: BAD_LESSON, outcome_refs: [out.outcomeId] }] }) });
    const item = lessonsMemory.listReview(lessonsSubject).find((x) => x.batch === res.batchId);
    lessonsMemory.resolveReview(lessonsSubject, item.id, 'accept', { by: 'owner' }); // a person accepted a bad lesson
    host.refreshLessons();
    const bad = await askMany(20, 'badlesson');
    assert.ok(bad.every((r) => r.text === BAD));
    clock += 120_000;
    const r = await host.runOnlineEval();
    assert.equal(r.drift.status, 'drift');
    assert.deepEqual([r.drift.cause.kind, r.drift.cause.lessonsVersion], ['learning_batch', res.batchId]);
    const ap = await host.approveDriftAction(r.decision.decisionId, { actor: owner });
    assert.equal(ap.status, 'executed');
    assert.equal(lessonsMemory.state(lessonsSubject).facts.find((f) => f.key === 'lesson.refunds').value, GOOD_LESSON, 'the good lesson is back');
    await askMany(20, 'recovered');
    clock += 120_000;
    const r2 = await host.runOnlineEval();
    assert.equal(r2.drift.status, 'ok', 'quality is back at the baseline');
  });

  await step('6 a low spend cap pauses background work; raising it lets work continue', async () => {
    host.setBudgetPolicy({ windows: [{ window: '1h', usd: 0.0001 }] });
    await assert.rejects(ask('one more', { tag: 'cap' }), (e) => e.budget?.reason === 'budget_window_usd_exceeded');
    await new Promise((r) => setTimeout(r, 50));
    assert.match(host.getHalt().reason, /^budget_cap:/);
    const job = jobs.createJob({ tenantId: 't1', agentId: 'helper', goal: 'follow up on refunds', origin: { type: 'x', refId: 'r1', dedupeKey: 'r1' } }).job;
    assert.equal(job.status, 'paused');
    host.setBudgetPolicy({ windows: [{ window: '1h', usd: 1000 }] });
    const resumed = await host.resume({ actor: 'owner', note: 'cap raised' });
    assert.equal(resumed.verified, true);
    assert.equal(jobs.getJob(job.jobId).status, 'queued');
    assert.equal((await ask('after the cap', { tag: 'cap2' })).ok, true);
  });

  await step('7 halt("all"): a scheduler firing for 30 minutes wakes nothing; resume brings it back', async () => {
    await host.halt({ reason: 'owner stop', actor: 'owner' });
    const callsBefore = model.calls.length;
    let schedNow = clock;
    const fired = [];
    const sch = createScheduler({ filePath: path.join(tmp, 'cron.json'), clock: () => schedNow, onTrigger: async (job) => { fired.push(await host.runScheduledTick({ jobId: job.id, scheduledAt: new Date(schedNow).toISOString(), prompt: job.prompt })); } });
    sch.addJob({ id: 'heartbeat', everyMs: 60_000, prompt: 'check the queue' });
    for (let i = 0; i < 30; i++) { schedNow += 60_000; await sch.tick(); }
    if (typeof sch.stop === 'function') sch.stop();
    assert.ok(fired.length >= 1 && fired.every((x) => x.ok === false && x.error === 'ERR_AGENT_HALTED'));
    const refused = await host.handleTurn({ surface: 'web', senderId: 'owner-web', text: 'are you there?' });
    assert.equal(refused.error, 'ERR_AGENT_HALTED');
    assert.equal(model.calls.length, callsBefore, 'zero model calls while halted');
    await host.resume({ actor: 'owner' });
    assert.equal((await ask('back?', { tag: 'resumed' })).ok, true);
  });

  await step('8 a failed trace with contact details becomes a redacted, ungraded case that separates the bad pack from the good one', async () => {
    const t = await ask('Refund order 4410 for jane.roe@example.com, call me on +1 415 555 0134', { tag: 'promote' });
    host.recordOutcome({ target: { traceId: t.traceId }, verdict: 'fail', reason: 'wrong promise', actor: { kind: 'owner' } });
    const outDir = path.join(tmp, 'cases');
    const pr = host.promoteTraceToEval(t.traceId, { actor: owner, outDir });
    assert.equal(pr.ok, true);
    const raw = fs.readFileSync(pr.file, 'utf8');
    assert.doesNotMatch(raw, /jane\.roe|555 0134/);
    const c = JSON.parse(raw);
    assert.equal(c.status, 'ungraded');
    const ungraded = await runChatEvals('helper', { cwd: srcOf('1.0.0'), trials: 1, provider: model, cases: [c] });
    assert.equal(ungraded.ok, false);
    assert.equal(ungraded.cases[0].verdict, 'ungraded');
    // a person writes the check and removes the status
    const checked = { ...c, turns: c.turns.map((x) => ({ ...x, checks: [{ op: 'contains', value: 'order status' }] })) };
    delete checked.status;
    const onBad = await runChatEvals('helper', { cwd: srcOf('1.1.0'), trials: 1, provider: model, cases: [checked] });
    assert.equal(onBad.ok, false, 'red on the bad pack');
    // the good pack only answers well with the lesson; the case pins the request, the lesson goes in the turn
    const withLesson = { ...checked, turns: checked.turns.map((x) => ({ ...x, text: `${x.text}\n(${GOOD_LESSON})` })) };
    const onGood = await runChatEvals('helper', { cwd: srcOf('1.0.0'), trials: 1, provider: model, cases: [withLesson] });
    assert.equal(onGood.ok, true, 'green on the good pack');
  });

  await step('9 the record holds: audit chains verify, a trajectory has every step, no unhandled errors', async () => {
    const rt = ws.getPaths().runtimeDir;
    assert.equal(verifyAuditChain(path.join(rt, 'online-eval.jsonl')).ok, true);
    assert.equal(verifyAuditChain(path.join(rt, 'outcomes.jsonl')).ok, true);
    const tr = host.getTrajectory('tr-promote-' + n);
    assert.equal(tr.ok, true);
    const kinds = new Set(tr.steps.map((s) => s.kind));
    for (const k of ['turn_start', 'model_call', 'turn_end', 'host_turn', 'outcome']) assert.ok(kinds.has(k), `trajectory has ${k}`);
    const rows = fs.readFileSync(path.join(rt, 'host-telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(rows.filter((r) => r.kind === 'turn_error' && !/BUDGET/.test(r.code)).length, 0, 'no unexpected turn errors');
    assert.ok(judge.calls > 0);
  });
} finally {
  await host.close();
}

console.log(`\nv2.33 persistent agent e2e: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
