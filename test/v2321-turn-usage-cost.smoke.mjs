// SCROLL 2.32.1 -- SPEC §45.1 turn usage keeps each round's model and cost.
// A turn can make several provider calls (tool rounds, a final synthesis, a group self-review),
// and a round can be served by a fallback model priced differently from the one requested.
// `usage` keeps its token totals and adds:
//   - `rounds`: one row per metered call (round, kind, served model, tokens, reported usdMicros)
//   - `usdMicros`: the sum, present only when EVERY round reported a cost
//   - `model`: present only when every round was served by the same model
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
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✔ ${name}`);
    pass++;
  } catch (e) {
    console.error(`  ✖ ${name} -- ${e.stack || e.message}`);
    fail++;
  }
}

console.log("SCROLL 2.32.1 -- turn usage keeps each round's model and cost (SPEC §45.1)");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v2321-usage-'));

const PRIMARY = 'model-alpha';
const FALLBACK = 'model-omega';

const u = (uncached, cached, output, extra = {}) => ({
  uncachedInputTokens: uncached,
  cachedInputTokens: cached,
  outputTokens: output,
  providerTotalTokens: uncached + cached + output,
  ...extra,
});
const LOOKUP = { id: 'call_1', name: 'lookup', arguments: {} };

// Each provider call returns the next scripted step; an unscripted extra call is an error.
function scriptedProvider(steps, { model = PRIMARY } = {}) {
  const calls = [];
  return {
    name: 'scripted',
    model,
    ready: true,
    supportsTools: true,
    nativeToolManager: false,
    calls,
    async generate(prompt, opts = {}) {
      if (calls.length >= steps.length) throw new Error(`unscripted provider call #${calls.length + 1}`);
      const step = steps[calls.length];
      calls.push({ prompt, opts });
      return {
        text: step.text || '',
        toolCalls: step.toolCalls || [],
        usage: { ...step.usage },
        durationMs: 1,
        ...(step.model ? { model: step.model } : {}),
      };
    },
  };
}

function lookupTools() {
  const tools = createToolRegistry();
  tools.register({
    name: 'lookup',
    description: 'read-only lookup',
    risk: 'read_only',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ found: true }),
  });
  return tools;
}

