// SCROLL regression net — behavior scenarios (layers L4–L6).
//
// Each scenario drives a real code path end to end with a scripted model, a fixed clock and a
// throwaway directory, and returns a plain record of what came out: results, error codes,
// files written, and the exact requests the model received. The record is normalized
// (timestamps, random ids, temp paths, signatures) so two runs on the same code are identical.
//
//   L4 behavior  — results, events and files are compared additively against the golden;
//   L5 cache     — the system prompt (Region A) the model sees is hashed and compared exactly;
//   L6 cost      — synchronous file-system calls per host turn are counted and compared.
//
// New scenarios may be added at any time (they record on first run); existing records only
// change on purpose (node test/regression/record.mjs behavior) with a CHANGELOG line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import {
  scaffold,
  createChatSessionRuntime,
  createToolRegistry,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createPrincipalProvider,
  createScrollAgentHost,
  createBudgetGovernor,
  createAuditChain,
  verifyAuditChain,
  createScheduler,
  createDurableJobStore,
  openStore,
  runEvals,
} from '../../index.js';

// Goldens must not depend on the machine they were recorded on: pin the process time zone.
process.env.TZ = 'UTC';
const FIXED_EPOCH_MS = Date.UTC(2026, 0, 15, 3, 0, 0); // 2026-01-15T03:00:00Z
const require = createRequire(import.meta.url);
const nodeFs = require('node:fs');

// ── normalization ─────────────────────────────────────────────────────────────────────────
// Only values that come from the wall clock or a stopwatch are masked. Configured durations
// (leaseMs, everyMs, staleAfterMs …) are contract and stay compared.
const VOLATILE_KEY = /^(ts|(?:avg|p50|p95|p99|max|min|total)?[dD]urationMs|totalReloadMs|latencyMs|elapsedMs|lagMs|ms|took|tookMs|startedAt|endedAt|finishedAt|receivedAt|syncedAt|checkedAt|mtimeMs|ageMs|uptimeMs|t0)$/;
const HASH_KEY = /sha256|^hash$|Hash$|^mac$|signature|^sig$|publicKey|privateKey|keyId|fingerprint|anchor|Token$|^token$|nonce|secret/i;

export function normalize(value, ctx, key = '') {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'number') {
    if (VOLATILE_KEY.test(key)) return '<n>';
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (HASH_KEY.test(key) && key !== 'systemHash') return value ? '<hash>' : value;
    return normalizeText(value, ctx);
  }
  if (Array.isArray(value)) return value.map((v) => normalize(v, ctx, key));
  if (value instanceof Set) return [...value].map((v) => normalize(v, ctx, key)).sort();
  if (typeof value === 'function') return '<fn>';
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (VOLATILE_KEY.test(k) && (typeof value[k] === 'number' || typeof value[k] === 'string')) { out[k] = '<n>'; continue; }
      out[k] = normalize(value[k], ctx, k);
    }
    return out;
  }
  return String(value);
}

export function normalizeText(s, ctx) {
  let t = String(s);
  for (const [real, label] of ctx.paths) t = t.split(real).join(label);
  return t
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, '<ts>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(-\d{3})?Z?/g, '<ts>')
    .replace(/<ts>-[0-9a-f]{8}\b/g, '<ts>-<id>')
    .replace(/\b(sid|subject|subjectId)(=|":\s*")"?[0-9a-f]{12}\b/g, '$1$2<sid>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b(sha256[:=])?[0-9a-f]{32,}\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{12}\b/g, '<id12>')
    .replace(/\b([a-z]{1,6})_[0-9a-f]{10,}\b/g, '$1_<id>')
    .replace(/\b(\d{8}T\d{6})-([a-z0-9]+)-[0-9a-f]{4}(#\d+)?/g, '$1-$2-<r4>$3')
    .replace(/\b(tr|turn|evt|job|out|op|req|msg|run|rj|tk|task|halt|cand|rcpt|mock|ask|ob|sig|wake|probe|batch|dream|s|seg)([-_])[0-9a-zA-Z]{6,}\b/g, '$1$2<id>')
    .replace(/\[Current time: [^\]]*\]/g, '[Current time: <now>]')
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '<pem>');
}

function makeCtx(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `scroll-regress-${name}-`));
  const real = fs.realpathSync(root);
  return { name, root, paths: [[real, '<tmp>'], [root, '<tmp>'], [os.homedir(), '<home>']] };
}

