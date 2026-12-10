// SCROLL 2.33 — V1: a halt that really stops an always-on agent (§78), spend windows, a
// cross-turn loop guard and hot-reloadable budget policy (§12.1), enforced tool groups (G2).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scaffold,
  createChatSessionRuntime,
  createToolRegistry,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createScrollAgentHost,
  createDurableJobStore,
  createScheduler,
  createHaltState,
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-halt-'));
console.log('SCROLL 2.33 — halt, spend windows, loop guard, budget hot reload, tool groups');

const USAGE = { uncachedInputTokens: 100_000, cachedInputTokens: 0, outputTokens: 10_000, providerTotalTokens: 110_000 };
const PRICING = { 'priced-1': { inputPerM: 10, cachedPerM: 1, outputPerM: 30 } };

function provider(plan = []) {
  const calls = [];
  return {
    name: 'scripted', model: 'priced-1', ready: true, supportsTools: true, nativeToolManager: false, calls,
    async generate(prompt, opts = {}) {
      const step = plan[calls.length] || { text: 'ok' };
      calls.push({ opts });
      if (step.waitFor) {
        await new Promise((resolve, reject) => {
          const sig = opts.signal;
          if (sig?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          sig?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
          step.waitFor.then(resolve, reject);
        });
      }
      return { text: step.text || '', toolCalls: step.toolCalls || [], usage: step.usage || USAGE, durationMs: 1, model: 'priced-1' };
    },
  };
}

function lookupTools({ fails = false } = {}) {
  const tools = createToolRegistry();
  tools.register({ name: 'lookup', description: 'read-only lookup', risk: 'read_only', parameters: { type: 'object', properties: {} }, execute: async () => { if (fails) throw new Error('upstream_down'); return { found: true }; } });
  return tools;
}

async function makeHost({ root = null, plan = [], hostOpts = {}, runtimeOptions = {} } = {}) {
  const dir = root || fs.mkdtempSync(path.join(tmp, 'host-'));
  if (!fs.existsSync(path.join(dir, 'packs'))) {
    const keys = generatePackSigningKeyPair();
    fs.writeFileSync(path.join(dir, 'pub.pem'), keys.publicKeyPem);
    const src = path.join(dir, 'src');
    fs.mkdirSync(src, { recursive: true });
    scaffold('helper', src);
    buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(dir, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  }
  const registry = createPackRegistry({ packsRootDir: path.join(dir, 'packs'), publicKeyPem: fs.readFileSync(path.join(dir, 'pub.pem'), 'utf8'), requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(dir, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const p = provider(plan);
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider: p, runtimeOptions, ...hostOpts });
  host.runtime.tools.register({ name: 'lookup', description: 'read-only lookup', risk: 'read_only', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) });
  return { host, ws, dir, p };
}

await t('§78 halt("all") aborts the running turn, pauses the agent\'s jobs, and verifies by read-back', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const jobs = createDurableJobStore({ filePath: path.join(tmp, 'jobs-a.json') });
  const { host, p } = await makeHost({ plan: [{ text: 'slow', waitFor: gate }], hostOpts: { durableJobs: jobs, agentId: 'helper' } });
  const q = jobs.createJob({ tenantId: 't1', agentId: 'helper', goal: 'queued work', origin: { type: 'x', refId: '1', dedupeKey: 'k1' } }).job;
  const r = jobs.createJob({ tenantId: 't1', agentId: 'helper', goal: 'running work', origin: { type: 'x', refId: '2', dedupeKey: 'k2' } }).job;
  const lease = jobs.claimJob({ jobId: r.jobId, workerId: 'w1', liveAuth: { botInRoom: true, ownerInRoom: true } });
  assert.equal(lease.ok, true);
  const other = jobs.createJob({ tenantId: 't1', agentId: 'someone-else', goal: 'not mine', origin: { type: 'x', refId: '3', dedupeKey: 'k3' } }).job;
  try {
    const inflight = host.handleTurn({ surface: 'web', senderId: 'u1', text: 'take your time' });
    await new Promise((res) => setTimeout(res, 50));
    const epochBefore = host.getStatus().epoch;
    const h = await host.halt({ scope: 'all', reason: 'test stop', actor: 'owner', settleMs: 200 });
    // a durable-job slice is still running: the halt is NOT confirmed yet, and says why
    assert.equal(h.verified, false, JSON.stringify(h));
    assert.equal(h.ok, false);
    assert.equal(h.interruptedTurns, 1);
    assert.equal(h.activeTurns, 0);
    assert.equal(h.jobs.paused, 1);
    assert.equal(h.jobs.pauseRequested, 1);
    assert.equal(h.jobs.runnable, 0);
    assert.equal(h.jobs.stopping, 1);
    assert.ok(h.epoch > epochBefore, 'the epoch moves forward');
    // the worker ends its slice; the pause requested by the halt applies, and the read-back confirms
    const cur = jobs.getJob(r.jobId);
    const parked = jobs.parkJob({ jobId: r.jobId, revision: cur.revision, jobEpoch: lease.jobEpoch, leaseToken: lease.leaseToken, waitingFor: 'timer', sleepSec: 60 });
    assert.equal(parked.ok, true, JSON.stringify(parked));
    assert.equal(jobs.getJob(r.jobId).status, 'paused');
    const v = host.verifyHalt();
    assert.equal(v.verified, true, JSON.stringify(v));
    const aborted = await inflight;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.error, 'ERR_AGENT_HALTED', 'a halted turn says why, not a bare abort');
    assert.equal(jobs.getJob(q.jobId).status, 'paused');
    assert.equal(jobs.getJob(other.jobId).status, 'queued', 'other agents are untouched');
    assert.equal(jobs.claimJob({ jobId: other.jobId, workerId: 'w2', liveAuth: { botInRoom: true, ownerInRoom: true } }).ok, true);
    release();
    void p;
  } finally { await host.close(); }
});

