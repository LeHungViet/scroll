// SCROLL 2.33 — V2: delayed outcomes (§76.1), flat trajectories (§76.2), decision audit
// fields (§76.3).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyAuditDecision,
  createAuditChain,
  scaffold,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createScrollAgentHost,
  createOutcomeLedger,
  normalizeDelayedOutcome,
  buildFlatTrajectory,
  TRAJECTORY_EVENT_MAP,
  verifyAuditChain,
  redactValue,
  isSensitiveKey,
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-out-'));
console.log('SCROLL 2.33 — delayed outcomes, flat trajectories, decision audit');

function readJsonl(f) { return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; }

async function makeHost(plan, hostOpts = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'h-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(dir, 'src'); fs.mkdirSync(src, { recursive: true }); scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(dir, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(dir, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(dir, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const calls = [];
  const provider = { name: 'scripted', model: 'm', ready: true, supportsTools: true, nativeToolManager: false, async generate() { const s = plan[Math.min(calls.length, plan.length - 1)]; calls.push(1); return { text: s.text || '', toolCalls: s.toolCalls || [], usage: { uncachedInputTokens: 100, cachedInputTokens: 0, outputTokens: 10, providerTotalTokens: 110 }, durationMs: 1 }; } };
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider, ...hostOpts });
  host.runtime.tools.register({ name: 'lookup', description: 'read-only lookup', risk: 'read_only', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) });
  return { host, ws };
}

await t('§76.1 an outcome must name what it is about, use known verdicts and actors, and may not carry unknown fields', () => {
  const base = { target: { traceId: 'tr-1' }, verdict: 'fail', actor: { kind: 'customer' } };
  assert.equal(normalizeDelayedOutcome(base).ok, true);
  const unknown = normalizeDelayedOutcome({ ...base, priority: 'high', secretNote: 'x' });
  assert.equal(unknown.error, 'ERR_OUTCOME_FIELDS_UNKNOWN');
  assert.deepEqual(unknown.rejected.sort(), ['priority', 'secretNote']);
  assert.equal(normalizeDelayedOutcome({ ...base, target: {} }).error, 'ERR_OUTCOME_TARGET_REQUIRED');
  assert.equal(normalizeDelayedOutcome({ ...base, target: { traceId: 'bad id' } }).error, 'ERR_OUTCOME_TARGET_INVALID');
  assert.equal(normalizeDelayedOutcome({ ...base, verdict: 'great' }).error, 'ERR_OUTCOME_VERDICT');
  assert.equal(normalizeDelayedOutcome({ ...base, score: 1.5 }).error, 'ERR_OUTCOME_SCORE');
  assert.equal(normalizeDelayedOutcome({ ...base, actor: { kind: 'robot' } }).error, 'ERR_OUTCOME_ACTOR');
  assert.equal(normalizeDelayedOutcome({ ...base, kpi: { name: 'revenue', value: 'lots' } }).error, 'ERR_OUTCOME_KPI');
});

await t('§76.1 outcomes are redacted, deduplicated by idempotencyKey, read back, and tamper-evident', () => {
  const file = path.join(tmp, 'outcomes.jsonl');
  const led = createOutcomeLedger({ filePath: file });
  const ev = { idempotencyKey: 'crm:deal-1:lost', target: { traceId: 'tr-9', jobId: 'job_1' }, verdict: 'fail', score: 0, reason: 'Customer a@b.io (+1 415 555 0199) got a penalty notice', actor: { kind: 'human_reviewer', id: 'rev-1' }, kpi: { name: 'deal_value', value: -1200 } };
  const r1 = led.record(ev);
  assert.equal(r1.ok, true);
  assert.equal(r1.deduplicated, false);
  assert.doesNotMatch(r1.outcome.reason, /a@b\.io|415 555/);
  assert.match(r1.outcome.outcomeId, /^out_[0-9a-f]{16}$/);
  const r2 = led.record(ev);
  assert.equal(r2.deduplicated, true);
  assert.equal(r2.outcome.outcomeId, r1.outcome.outcomeId);
  assert.equal(readJsonl(file).length, 1, 'one row on disk');
  const again = createOutcomeLedger({ filePath: file });
  assert.equal(again.record(ev).deduplicated, true, 'idempotency survives a new process');
  assert.equal(again.list({ jobId: 'job_1' }).length, 1);
  assert.equal(again.list({ verdict: 'success' }).length, 0);
  assert.equal(verifyAuditChain(file).ok, true);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines[0] = lines[0].replace('"fail"', '"success"');
  fs.writeFileSync(file, lines.join('\n'));
  assert.equal(verifyAuditChain(file).ok, false, 'editing a stored outcome breaks the chain');
});