function fixedClock(stepMs = 1000) {
  let t = FIXED_EPOCH_MS;
  return {
    nowMs: () => { t += stepMs; return t; },
    now: () => { t += stepMs; return new Date(t); },
    peek: () => t,
    advance: (ms) => { t += ms; },
  };
}

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16); }

// Scripted model: replays `steps` in order and records what each call received.
function scriptedProvider(steps, ctx, { model = 'scripted-1' } = {}) {
  const calls = [];
  return {
    name: 'scripted',
    model,
    ready: true,
    supportsTools: true,
    nativeToolManager: false,
    calls,
    async generate(prompt, opts = {}) {
      const step = steps[Math.min(calls.length, steps.length - 1)] || { text: 'ok' };
      const system = String(opts.system || opts.cachePrefix || '');
      if (process.env.SCROLL_REGRESS_DUMP) fs.appendFileSync(process.env.SCROLL_REGRESS_DUMP, `\n=====${ctx.name}#${calls.length}\n` + normalizeText(system, ctx));
      calls.push({
        systemHash: sha(normalizeText(system, ctx)),
        systemChars: normalizeText(system, ctx).length,
        messageRoles: Array.isArray(opts.messages) ? opts.messages.map((m) => m.role) : [],
        lastUser: normalizeText(lastUserText(prompt, opts.messages), ctx).slice(0, 400),
        toolNames: Array.isArray(opts.tools) ? opts.tools.map((x) => x.name || x.function?.name).filter(Boolean).sort() : [],
      });
      const out = typeof step === 'function' ? await step({ prompt, opts }) : step;
      return {
        text: out.text || '',
        toolCalls: out.toolCalls || [],
        usage: out.usage || { uncachedInputTokens: 100, cachedInputTokens: 0, outputTokens: 10, providerTotalTokens: 110 },
        durationMs: 1,
        ...(out.model ? { model: out.model } : {}),
      };
    },
  };
}

function lastUserText(prompt, messages) {
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'user') return typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    }
  }
  return String(prompt || '');
}

async function step(record, label, fn) {
  try {
    record[label] = await fn();
  } catch (err) {
    record[label] = { $threw: String(err?.code || err?.message || err).slice(0, 200) };
  }
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { $bad: true }; } });
}

function rowShape(rows) {
  // For logs we keep the ordered kinds and the key set of each row: values are covered elsewhere.
  return rows.map((r) => ({ kind: r.kind || r.type || r.event || null, keys: Object.keys(r).sort() }));
}

// Count synchronous fs calls made while `fn` runs (L6): every *Sync export of node:fs, with
// the ESM named-import bindings resynced so modules that import { readFileSync } are counted too.
async function countSyncFs(fn) {
  const names = Object.keys(nodeFs).filter((n) => n.endsWith('Sync') && typeof nodeFs[n] === 'function').sort();
  const counts = Object.fromEntries(names.map((n) => [n, 0]));
  const orig = {};
  for (const n of names) {
    orig[n] = nodeFs[n];
    nodeFs[n] = function patched(...args) { counts[n]++; return orig[n].apply(this, args); };
  }
  syncBuiltinESMExports();
  let result;
  try { result = await fn(); } finally { for (const n of names) nodeFs[n] = orig[n]; syncBuiltinESMExports(); }
  return { result, counts: Object.fromEntries(Object.entries(counts).filter(([, v]) => v > 0)) };
}