await t('§78 a halt that cannot confirm everything stopped says so (verified: false), never a fake ok', async () => {
  let release;
  const stuck = new Promise((r) => { release = r; });
  const slowAbort = {
    name: 'stubborn', model: 'priced-1', ready: true, supportsTools: true, nativeToolManager: false,
    async generate() { await stuck; return { text: 'late', toolCalls: [], usage: USAGE, durationMs: 1 }; },
  };
  const { host, ws } = await makeHost({ plan: [] });
  await host.close();
  const registry = createPackRegistry({ packsRootDir: path.join(ws.getPaths().runtimeDir, '..', '..', '..', '..', '..', 'packs'), publicKeyPem: fs.readFileSync(path.join(ws.getPaths().runtimeDir, '..', '..', '..', '..', '..', 'pub.pem'), 'utf8'), requireSignature: true });
  const h2 = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider: slowAbort });
  try {
    h2.handleTurn({ surface: 'web', senderId: 'u1', text: 'hang' }).catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
    const h = await h2.halt({ settleMs: 0 });
    assert.equal(h.verified, false, 'a turn that has not stopped yet is reported');
    assert.equal(h.ok, false);
    assert.ok(h.activeTurns >= 1);
  } finally {
    release();
    await new Promise((r) => setTimeout(r, 10));
    await h2.close();
  }
});