await t('§76.2/§76.3 a host turn, its tool call, the policy decision and a late outcome form one ordered trajectory', async () => {
  const { host, ws } = await makeHost([{ toolCalls: [{ id: 'c1', name: 'lookup', arguments: {} }] }, { text: 'done' }], { agentId: 'helper' });
  try {
    const r = await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'look it up', traceId: 'trace-flat-1' });
    assert.equal(r.ok, true);
    const later = new Date(Date.now() + 3 * 86400_000).toISOString();
    const rec = host.recordOutcome({ target: { traceId: 'trace-flat-1' }, verdict: 'edited', score: 0.4, reason: 'owner rewrote the reply', actor: { kind: 'owner' }, observedAt: later });
    assert.equal(rec.ok, true);
    assert.equal(rec.outcome.agentId, 'helper');
    assert.equal(rec.outcome.deploymentId, 'd1');
    const traj = host.getTrajectory('trace-flat-1');
    assert.equal(traj.ok, true);
    assert.equal(traj.schema, 'scroll-trajectory/v1');
    const kinds = traj.steps.map((s) => s.kind);
    const order = ['turn_start', 'model_call', 'tool_call', 'model_call', 'turn_end', 'outcome'];
    let j = 0;
    for (const k of kinds) if (k === order[j]) j++;
    assert.equal(j, order.length, `expected ${order.join(' → ')} in order, got ${kinds.join(', ')}`);
    assert.equal(kinds.at(-1), 'outcome', 'the outcome three days later is last');
    assert.deepEqual(traj.steps.map((s) => s.stepIndex), traj.steps.map((_, i) => i));
    assert.ok(kinds.includes('policy_decision') && kinds.includes('host_turn'));
    assert.equal(traj.summary.toolCalls, 1);
    assert.equal(traj.summary.modelCalls, 2);
    assert.deepEqual(traj.summary.outcomes, [{ verdict: 'edited', score: 0.4 }]);
    assert.ok(traj.summary.durationMs >= 3 * 86400_000 - 1000);
    const audit = readJsonl(path.join(ws.getPaths().runtimeDir, 'audit.jsonl')).filter((a) => a.traceId === 'trace-flat-1' && a.kind === 'tool_call');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].agentId, 'helper');
    assert.equal(audit[0].actingFor.channelScope, 'dm');
    assert.ok(audit[0].actingFor.principalId);
    assert.equal(audit[0].verdict, 'allowed');
    assert.ok(audit[0].policyRef.ruleId);
    assert.equal(verifyAuditChain(path.join(ws.getPaths().runtimeDir, 'audit.jsonl')).ok, true);
    const exported = host.exportTelemetry({});
    assert.equal(exported.outcomes.length, 1);
    assert.equal(host.getTrajectory('bad id').error, 'ERR_TRACE_ID_INVALID');
  } finally { await host.close(); }
});