let seq = 0;
function makeRuntime(provider, extra = {}) {
  const dir = path.join(tmpRoot, `rt-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  scaffold('helper', dir);
  return createChatSessionRuntime({
    agentName: 'helper',
    cwd: dir,
    stateDir: path.join(dir, 'state'),
    provider,
    model: PRIMARY,
    tools: lookupTools(),
    ...extra,
  });
}

const rowSummary = (usage) => usage.rounds.map((r) => [r.round, r.kind, r.model, r.usdMicros]);

await t('1. single round: usage keeps the served model and the reported cost', async () => {
  const p = scriptedProvider([{ text: 'Done.', usage: u(1000, 200, 50, { model: PRIMARY, usdMicros: 127 }) }]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:one', text: 'hello' });
  assert.equal(p.calls.length, 1);
  assert.deepEqual(r.usage, {
    uncachedInputTokens: 1000,
    cachedInputTokens: 200,
    outputTokens: 50,
    providerTotalTokens: 1250,
    rounds: [{
      round: 0,
      kind: 'loop',
      model: PRIMARY,
      uncachedInputTokens: 1000,
      cachedInputTokens: 200,
      outputTokens: 50,
      providerTotalTokens: 1250,
      usdMicros: 127,
    }],
    usdMicros: 127,
    model: PRIMARY,
  });
  await rt.close();
});

await t('2. multi-round, same model: one row per round, costs add up, token totals unchanged', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(800, 0, 20, { model: PRIMARY, usdMicros: 90 }) },
    { text: 'Found it.', usage: u(900, 700, 40, { model: PRIMARY, usdMicros: 117 }) },
  ]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:two', text: 'look it up' });
  assert.equal(p.calls.length, 2);
  assert.equal(r.usage.uncachedInputTokens, 1700);
  assert.equal(r.usage.cachedInputTokens, 700);
  assert.equal(r.usage.outputTokens, 60);
  assert.equal(r.usage.providerTotalTokens, 2460);
  assert.deepEqual(rowSummary(r.usage), [[0, 'loop', PRIMARY, 90], [1, 'loop', PRIMARY, 117]]);
  assert.deepEqual(r.usage.rounds.map((x) => x.outputTokens), [20, 40]);
  assert.equal(r.usage.usdMicros, 207);
  assert.equal(r.usage.model, PRIMARY);
  assert.equal(r.toolTraces[0].round, r.usage.rounds[0].round, 'tool trace round == usage row round');
  await rt.close();
});

await t('3. multi-round with fallback: each round keeps the model that served it, cost is the exact sum', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(800, 0, 20, { model: PRIMARY, usdMicros: 90 }) },
    { text: 'Found it.', usage: u(900, 700, 40, { model: FALLBACK, usdMicros: 1135 }) },
  ]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:three', text: 'look it up' });
  assert.deepEqual(p.calls.map((c) => c.opts.model), [PRIMARY, PRIMARY], 'both calls requested the primary');
  assert.deepEqual(rowSummary(r.usage), [[0, 'loop', PRIMARY, 90], [1, 'loop', FALLBACK, 1135]]);
  assert.equal(r.usage.usdMicros, 1225);
  assert.equal('model' in r.usage, false, 'mixed models: no single turn model');
  assert.equal(r.usage.uncachedInputTokens, 1700);
  await rt.close();
});

await t('4. budget governor prices each round at the model that served it', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(1_000_000, 0, 0, { model: PRIMARY }) },
    { text: 'Found it.', usage: u(1_000_000, 0, 0, { model: FALLBACK }) },
  ]);
  const rt = makeRuntime(p, {
    budget: {
      pricingByModel: {
        [PRIMARY]: { inputPerM: 1, cachedPerM: 0.1, outputPerM: 5 },
        [FALLBACK]: { inputPerM: 10, cachedPerM: 1, outputPerM: 50 },
      },
    },
  });
  await rt.sendTurn({ conversationId: 'dm:four', text: 'look it up' });
  const snap = rt.budgetGovernor.getSnapshot();
  assert.ok(Math.abs(snap.totalUsd - 11) < 1e-9, `expected $1 (primary round) + $10 (fallback round), got $${snap.totalUsd}`);
  await rt.close();
});

await t('5. provider that reports no cost: usdMicros stays absent, rows carry tokens and the requested model', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(800, 0, 20) },
    { text: 'Found it.', usage: u(900, 700, 40) },
  ]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:five', text: 'look it up' });
  assert.equal('usdMicros' in r.usage, false, 'no reported cost -> no turn cost');
  for (const row of r.usage.rounds) assert.equal('usdMicros' in row, false, 'no reported cost -> no row cost');
  assert.deepEqual(rowSummary(r.usage), [[0, 'loop', PRIMARY, undefined], [1, 'loop', PRIMARY, undefined]]);
  assert.equal(r.usage.model, PRIMARY);
  assert.equal(r.usage.uncachedInputTokens, 1700);
  assert.equal(r.usage.cachedInputTokens, 700);
  assert.equal(r.usage.outputTokens, 60);
  assert.equal(r.usage.providerTotalTokens, 2460);
  await rt.close();
});

await t('6. one round without a cost: no turn usdMicros, the rounds that reported keep theirs', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(800, 0, 20, { model: PRIMARY, usdMicros: 90 }) },
    { text: 'Found it.', usage: u(900, 700, 40, { model: FALLBACK }) },
  ]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:six', text: 'look it up' });
  assert.equal('usdMicros' in r.usage, false, 'a partial sum would under-bill');
  assert.equal(r.usage.rounds[0].usdMicros, 90);
  assert.equal('usdMicros' in r.usage.rounds[1], false);
  assert.equal(r.usage.rounds[1].model, FALLBACK);
  await rt.close();
});

await t('7. a model reported on the result (not in usage) is kept per round', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], model: 'model-beta', usage: u(10, 0, 1) },
    { text: 'ok', model: 'model-beta', usage: u(12, 0, 2) },
  ]);
  const rt = makeRuntime(p);
  const r = await rt.sendTurn({ conversationId: 'dm:seven', text: 'look it up' });
  assert.deepEqual(r.usage.rounds.map((x) => x.model), ['model-beta', 'model-beta']);
  assert.equal(r.usage.model, 'model-beta');
  await rt.close();
});

await t('8. an invalid cost (negative, NaN, Infinity, string, null) counts as not reported', async () => {
  for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY, '12', null]) {
    const p = scriptedProvider([{ text: 'ok', usage: u(10, 0, 1, { model: PRIMARY, usdMicros: bad }) }]);
    const rt = makeRuntime(p);
    const r = await rt.sendTurn({ conversationId: 'dm:eight', text: 'hi' });
    assert.equal('usdMicros' in r.usage, false, `turn cost must be absent for ${String(bad)}`);
    assert.equal('usdMicros' in r.usage.rounds[0], false, `row cost must be absent for ${String(bad)}`);
    await rt.close();
  }
  const p0 = scriptedProvider([{ text: 'ok', usage: u(0, 0, 0, { model: PRIMARY, usdMicros: 0 }) }]);
  const rt0 = makeRuntime(p0);
  const r0 = await rt0.sendTurn({ conversationId: 'dm:eight-zero', text: 'hi' });
  assert.equal(r0.usage.usdMicros, 0, 'a reported zero cost is a cost');
  await rt0.close();
});

await t('9. the forced final synthesis is metered as its own round', async () => {
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(500, 0, 10, { model: PRIMARY, usdMicros: 55 }) },
    { text: 'Summary.', usage: u(600, 0, 30, { model: FALLBACK, usdMicros: 750 }) },
  ]);
  const rt = makeRuntime(p, { maxToolRounds: 1 });
  const r = await rt.sendTurn({ conversationId: 'dm:nine', text: 'look it up' });
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1].opts.tools, undefined, 'second call is the tool-free synthesis');
  assert.deepEqual(rowSummary(r.usage), [[0, 'loop', PRIMARY, 55], [1, 'synthesis', FALLBACK, 750]]);
  assert.equal(r.usage.usdMicros, 805);
  assert.equal(r.usage.uncachedInputTokens, 1100);
  await rt.close();
});

await t('10. the group self-review call is metered as its own round, also when it drops the reply', async () => {
  const p = scriptedProvider([
    { text: 'Ship the small version first.', usage: u(300, 0, 12, { model: PRIMARY, usdMicros: 36 }) },
    { text: '{"decision":"DROP","reason":"generic interjection"}', usage: u(90, 0, 8, { model: PRIMARY, usdMicros: 13 }) },
  ]);
  const rt = makeRuntime(p, { tools: undefined });
  const r = await rt.sendTurn({
    text: 'what should we build next',
    conversationId: 'grp:-100',
    channel: 'telegram',
    isGroup: true,
    sender: { id: 'u2', name: 'Member B', username: 'memb' },
    triggerKind: 'active_latch',
    triggerReason: 'smart_context',
    roomSocialState: { mode: 'uninvited_ambient', msSinceLastBotReply: null, recentHumanMsgsSinceBotReply: 6, recentDistinctHumans: 2 },
    unsolicitedReview: true,
    contextBlocks: ['<recent-group-context>\n- Member A: the market moves fast\n</recent-group-context>'],
  });
  assert.equal(r.noReply, true, 'review dropped the reply');
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1].opts.ephemeral, true, 'second call is the self-review');
  assert.deepEqual(rowSummary(r.usage), [[0, 'loop', PRIMARY, 36], [1, 'review', PRIMARY, 13]]);
  assert.equal(r.usage.usdMicros, 49);
  assert.equal(r.usage.uncachedInputTokens, 390);
  await rt.close();
});

await t('11. ScrollAgentHost.handleTurn passes the per-round breakdown and the exact cost through', async () => {
  const baseDir = path.join(tmpRoot, 'host');
  const agentSrc = path.join(baseDir, 'src');
  fs.mkdirSync(agentSrc, { recursive: true });
  scaffold('hostbot', agentSrc);
  const kp = generatePackSigningKeyPair();
  const packsRoot = path.join(baseDir, 'packs');
  buildAgentPack({
    sourceDir: agentSrc,
    agentName: 'hostbot',
    packId: 'hostbot-pack',
    version: '1.0.0',
    outDir: path.join(packsRoot, 'hostbot-pack', '1.0.0'),
    privateKeyPem: kp.privateKeyPem,
  });
  const registry = createPackRegistry({ packsRootDir: packsRoot, publicKeyPem: kp.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({
    tenantsRootDir: path.join(baseDir, 'tenants'),
    tenantId: 't-usage',
    deploymentId: 'dep-1',
    packRegistry: registry,
    initialPack: { packId: 'hostbot-pack', version: '1.0.0' },
  });
  const p = scriptedProvider([
    { toolCalls: [LOOKUP], usage: u(800, 0, 20, { model: PRIMARY, usdMicros: 90 }) },
    { text: 'Found it.', usage: u(900, 700, 40, { model: FALLBACK, usdMicros: 1135 }) },
  ]);
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider: p, model: PRIMARY });
  host.runtime.tools.register({
    name: 'lookup',
    description: 'read-only lookup',
    risk: 'read_only',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ found: true }),
  });
  const r = await host.handleTurn({ surface: 'web', senderId: 'web_1', text: 'look it up' });
  assert.equal(r.ok, true);
  assert.equal(r.usage.usdMicros, 1225);
  assert.deepEqual(r.usage.rounds.map((x) => x.model), [PRIMARY, FALLBACK]);
  assert.equal(r.usage.uncachedInputTokens, 1700);
  await host.close();
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`\nResult: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