await t('§78 while halted: turns, ticks and job claims are refused, a scheduler firing for 10 ticks wakes nothing, and the halt survives a restart', async () => {
  const jobs = createDurableJobStore({ filePath: path.join(tmp, 'jobs-b.json') });
  const first = await makeHost({ plan: [{ text: 'never' }], hostOpts: { durableJobs: jobs, agentId: 'helper' } });
  await first.host.halt({ reason: 'night stop', actor: 'owner' });
  await first.host.close();
  const { host, p, ws } = await makeHost({ root: first.dir, plan: [{ text: 'never' }], hostOpts: { durableJobs: jobs, agentId: 'helper' } });
  try {
    assert.equal(host.getHalt().halted, true, 'halt state is read from disk on boot');
    const turn = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'hello?' });
    assert.equal(turn.ok, false);
    assert.equal(turn.error, 'ERR_AGENT_HALTED');
    assert.match(turn.traceId, /^tr_/);
    let now = Date.UTC(2026, 0, 15, 0, 0, 0);
    const fired = [];
    const sch = createScheduler({ filePath: path.join(first.dir, 'cron.json'), clock: () => now, onTrigger: async (job) => { const res = await host.runScheduledTick({ jobId: job.id, scheduledAt: new Date(now).toISOString(), prompt: 'wake up' }); fired.push(res); return res; } });
    sch.addJob({ id: 'heartbeat', everyMs: 60_000, prompt: 'wake up' });
    for (let i = 0; i < 10; i++) { now += 60_000; await sch.tick(); }
    if (typeof sch.stop === 'function') sch.stop();
    assert.ok(fired.length >= 1, 'the scheduler did fire');
    assert.ok(fired.every((x) => x.ok === false && x.error === 'ERR_AGENT_HALTED'), 'every tick was refused');
    assert.equal(p.calls.length, 0, 'zero model calls while halted');
    const created = jobs.createJob({ tenantId: 't1', agentId: 'helper', goal: 'arrived while halted', origin: { type: 'x', refId: '9', dedupeKey: 'k9' } }).job;
    assert.equal(created.status, 'paused');
    assert.equal(jobs.claimJob({ jobId: created.jobId, workerId: 'w', liveAuth: { botInRoom: true, ownerInRoom: true } }).code, 'AGENT_HALTED');
    const rows = fs.readFileSync(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.some((x) => x.kind === 'agent_halted'));
    assert.ok(rows.some((x) => x.kind === 'cron_refused_halted'));
    const resumed = await host.resume({ actor: 'owner', note: 'morning' });
    assert.equal(resumed.verified, true);
    assert.ok(resumed.jobs.requeued >= 1);
    assert.equal(jobs.getJob(created.jobId).status, 'queued');
    const ok = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'back?' });
    assert.equal(ok.ok, true);
    assert.equal(p.calls.length, 1);
  } finally { await host.close(); }
});

await t('§78 halt("background") stops ticks and their tool calls but keeps interactive chat', async () => {
  const { host, p } = await makeHost({ plan: [{ text: 'chat ok' }] });
  try {
    await host.halt({ scope: 'background', reason: 'quiet hours' });
    const tick = await host.runScheduledTick({ jobId: 'digest', scheduledAt: new Date().toISOString(), prompt: 'digest' });
    assert.equal(tick.error, 'ERR_AGENT_HALTED');
    const chat = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'hi' });
    assert.equal(chat.ok, true);
    assert.equal(p.calls.length, 1);
  } finally { await host.close(); }
  const hs = createHaltState({ filePath: path.join(tmp, 'h.json') });
  assert.throws(() => hs.halt({ scope: 'everything' }), /ERR_HALT_SCOPE_INVALID/);
});

await t('§78 / G2 tool gate: a disabled tool group is refused at call time; re-enabling restores it', async () => {
  const LOOKUP = { id: 'c1', name: 'lookup', arguments: {} };
  const { host } = await makeHost({ plan: [{ toolCalls: [LOOKUP] }, { text: 'after deny' }, { toolCalls: [LOOKUP] }, { text: 'after allow' }], hostOpts: { hostGroupDefinitions: [{ id: 'lookups', tools: ['lookup'] }] } });
  try {
    host.setToolPolicy({ disabledGroups: ['lookups'] });
    const denied = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'look' });
    assert.equal(denied.toolTraces[0].result.reason, 'tool_group_disabled');
    assert.equal(denied.toolTraces[0].result.code, 'ERR_TOOL_GROUP_DISABLED');
    host.setToolPolicy({ disabledGroups: [] });
    const allowed = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'look again' });
    assert.notEqual(allowed.toolTraces[0].result.reason, 'tool_group_disabled');
    assert.equal(allowed.toolTraces[0].result.ok, true, JSON.stringify(allowed.toolTraces[0].result));
  } finally { await host.close(); }
});