await t('§76.3 refused calls are audited as blocked, with the rule that refused them', async () => {
  const { host, ws } = await makeHost([{ toolCalls: [{ id: 'c1', name: 'lookup', arguments: {} }] }, { text: 'after' }], { hostGroupDefinitions: [{ id: 'lookups', tools: ['lookup'] }] });
  try {
    host.setToolPolicy({ disabledGroups: ['lookups'] });
    await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'look', traceId: 'trace-deny' });
    const rows = readJsonl(path.join(ws.getPaths().runtimeDir, 'audit.jsonl')).filter((a) => a.traceId === 'trace-deny');
    assert.equal(rows[0].verdict, 'blocked');
    assert.equal(rows[0].policyRef.ruleId, 'tool_gate.tool_group_disabled');
  } finally { await host.close(); }
});

await t('§76.2 buildFlatTrajectory is pure and deterministic; unknown events still appear; detail is redacted', () => {
  const events = [
    { ts: '2026-01-01T00:00:01.000Z', type: 'turn.start', traceId: 'x' },
    { ts: '2026-01-01T00:00:02.000Z', type: 'custom.thing', traceId: 'x', note: 'mail a@b.io' },
    { ts: '2026-01-01T00:00:02.000Z', type: 'tool.call', traceId: 'x', tool: 'lookup', ok: false, tier: 'read_only', apiKey: 'sk-ant-ABCDEFGHIJKLMNOPQRST' },
    { ts: '2026-01-01T00:00:03.000Z', type: 'turn.start', traceId: 'other' },
  ];
  const a = buildFlatTrajectory({ traceId: 'x', events });
  const b = buildFlatTrajectory({ traceId: 'x', events: [...events] });
  assert.deepEqual(a, b);
  assert.deepEqual(a.steps.map((s) => s.kind), ['turn_start', 'event', 'tool_call']);
  assert.equal(a.steps[2].ok, false);
  assert.equal(a.steps[2].riskTier, 'read_only');
  assert.doesNotMatch(JSON.stringify(a), /a@b\.io|sk-ant-/);
  assert.equal(TRAJECTORY_EVENT_MAP['tool.call'].otel, 'execute_tool');
  assert.throws(() => buildFlatTrajectory({}), /ERR_TRAJECTORY_TRACE_ID_REQUIRED/);
  const shuffled = buildFlatTrajectory({
    traceId: 'y',
    events: [
      { ts: '2026-01-01T00:00:09.000Z', type: 'turn.complete', traceId: 'y' },
      { ts: '2026-01-01T00:00:01.000Z', type: 'turn.start', traceId: 'y' },
    ],
    outcomes: [{ target: { traceId: 'y' }, verdict: 'fail', observedAt: '2026-01-01T00:00:05.000Z', recordedAt: '2026-01-02T00:00:00.000Z', outcomeId: 'out_1' }],
    hostRows: [{ ts: '2026-01-01T00:00:08.000Z', kind: 'turn', traceId: 'y', durationMs: 7000 }],
  });
  assert.deepEqual(shuffled.steps.map((s) => s.kind), ['turn_start', 'outcome', 'host_turn', 'turn_end'], 'steps follow time, not input order');
});

await t('§41.1 strict key matching masks secrets without masking counters', () => {
  assert.equal(isSensitiveKey('passRate'), false);
  assert.equal(isSensitiveKey('outputTokens'), false);
  assert.equal(isSensitiveKey('apiKey'), true);
  assert.equal(isSensitiveKey('bot_token'), true);
  assert.deepEqual(redactValue({ passRate: 0.9, outputTokens: 12, accessToken: 'abc' }), { passRate: 0.9, outputTokens: 12, accessToken: '[REDACTED]' });
});