// ── fixtures ──────────────────────────────────────────────────────────────────────────────
function makeAgentRepo(dir, agentName, note) {
  fs.mkdirSync(dir, { recursive: true });
  scaffold(agentName, dir);
  const agentDir = path.join(dir, 'agents', agentName);
  fs.writeFileSync(path.join(agentDir, 'SOUL.md'), `# Soul (${note})\nBe concise and accurate.\n`);
  fs.writeFileSync(path.join(agentDir, 'hard-rules.md'), '# Hard Rules\n- Never fabricate numbers.\n');
  fs.mkdirSync(path.join(dir, 'knowledge', 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'knowledge', 'public', 'plans.md'), '# Plans\nThe standard plan PLAN-100 costs 100 credits per month.\n');
  return dir;
}

function buildPacks(ctx) {
  const keys = generatePackSigningKeyPair();
  const packsRoot = path.join(ctx.root, 'packs');
  const build = (version, note) => buildAgentPack({
    sourceDir: makeAgentRepo(path.join(ctx.root, `src-${version}`), 'helper', note),
    agentName: 'helper',
    packId: 'helper',
    version,
    outDir: path.join(packsRoot, 'helper', version),
    capabilities: ['chat', 'knowledge'],
    privateKeyPem: keys.privateKeyPem,
  });
  const v1 = build('1.0.0', 'v1');
  const v2 = build('1.1.0', 'v2');
  const registry = createPackRegistry({ packsRootDir: packsRoot, publicKeyPem: keys.publicKeyPem, requireSignature: true });
  return { v1, v2, registry };
}