await t('§12.1 a rolling 1h spend window stops the next model call; budgetOnExceed "pause" halts background work', async () => {
  const { host } = await makeHost({ plan: [{ text: 'spent' }, { text: 'too much' }], hostOpts: { budgetOnExceed: 'pause' }, runtimeOptions: { budget: { windows: [{ window: '1h', usd: 0.5 }], pricingByModel: PRICING } } });
  try {
    const one = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'go' });
    assert.equal(one.ok, true);
    await assert.rejects(() => host.handleTurn({ surface: 'web', senderId: 'u1', text: 'again' }), (e) => e.code === 'BUDGET_EXCEEDED' && e.budget?.reason === 'budget_window_usd_exceeded');
    await new Promise((r) => setTimeout(r, 100));
    const hs = host.getHalt();
    assert.equal(hs.halted, true);
    assert.equal(hs.scope, 'background');
    assert.match(hs.reason, /^budget_cap:budget_window_usd_exceeded/);
  } finally { await host.close(); }
});

await t('§12.1 setBudgetPolicy applies without a restart, is read back, and is kept across restarts', async () => {
  const first = await makeHost({ plan: [{ text: 'a' }, { text: 'b' }], runtimeOptions: { budget: { pricingByModel: PRICING } } });
  const set = first.host.setBudgetPolicy({ windows: [{ window: '1h', usd: 0.5 }] });
  assert.equal(set.verified, true);
  assert.deepEqual(set.policy.windows, [{ window: '1h', usd: 0.5 }]);
  assert.equal((await first.host.handleTurn({ surface: 'web', senderId: 'u1', text: 'go' })).ok, true);
  await assert.rejects(() => first.host.handleTurn({ surface: 'web', senderId: 'u1', text: 'again' }), (e) => e.budget?.reason === 'budget_window_usd_exceeded');
  await first.host.close();
  const again = await makeHost({ root: first.dir, plan: [{ text: 'c' }], runtimeOptions: { budget: { pricingByModel: PRICING } } });
  try {
    assert.deepEqual(again.host.getBudgetPolicy().windows, [{ window: '1h', usd: 0.5 }]);
    await assert.rejects(() => again.host.handleTurn({ surface: 'web', senderId: 'u1', text: 'after restart' }), (e) => e.budget?.reason === 'budget_window_usd_exceeded', 'the spend already in the window is remembered');
  } finally { await again.host.close(); }
});

await t('§12.1 the cross-turn loop guard stops the same failing call repeated across turns', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'loop-'));
  scaffold('helper', dir);
  const LOOKUP = { id: 'c', name: 'lookup', arguments: { id: 7 } };
  const p = provider([{ toolCalls: [LOOKUP] }, { text: 't1' }, { toolCalls: [LOOKUP] }, { text: 't2' }, { toolCalls: [LOOKUP] }, { text: 't3' }]);
  const rt = createChatSessionRuntime({ agentName: 'helper', cwd: dir, stateDir: path.join(dir, 'state'), provider: p, model: 'priced-1', tools: lookupTools({ fails: true }), budget: { loopGuard: { identicalCalls: 2, withinMinutes: 30 } } });
  try {
    const a = await rt.sendTurn({ conversationId: 'dm:1', text: 'try' });
    const b = await rt.sendTurn({ conversationId: 'dm:2', text: 'try again' });
    assert.notEqual(a.toolTraces[0].result.reason, 'circuit_breaker_cross_turn_loop');
    assert.notEqual(b.toolTraces[0].result.reason, 'circuit_breaker_cross_turn_loop');
    // the third identical failing call trips the breaker; like the per-turn breaker, the turn stops
    await assert.rejects(() => rt.sendTurn({ conversationId: 'dm:3', text: 'and again' }), (e) => /circuit_breaker_cross_turn_loop/.test(String(e.message)));
  } finally { await rt.close(); }
});