await t('§76 review: nested unknown fields are refused; stored outcomes are not re-redacted; in-lock dedupe returns the stored row', () => {
  const r = normalizeDelayedOutcome({ target: { traceId: 't', secretNote: 'x' }, verdict: 'fail', actor: { kind: 'owner', role: 'cfo' }, kpi: { name: 'k', value: 1, unit: 'usd' } });
  assert.equal(r.error, 'ERR_OUTCOME_FIELDS_UNKNOWN');
  assert.deepEqual(r.rejected.sort(), ['actor.role', 'kpi.unit', 'target.secretNote']);
  const file = path.join(tmp, 'o2.jsonl');
  const led = createOutcomeLedger({ filePath: file });
  const out = led.record({ target: { traceId: 't2' }, verdict: 'success', actor: { kind: 'system' }, evidenceRef: { outputTokens: 5, passRate: 0.9, tokenHash: 'h1' } });
  assert.deepEqual(readJsonl(file)[0].outcome.evidenceRef, { outputTokens: 5, passRate: 0.9, tokenHash: 'h1' }, 'values are not masked by a second, legacy redaction pass');
  assert.equal(out.outcome.evidenceRef.outputTokens, 5);
  const chainFile = path.join(tmp, 'c.jsonl');
  const chain = createAuditChain({ filePath: chainFile });
  chain.append({ kind: 'x', key: 'k1' });
  const dup = chain.append({ kind: 'x', key: 'k1' }, { dedupe: (row) => row.key === 'k1' });
  assert.equal(dup.duplicate, true);
  assert.equal(readJsonl(chainFile).length, 1, 'the duplicate was not appended');
  assert.equal(verifyAuditChain(chainFile).ok, true);
});

await t('§76.2 review: model-call steps carry their tokens; blocked audit rows count as denied', async () => {
  const { host } = await makeHost([{ toolCalls: [{ id: 'c1', name: 'lookup', arguments: {} }] }, { text: 'done' }]);
  try {
    await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'go', traceId: 'tok-1' });
    const tr = host.getTrajectory('tok-1');
    const calls = tr.steps.filter((s) => s.kind === 'model_call');
    assert.ok(calls.length >= 1 && calls.every((s) => Number(s.tokens) > 0), JSON.stringify(calls.map((s) => s.tokens)));
    assert.equal(tr.summary.tokens, calls.reduce((a, s) => a + s.tokens, 0));
  } finally { await host.close(); }
  const pure = buildFlatTrajectory({ traceId: 'b', audit: [{ ts: '2026-01-01T00:00:00Z', traceId: 'b', kind: 'budget_halt', reason: 'budget_daily_usd_exceeded', verdict: 'blocked' }] });
  assert.equal(pure.steps[0].ok, false);
  assert.equal(pure.summary.denied, 1);
});

await t('§76.3 review: classifyAuditDecision maps every decision to a verdict and the deciding mechanism', () => {
  const c = (row) => classifyAuditDecision(row);
  assert.deepEqual(c({ kind: 'tool_call', decision: 'await', tier: 'external_comm', ok: false }), { verdict: 'approval_required', ruleId: 'tool_policy.approval.external_comm' });
  assert.deepEqual(c({ kind: 'tool_call', decision: 'allow', tier: 'read_only', ok: true }), { verdict: 'allowed', ruleId: 'tool_policy.allow.read_only' });
  assert.deepEqual(c({ kind: 'tool_call', decision: 'deny', reason: 'agent_halted', ok: false }), { verdict: 'halted', ruleId: 'tool_gate.agent_halted' });
  assert.deepEqual(c({ kind: 'tool_call', decision: 'deny', reason: 'tool_group_disabled', ok: false }), { verdict: 'blocked', ruleId: 'tool_gate.tool_group_disabled' });
  assert.deepEqual(c({ kind: 'tool_call', decision: 'deny', reason: 'external_boundary', ok: false }), { verdict: 'blocked', ruleId: 'tool_policy.deny.external_boundary' });
  assert.deepEqual(c({ kind: 'budget_halt', reason: 'budget_window_usd_exceeded' }), { verdict: 'blocked', ruleId: 'budget.budget_window_usd_exceeded' });
  assert.deepEqual(c({ kind: 'circuit_breaker', reason: 'circuit_breaker_cross_turn_loop' }), { verdict: 'blocked', ruleId: 'breaker.circuit_breaker_cross_turn_loop' });
  assert.deepEqual(c({ kind: 'hook_deny', reason: 'x' }), { verdict: 'blocked', ruleId: 'hook.beforeTool' });
});

console.log(`\nv2.33 outcomes & trajectory: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