// ── scenarios ─────────────────────────────────────────────────────────────────────────────
export const SCENARIOS = {
  async host_lifecycle() {
    const ctx = makeCtx('host');
    const clock = fixedClock();
    const rec = {};
    const { registry } = buildPacks(ctx);
    const ws = openTenantWorkspace({
      tenantsRootDir: path.join(ctx.root, 'tenants'),
      tenantId: 'tenant-a',
      deploymentId: 'dep-1',
      packRegistry: registry,
      initialPack: { packId: 'helper', version: '1.0.0' },
      now: clock.now,
    });
    const pp = createPrincipalProvider({
      storePath: path.join(ws.getPaths().runtimeDir, 'principals.json'),
      ownerPrincipalId: 'owner_1',
      initialLinks: [{ principalId: 'owner_1', surface: 'web', externalId: 'web_1', role: 'owner' }],
    });
    const provider = scriptedProvider([
      { text: 'Turn one reply.' },
      { text: 'Turn two reply.' },
      { text: 'Group reply.' },
      { text: 'Tick reply.' },
      { text: 'After upgrade.' },
      { text: 'After rollback.' },
    ], ctx);
    const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, principalProvider: pp, provider, now: clock.now });
    try {
      rec.describeKeys = Object.keys(host).sort();
      const turn1 = await countSyncFs(() => host.handleTurn({ eventId: 'e1', surface: 'web', senderId: 'web_1', text: 'What does PLAN-100 cost?' }));
      rec.turn1 = turn1.result;
      rec.turn1SyncFs = turn1.counts;
      await step(rec, 'turn2', () => host.handleTurn({ eventId: 'e2', surface: 'web', senderId: 'web_1', text: 'And per year?' }));
      await step(rec, 'duplicate', () => host.handleTurn({ eventId: 'e2', surface: 'web', senderId: 'web_1', text: 'And per year?' }));
      await step(rec, 'staleEpoch', () => host.handleTurn({ eventId: 'e3', epoch: 0, surface: 'web', senderId: 'web_1', text: 'stale' }));
      await step(rec, 'group', () => host.handleTurn({ eventId: 'e4', surface: 'telegram', senderId: 'tg_stranger', conversationId: 'grp:1', isGroup: true, humanCount: 3, text: '@helper what is PLAN-100?' }));
      const tickAt = new Date(clock.peek()).toISOString();
      await step(rec, 'tick', () => host.runScheduledTick({ jobId: 'daily', scheduledAt: tickAt, prompt: 'Write the daily summary.' }));
      await step(rec, 'tickDuplicate', () => host.runScheduledTick({ jobId: 'daily', scheduledAt: tickAt, prompt: 'Write the daily summary.' }));
      await step(rec, 'interruptIdle', () => host.interruptTurn({ sessionKey: 'web:web_1' }));
      await step(rec, 'upgrade', () => host.upgradePack({ packId: 'helper', version: '1.1.0' }));
      await step(rec, 'turnAfterUpgrade', () => host.handleTurn({ eventId: 'e5', surface: 'web', senderId: 'web_1', text: 'Still there?' }));
      await step(rec, 'rollback', () => host.rollbackPack());
      await step(rec, 'turnAfterRollback', () => host.handleTurn({ eventId: 'e6', surface: 'web', senderId: 'web_1', text: 'Back?' }));
      await step(rec, 'status', () => host.getStatus());
      await step(rec, 'telemetryExport', () => host.exportTelemetry({}));
      rec.binding = ws.getBinding();
      rec.telemetryRows = rowShape(readJsonl(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl')));
      rec.runtimeFiles = fs.readdirSync(ws.getPaths().runtimeDir).sort();
    } finally {
      await host.close();
    }
    rec.modelCalls = provider.calls;
    return normalize(rec, ctx);
  },

  async chat_tool_loop() {
    const ctx = makeCtx('chat');
    const rec = {};
    const dir = path.join(ctx.root, 'rt');
    fs.mkdirSync(dir, { recursive: true });
    scaffold('helper', dir);
    const tools = createToolRegistry();
    tools.register({ name: 'lookup', description: 'read-only lookup', risk: 'read_only', parameters: { type: 'object', properties: { q: { type: 'string' } } }, execute: async ({ q }) => ({ found: true, q }) });
    const LOOKUP = { id: 'call_1', name: 'lookup', arguments: { q: 'plan' } };
    const provider = scriptedProvider([
      { toolCalls: [LOOKUP], usage: { uncachedInputTokens: 800, cachedInputTokens: 0, outputTokens: 20, providerTotalTokens: 820, usdMicros: 90 } },
      { text: 'Found it.', usage: { uncachedInputTokens: 900, cachedInputTokens: 700, outputTokens: 40, providerTotalTokens: 1640, usdMicros: 117 } },
      { text: 'Second turn.' },
      { toolCalls: [LOOKUP] }, { toolCalls: [LOOKUP] }, { toolCalls: [LOOKUP] }, { toolCalls: [LOOKUP] }, { toolCalls: [LOOKUP] }, { text: 'gave up' },
    ], ctx);
    const rt = createChatSessionRuntime({ agentName: 'helper', cwd: dir, stateDir: path.join(dir, 'state'), provider, model: 'scripted-1', tools });
    try {
      await step(rec, 'toolTurn', async () => {
        const r = await rt.sendTurn({ conversationId: 'dm:one', text: 'look up the plan' });
        return { text: r.text, usage: r.usage, toolTraces: r.toolTraces, keys: Object.keys(r).sort() };
      });
      await step(rec, 'secondTurn', async () => {
        const r = await rt.sendTurn({ conversationId: 'dm:one', text: 'thanks' });
        return { text: r.text, keys: Object.keys(r).sort() };
      });
      await step(rec, 'loopTurn', async () => {
        const r = await rt.sendTurn({ conversationId: 'dm:two', text: 'keep looking' });
        return { text: r.text, toolTraces: r.toolTraces, error: r.error || null, keys: Object.keys(r).sort() };
      });
      const stateDir = path.join(dir, 'state');
      rec.stateFiles = listTree(stateDir, ctx);
      const auditFile = findFile(stateDir, 'audit.jsonl');
      rec.auditRows = auditFile ? rowShape(readJsonl(auditFile)) : null;
      const eventsFile = findFile(stateDir, 'events.jsonl');
      rec.eventKinds = eventsFile ? readJsonl(eventsFile).map((e) => e.type || e.kind || e.event) : null;
    } finally {
      await rt.close();
    }
    rec.modelCalls = provider.calls;
    return normalize(rec, ctx);
  },

  async chat_budget_exceeded() {
    const ctx = makeCtx('budget');
    const rec = {};
    const dir = path.join(ctx.root, 'rt');
    fs.mkdirSync(dir, { recursive: true });
    scaffold('helper', dir);
    const provider = scriptedProvider([{ text: 'spent', usage: { uncachedInputTokens: 2_000_000, cachedInputTokens: 0, outputTokens: 500_000, providerTotalTokens: 2_500_000 } }, { text: 'should not run' }], ctx);
    const rt = createChatSessionRuntime({ agentName: 'helper', cwd: dir, stateDir: path.join(dir, 'state'), provider, model: 'scripted-1', budget: { maxDailyUsd: 0.01 } });
    try {
      await step(rec, 'first', async () => { const r = await rt.sendTurn({ conversationId: 'dm:b', text: 'go' }); return { text: r.text, error: r.error || null }; });
      await step(rec, 'second', async () => { const r = await rt.sendTurn({ conversationId: 'dm:b', text: 'again' }); return { text: r.text, error: r.error || null }; });
      rec.modelCallCount = provider.calls.length;
    } finally {
      await rt.close();
    }
    return normalize(rec, ctx);
  },

  async governor_and_tracker() {
    const ctx = makeCtx('gov');
    const clock = fixedClock(60_000);
    const alerts = [];
    const gov = createBudgetGovernor({ maxDailyUsd: 1, maxConversationDailyUsd: 0.5, bucketCaps: { background: 0.2 }, onBudgetAlert: (e) => alerts.push(e), stateFile: path.join(ctx.root, 'budget.json'), clock: clock.nowMs });
    const rec = { methods: Object.keys(gov).sort() };
    const usage = { uncachedInputTokens: 100_000, cachedInputTokens: 0, outputTokens: 20_000, providerTotalTokens: 120_000 };
    const seq = [];
    for (let i = 0; i < 6; i++) {
      seq.push({ i, check: gov.checkBeforeCall({ conversationId: 'c1', estimatedInputTokens: 50_000, model: 'gpt-4o-mini', bucket: i % 2 ? 'background' : 'interactive' }) });
      try { seq.push({ i, record: gov.recordUsage({ conversationId: 'c1', usage, model: 'gpt-4o', bucket: i % 2 ? 'background' : 'interactive' }) }); } catch (e) { seq.push({ i, threw: String(e.code || e.message).slice(0, 120) }); }
    }
    rec.sequence = seq;
    rec.snapshot = gov.getSnapshot();
    rec.alerts = alerts;
    rec.stateFile = safeJson(path.join(ctx.root, 'budget.json'));
    const tr = gov.createTurnTracker();
    rec.trackerBefore = [];
    for (let i = 0; i < 5; i++) rec.trackerBefore.push(tr.beforeToolCall('lookup', { q: 'x' }));
    rec.trackerAfter = [];
    for (let i = 0; i < 5; i++) rec.trackerAfter.push(tr.afterToolResult(false));
    const many = gov.createTurnTracker();
    rec.trackerMax = [];
    for (let i = 0; i < 26; i++) rec.trackerMax.push(many.beforeToolCall('t' + i, { i }).ok);
    return normalize(rec, ctx);
  },

  async audit_chain() {
    const ctx = makeCtx('audit');
    const file = path.join(ctx.root, 'audit.jsonl');
    const chain = createAuditChain({ filePath: file });
    const rec = { methods: Object.keys(chain).sort() };
    for (let i = 0; i < 3; i++) {
      await step(rec, `append${i}`, () => (chain.append || chain.write || chain.record)({ kind: 'tool_call', tool: 'lookup', tier: 'read_only', decision: 'allowed', ok: true, traceId: 'tr_fixed' + i }));
    }
    rec.verify = verifyAuditChain(file);
    rec.rows = readJsonl(file);
    return normalize(rec, ctx);
  },

  async promotion_without_report() {
    const ctx = makeCtx('promo');
    const clock = fixedClock();
    const { registry } = buildPacks(ctx);
    const ws = openTenantWorkspace({ tenantsRootDir: path.join(ctx.root, 'tenants'), tenantId: 't', deploymentId: 'd', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' }, now: clock.now });
    const rec = {};
    await step(rec, 'switchNoReport', () => ws.switchPack({ packId: 'helper', version: '1.1.0' }));
    await step(rec, 'rollback1', () => ws.rollbackPack());
    await step(rec, 'rollback2', () => ws.rollbackPack());
    rec.binding = ws.getBinding();
    rec.runtimeTree = listTree(ws.getPaths().runtimeDir, ctx);
    const gateFiles = rec.runtimeTree.filter((f) => /gate|promotion|candidate|manifest/i.test(f));
    rec.gateDocs = gateFiles.filter((f) => f.endsWith('.json')).slice(0, 6).map((f) => ({ f, doc: safeJson(path.join(ws.getPaths().runtimeDir, f.replace(/^<tmp>\/?/, ''))) }));
    return normalize(rec, ctx);
  },

  async scheduler_pause_tick() {
    const ctx = makeCtx('sched');
    const clock = fixedClock(1000);
    const fired = [];
    const sch = createScheduler({ filePath: path.join(ctx.root, 'cron.json'), defaultTz: 'UTC', clock: clock.nowMs, onTrigger: async (job) => { fired.push(job.id || job.jobId || job.name); return { ok: true }; } });
    const rec = { methods: Object.keys(sch).sort() };
    await step(rec, 'addEvery', () => sch.addJob({ id: 'every-min', everyMs: 60_000, prompt: 'ping' }));
    await step(rec, 'addAt', () => sch.addJob({ id: 'once', at: new Date(FIXED_EPOCH_MS + 120_000).toISOString(), prompt: 'once' }));
    clock.advance(180_000);
    await step(rec, 'tick1', () => sch.tick());
    await step(rec, 'pause', () => sch.setPaused('every-min', true));
    clock.advance(180_000);
    await step(rec, 'tick2', () => sch.tick());
    await step(rec, 'list', () => (sch.listJobs || sch.list)());
    rec.fired = fired;
    if (typeof sch.stop === 'function') sch.stop();
    return normalize(rec, ctx);
  },

  async durable_job_lifecycle() {
    const ctx = makeCtx('jobs');
    const clock = fixedClock(1000);
    const store = createDurableJobStore({ filePath: path.join(ctx.root, 'jobs.json'), clock: clock.nowMs });
    const rec = {};
    let jobId = null;
    await step(rec, 'create', () => {
      const r = store.createJob({ tenantId: 't1', agentId: 'a1', origin: { type: 'explicit_tool', refId: 'r1', dedupeKey: 'k1' }, goal: 'Prepare the weekly report', doneCriteria: ['report_sent'], principals: { requester: { principalId: 'u1', name: 'U' }, ownerIds: ['u1'] }, audienceRoom: { channel: 'web', chatId: 'c1', isGroup: false }, budget: { maxSlices: 5, maxUsd: 1 } });
      jobId = r.job?.jobId;
      return r;
    });
    await step(rec, 'dedupe', () => store.createJob({ tenantId: 't1', agentId: 'a1', origin: { type: 'explicit_tool', refId: 'r1', dedupeKey: 'k1' }, goal: 'dup' }));
    let lease = null;
    await step(rec, 'claim', () => { const r = store.claimJob({ jobId, workerId: 'w1', leaseMs: 60_000, liveAuth: { botInRoom: true, ownerInRoom: true } }); lease = r; return r; });
    const cas = () => { const j = store.getJob(jobId); return { revision: j?.revision, jobEpoch: lease?.jobEpoch, leaseToken: lease?.leaseToken }; };
    await step(rec, 'completeUnmet', () => store.completeJob({ jobId, ...cas(), verifiedCriteria: [], summary: 'not yet' }));
    await step(rec, 'completeMet', () => store.completeJob({ jobId, ...cas(), verifiedCriteria: ['report_sent'], summary: 'done', deliverables: ['sent'] }));
    await step(rec, 'final', () => store.getJob(jobId));
    return normalize(rec, ctx);
  },

  async memory_gate_and_dream() {
    const ctx = makeCtx('mem');
    const clock = fixedClock(1000);
    const m = openStore({ root: path.join(ctx.root, 'mem'), region: 'local', clock: clock.now });
    const rec = {};
    const sid = m.createSubject();
    const s = m.openSession(sid, { surface: 'web' });
    const { ref } = m.appendTurn(sid, s, { text: 'Please keep answers short and in bullet points' });
    await step(rec, 'rememberOk', () => m.remember(sid, { key: 'pref.reply', value: 'short bullet answers', ref, quote: 'keep answers short' }));
    await step(rec, 'rememberNoQuote', () => m.remember(sid, { key: 'pref.tone', value: 'formal', ref, quote: 'formal tone' }));
    await step(rec, 'rememberBadKey', () => m.remember(sid, { key: 'unknown.key', value: 'x', ref, quote: 'answers short' }));
    await step(rec, 'rememberSecret', () => m.remember(sid, { key: 'secret.pin', value: '1234', ref, quote: 'answers short' }));
    await step(rec, 'dream', () => m.dream(sid, { force: true, propose: async ({ facts }) => ({ ops: [{ action: 'add', key: 'pref.format', value: 'bullets', derived_from: facts.map((f) => f.id).slice(0, 1) }, { action: 'expire', ids: ['nope'] }] }) }));
    await step(rec, 'consolidate', () => m.consolidate(sid));
    await step(rec, 'facts', () => (m.listFacts || m.facts || m.state)?.(sid));
    rec.methods = Object.keys(m).sort();
    return normalize(rec, ctx);
  },

  async eval_report_shape() {
    const ctx = makeCtx('eval');
    const dir = path.join(ctx.root, 'repo');
    fs.mkdirSync(dir, { recursive: true });
    scaffold('helper', dir);
    const rec = {};
    await step(rec, 'report', async () => {
      const r = await runEvals('helper', { cwd: dir, n: 1, provider: 'mock' });
      return { keys: Object.keys(r).sort(), ok: r.ok, passed: r.passed, total: r.total, passRate: r.passRate, verdicts: (r.cases || []).map((c) => c.verdict || (c.pass ? 'pass' : 'fail')) };
    });
    return normalize(rec, ctx);
  },
};

function safeJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) { const r = findFile(p, name); if (r) return r; }
  }
  return null;
}
function listTree(dir, ctx, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    const rel = normalizeText(path.relative(base, p), ctx);
    if (e.isDirectory()) out.push(...listTree(p, ctx, base)); else out.push(rel);
  }
  return out;
}

export async function runAllScenarios(only = null) {
  const out = { schema: 'scroll-regression-behavior/v1', scenarios: {} };
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (only && !only.includes(name)) continue;
    try {
      out.scenarios[name] = await fn();
    } catch (err) {
      out.scenarios[name] = { $scenarioThrew: String(err?.stack || err).split('\n').slice(0, 3).join(' | ').slice(0, 400) };
    }
  }
  return out;
}