await t('§12.1 a job over its spend cap pauses when onExceed is "pause", and still fails by default', async () => {
  const jobs = createDurableJobStore({ filePath: path.join(tmp, 'jobs-c.json') });
  const auth = { botInRoom: true, ownerInRoom: true };
  const pausing = jobs.createJob({ tenantId: 't', agentId: 'a', goal: 'g', origin: { type: 'x', refId: '1', dedupeKey: 'p1' }, budget: { maxUsd: 1, usedUsd: 2, onExceed: 'pause' } }).job;
  const res = jobs.claimJob({ jobId: pausing.jobId, workerId: 'w', liveAuth: auth });
  assert.equal(res.paused, true);
  assert.equal(jobs.getJob(pausing.jobId).status, 'paused');
  assert.equal(jobs.getJob(pausing.jobId).pausedReason, 'budget_cap');
  const failing = jobs.createJob({ tenantId: 't', agentId: 'a', goal: 'g', origin: { type: 'x', refId: '2', dedupeKey: 'p2' }, budget: { maxUsd: 1, usedUsd: 2 } }).job;
  jobs.claimJob({ jobId: failing.jobId, workerId: 'w', liveAuth: auth });
  assert.equal(jobs.getJob(failing.jobId).status, 'failed', '2.32 behavior unless the job opts in');
});

await t('§78 review: a second host on the same deployment sees the halt within refreshMs', async () => {
  const a = await makeHost({ plan: [{ text: 'a' }] });
  const registry = createPackRegistry({ packsRootDir: path.join(a.dir, 'packs'), publicKeyPem: fs.readFileSync(path.join(a.dir, 'pub.pem'), 'utf8'), requireSignature: true });
  const p2 = provider([{ text: 'b' }]);
  const b = await createScrollAgentHost({ workspace: a.ws, packRegistry: registry, provider: p2 });
  try {
    await a.host.halt({ reason: 'stop all processes' });
    await new Promise((r) => setTimeout(r, 1100));
    const res = await b.handleTurn({ surface: 'web', senderId: 'u9', text: 'are you there' });
    assert.equal(res.error, 'ERR_AGENT_HALTED');
    assert.equal(p2.calls.length, 0);
  } finally { await b.close(); await a.host.close(); }
});

await t('§78 review: a turn queued behind a running one does not start after a halt', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { host, p } = await makeHost({ plan: [{ text: 'first', waitFor: gate }, { text: 'second must not run' }] });
  try {
    const first = host.handleTurn({ surface: 'web', senderId: 'u1', text: 'one' });
    await new Promise((r) => setTimeout(r, 30));
    const second = host.handleTurn({ surface: 'web', senderId: 'u1', text: 'two' });
    await new Promise((r) => setTimeout(r, 30));
    await host.halt({ settleMs: 300 });
    release();
    const r2 = await second;
    await first.catch(() => {});
    assert.equal(r2.error, 'ERR_AGENT_HALTED', 'the queued turn was refused');
    assert.equal(p.calls.length, 1, 'only the first turn ever reached the model');
  } finally { await host.close(); }
});

await t('§78 review: a running scheduled tick is aborted and counted until it stops', async () => {
  const { host } = await makeHost({ plan: [{ text: 'x' }] });
  try {
    let tickSignal = null;
    let started;
    const startedP = new Promise((r) => { started = r; });
    const tick = host.runScheduledTick({ jobId: 'long', scheduledAt: new Date().toISOString(), run: async ({ signal }) => { tickSignal = signal; started(); await new Promise((r) => { signal.addEventListener('abort', r, { once: true }); setTimeout(r, 1500); }); return { ok: true }; } });
    await startedP;
    const h = await host.halt({ settleMs: 500 });
    await tick.catch(() => {});
    assert.equal(tickSignal?.aborted, true, 'the running tick was told to stop');
    assert.equal(h.activeTicks, 0, 'the read-back waited for the tick to unwind');
    assert.equal(h.verified, true);
  } finally { await host.close(); }
});

await t('§12.1 review: a budget cap halt is persisted before the error returns (an immediate close keeps it)', async () => {
  const first = await makeHost({ plan: [{ text: 'spent' }, { text: 'x' }], hostOpts: { budgetOnExceed: 'pause' }, runtimeOptions: { budget: { windows: [{ window: '1h', usd: 0.5 }], pricingByModel: PRICING } } });
  await first.host.handleTurn({ surface: 'web', senderId: 'u1', text: 'go' });
  await first.host.handleTurn({ surface: 'web', senderId: 'u1', text: 'again' }).catch(() => {});
  await first.host.close();
  const again = await makeHost({ root: first.dir, plan: [{ text: 'y' }] });
  try {
    assert.equal(again.host.getHalt().halted, true);
    assert.equal(again.host.getHalt().scope, 'background');
  } finally { await again.host.close(); }
});

await t('§12.1 review: concurrent turns cannot all slip under a spend window', async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  const plan = [{ text: 'first' }, { text: 'c1', waitFor: gate }, { text: 'c2', waitFor: gate }, { text: 'c3', waitFor: gate }];
  // one call costs $1.30 (100k in x $10/M + 10k out x $30/M); the window is $2.70: after the first
  // call exactly one more fits. Three concurrent turns: one may run, two must be refused.
  const { host, p } = await makeHost({ plan, runtimeOptions: { budget: { windows: [{ window: '1h', usd: 2.7 }], pricingByModel: PRICING } } });
  try {
    await host.handleTurn({ surface: 'web', senderId: 'a', text: 'first' });
    const runs = ['b', 'c', 'd'].map((u) => host.handleTurn({ surface: 'web', senderId: u, text: 'go' }).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e })));
    await new Promise((r) => setTimeout(r, 80));
    open();
    const results = await Promise.all(runs);
    const passed = results.filter((x) => x.ok).length;
    assert.equal(passed, 1, `exactly one concurrent call fits; got ${passed}`);
    assert.ok(results.every((x) => x.ok || x.e?.budget?.reason === 'budget_window_usd_exceeded'));
    assert.equal(p.calls.length, 2);
  } finally { await host.close(); }
});

await t('G2 review: a tool that declares its group in metadata is refused when that group is disabled', async () => {
  const { host } = await makeHost({ plan: [{ toolCalls: [{ id: 'c1', name: 'charge_card', arguments: {} }] }, { text: 'after' }], hostOpts: { hostGroupDefinitions: [{ id: 'payments', tools: [] }] } });
  try {
    host.runtime.tools.register({ name: 'charge_card', group: 'payments', description: 'charge', risk: 'financial', parameters: { type: 'object', properties: {} }, execute: async () => ({ charged: true }) });
    host.setToolPolicy({ disabledGroups: ['payments'] });
    const r = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'pay' });
    assert.equal(r.toolTraces[0].result.reason, 'tool_group_disabled');
  } finally { await host.close(); }
});

await t('§12.1 review: an invalid budget policy is refused before anything is written', async () => {
  const { host, ws } = await makeHost({ plan: [{ text: 'x' }] });
  try {
    assert.throws(() => host.setBudgetPolicy({ windows: [{ window: 'soon', usd: 1 }] }), (e) => e.code === 'ERR_BUDGET_POLICY_INVALID');
    assert.equal(fs.existsSync(path.join(ws.getPaths().runtimeDir, 'budget-policy.json')), false);
    assert.throws(() => host.setBudgetPolicy({ loopGuard: 'yes' }), (e) => e.code === 'ERR_BUDGET_POLICY_INVALID');
  } finally { await host.close(); }
});

console.log(`\nv2.33 halt & budget: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
