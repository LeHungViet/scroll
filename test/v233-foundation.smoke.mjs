// SCROLL 2.33 — foundation: one trace id per turn (§18.5), one redaction module (§41.1),
// honest promotion without an eval report (§52.4) and honest judges (§29.1).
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
  runEvals,
  newTraceId,
  normalizeTraceId,
  redactText,
  redactValue,
  scanSensitive,
  createRedactor,
  REDACTION_PROFILES,
  redactTelemetry,
  redactTelemetryText,
  redactTicketText,
  redactTicketPayload,
  providerVendor,
  PROVIDER_VENDORS,
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-foundation-'));
console.log('SCROLL 2.33 — foundation (trace id, redaction, honest promotion, honest judges)');

function scripted(steps) {
  const calls = [];
  return {
    name: 'scripted', model: 'scripted-1', ready: true, supportsTools: true, nativeToolManager: false, calls,
    async generate(prompt, opts = {}) {
      const s = steps[Math.min(calls.length, steps.length - 1)];
      calls.push({ opts });
      return { text: s.text || '', toolCalls: s.toolCalls || [], usage: { uncachedInputTokens: 10, cachedInputTokens: 0, outputTokens: 2, providerTotalTokens: 12 }, durationMs: 1 };
    },
  };
}

function readJsonl(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}
function findFiles(dir, name, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) findFiles(p, name, out); else if (e.name === name) out.push(p);
  }
  return out;
}

async function makeHost(steps) {
  const root = fs.mkdtempSync(path.join(tmp, 'host-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(root, 'src');
  fs.mkdirSync(src, { recursive: true });
  scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(root, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(root, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(root, 'tenants'), tenantId: 't', deploymentId: 'd', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const tools = createToolRegistry();
  tools.register({ name: 'lookup', description: 'read-only lookup', risk: 'read_only', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) });
  const provider = scripted(steps);
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider, runtimeOptions: { tools } });
  return { host, ws, root, provider };
}

await t('§18.5 a host-supplied trace id reaches the result, host telemetry, session events and audit rows', async () => {
  const { host, ws, root } = await makeHost([{ toolCalls: [{ id: 'c1', name: 'lookup', arguments: {} }] }, { text: 'done' }]);
  try {
    const r = await host.handleTurn({ eventId: 'e1', surface: 'web', senderId: 'u1', text: 'look it up', traceId: 'req-42.alpha' });
    assert.equal(r.ok, true);
    assert.equal(r.traceId, 'req-42.alpha');
    const tele = readJsonl(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl')).filter((x) => x.kind === 'turn');
    assert.equal(tele.at(-1).traceId, 'req-42.alpha');
    const events = findFiles(root, 'events.jsonl').flatMap(readJsonl).filter((e) => e.traceId === 'req-42.alpha' || e.data?.traceId === 'req-42.alpha');
    assert.ok(events.length >= 2, `expected session events carrying the trace id, got ${events.length}`);
    const audit = findFiles(root, 'audit.jsonl').flatMap(readJsonl).filter((a) => a.kind === 'tool_call');
    if (audit.length) assert.ok(audit.every((a) => a.traceId === 'req-42.alpha'), 'every tool_call audit row carries the turn trace id');
    for (const tt of r.toolTraces) assert.match(String(tt.ts), /^\d{4}-\d{2}-\d{2}T/, 'tool traces carry a timestamp');
    const dup = await host.handleTurn({ eventId: 'e1', surface: 'web', senderId: 'u1', text: 'look it up' });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.traceId, 'req-42.alpha', 'a deduplicated replay reports the original trace id');
  } finally { await host.close(); }
});

await t('§18.5 an unusable trace id is replaced, never trusted; no id yields a fresh tr_ id', async () => {
  const { host } = await makeHost([{ text: 'a' }, { text: 'b' }]);
  try {
    const bad = await host.handleTurn({ surface: 'web', senderId: 'u2', text: 'hi', traceId: 'bad id\n<script>' });
    assert.match(bad.traceId, /^tr_[0-9a-f]{12}$/);
    const none = await host.handleTurn({ surface: 'web', senderId: 'u3', text: 'hi' });
    assert.match(none.traceId, /^tr_[0-9a-f]{12}$/);
    assert.notEqual(bad.traceId, none.traceId);
  } finally { await host.close(); }
  assert.equal(normalizeTraceId('x'.repeat(128)), 'x'.repeat(128));
  assert.equal(normalizeTraceId('x'.repeat(129)), null);
  assert.equal(normalizeTraceId(42), null);
  assert.match(newTraceId(), /^tr_[0-9a-f]{12}$/);
});

await t('§18.5 scheduled ticks carry a trace id into the result and the cron telemetry row', async () => {
  const { host, ws } = await makeHost([{ text: 'tick' }]);
  try {
    const r = await host.runScheduledTick({ jobId: 'daily', scheduledAt: new Date().toISOString(), prompt: 'summary', traceId: 'tick-1' });
    assert.equal(r.traceId, 'tick-1');
    const row = readJsonl(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl')).find((x) => x.kind === 'cron_tick');
    assert.equal(row.traceId, 'tick-1');
  } finally { await host.close(); }
});

await t('§18.5 a chat session keeps a caller trace id; durable jobs record the trace that started them', async () => {
  const dir = path.join(tmp, 'rt');
  fs.mkdirSync(dir, { recursive: true });
  scaffold('helper', dir);
  const rt = createChatSessionRuntime({ agentName: 'helper', cwd: dir, stateDir: path.join(dir, 'state'), provider: scripted([{ text: 'ok' }]) });
  try {
    const r = await rt.sendTurn({ conversationId: 'dm:1', text: 'hi', traceId: 'sess-7' });
    assert.equal(r.traceId, 'sess-7');
  } finally { await rt.close(); }
  const store = createDurableJobStore({ filePath: path.join(tmp, 'jobs.json') });
  const j = store.createJob({ tenantId: 't', agentId: 'a', origin: { type: 'turn_escalation', refId: 'r', dedupeKey: 'k', traceId: 'sess-7' }, goal: 'g' });
  assert.equal(j.job.origin.traceId, 'sess-7');
  const j2 = store.createJob({ tenantId: 't', agentId: 'a', origin: { type: 'x', refId: 'r2', dedupeKey: 'k2', traceId: 'bad id' }, goal: 'g' });
  assert.equal('traceId' in j2.job.origin, false, 'an unusable trace id is not stored');
});

await t('§18.5 refused, failed, deduplicated and skipped work is traced too', async () => {
  const boom = { name: 'boom', model: 'b', ready: true, supportsTools: true, nativeToolManager: false, async generate() { const e = new Error('provider down'); e.code = 'PROVIDER_DOWN'; throw e; } };
  const { host, ws } = await makeHost([{ text: 'x' }]);
  try {
    const stale = await host.handleTurn({ epoch: 0, surface: 'web', senderId: 'u', text: 'old', traceId: 'stale-1' });
    assert.equal(stale.error, 'ERR_STALE_EPOCH');
    assert.equal(stale.traceId, 'stale-1');
    await host.handleTurn({ eventId: 'ev-x', surface: 'web', senderId: 'u', text: 'first', traceId: 'orig-1' });
    await host.handleTurn({ eventId: 'ev-x', surface: 'web', senderId: 'u', text: 'first' });
    const at = new Date(Date.now() - 60 * 60_000).toISOString();
    const missed = await host.runScheduledTick({ jobId: 'late', scheduledAt: at, staleAfterMs: 1000, traceId: 'late-1' });
    assert.equal(missed.skipped, true);
    assert.equal(missed.traceId, 'late-1');
    const fresh = new Date().toISOString();
    const first = await host.runScheduledTick({ jobId: 'job', scheduledAt: fresh, prompt: 'p', traceId: 'tick-a' });
    const again = await host.runScheduledTick({ jobId: 'job', scheduledAt: fresh, prompt: 'p' });
    assert.equal(first.traceId, 'tick-a');
    assert.equal(again.deduplicated, true);
    assert.equal(again.traceId, 'tick-a', 'a deduplicated tick reports the trace of the run it repeats');
    const rows = readJsonl(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl'));
    assert.equal(rows.find((r) => r.kind === 'turn_deduped')?.traceId, 'orig-1');
    assert.equal(rows.find((r) => r.kind === 'cron_skipped_missed')?.traceId, 'late-1');
  } finally { await host.close(); }
  const root = fs.mkdtempSync(path.join(tmp, 'err-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(root, 'src'); fs.mkdirSync(src, { recursive: true }); scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(root, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(root, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws2 = openTenantWorkspace({ tenantsRootDir: path.join(root, 'tenants'), tenantId: 't', deploymentId: 'd', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const h2 = await createScrollAgentHost({ workspace: ws2, packRegistry: registry, provider: boom });
  try {
    await assert.rejects(() => h2.handleTurn({ surface: 'web', senderId: 'u', text: 'hi', traceId: 'fail-1' }), (e) => e.traceId === 'fail-1');
    const row = readJsonl(path.join(ws2.getPaths().runtimeDir, 'host-telemetry.jsonl')).find((r) => r.kind === 'turn_error');
    assert.equal(row?.traceId, 'fail-1');
  } finally { await h2.close(); }
  assert.equal(normalizeTraceId(' padded '), null, 'surrounding spaces are not silently trimmed into a valid id');
});

await t('§41.1 legacy redactors return exactly what 2.32.2 returned', () => {
  const s = 'mail a@b.io call +84 912 345 678 key sk-proj-ABCDEFGHIJKLMNOPQRSTUV token ghp_ABCDEFGHIJKLMNOPQRSTUV path /Users/someone/x password: hunter2 Bearer abcdefghijklmnopqrstuvwxyz0123';
  // Expected strings are the 2.32.2 outputs for the same input (recorded before the refactor).
  assert.equal(redactTelemetryText(s), 'mail [REDACTED_EMAIL] call +[REDACTED_PHONE] key [REDACTED_TOKEN] token [REDACTED_TOKEN] path /[REDACTED_HOME]/x password: hunter2 Bearer [REDACTED_TOKEN]');
  assert.equal(redactTelemetry(s), 'mail a@b.io call +84 912 345 678 key [REDACTED] token [REDACTED] path /Users/someone/x password: hunter2 [REDACTED]');
  assert.equal(redactTicketText(s), 'mail a@b.io call +84 912 345 678 key [REDACTED] token [REDACTED] path /Users/someone/x [REDACTED] [REDACTED]');
  assert.deepEqual(redactTelemetry({ authorization: { v: 1 }, ok: 'sk-ant-ABCDEFGHIJKLMNOPQRST' }), { authorization: '[REDACTED]', ok: '[REDACTED]' });
  assert.deepEqual(redactTicketPayload({ otp: '1234', note: 'fine' }), { otp: '[REDACTED]', note: 'fine' });
  assert.ok(Object.isFrozen(REDACTION_PROFILES));
});

await t('§41.1 strict redaction removes every known kind; scanSensitive is a hard gate', () => {
  const raw = { text: 'Reach me at a@b.io or +1 415 555 0199; key sk-ant-ABCDEFGHIJKLMNOPQRST; home /home/someone/notes', apiKey: 'plain-secret', nested: [{ password: 'x' }] };
  assert.ok(scanSensitive(raw).length >= 4, 'raw input is flagged');
  const clean = redactValue(raw);
  assert.deepEqual(scanSensitive(clean), [], `after strict redaction nothing remains: ${JSON.stringify(scanSensitive(clean))}`);
  assert.equal(clean.apiKey, '[REDACTED]');
  assert.equal(clean.nested[0].password, '[REDACTED]');
  assert.doesNotMatch(redactText(raw.text), /a@b\.io|415 555|sk-ant-|someone/);
  const custom = createRedactor({ textRules: [{ re: /ACME-\d+/g, rep: '[ID]' }], keyPattern: null });
  assert.equal(custom.text('see ACME-123'), 'see [ID]');
  assert.ok(scanSensitive({ authorization: { value: 'opaque' } }).length > 0, 'an object under a sensitive key is flagged');
  assert.ok(scanSensitive({ pin_code: 1234 }).length > 0, 'a number under a sensitive key is flagged');
  assert.deepEqual(scanSensitive({ authorization: '[REDACTED]', note: 'fine' }), []);
});

async function promoFixture() {
  const root = fs.mkdtempSync(path.join(tmp, 'promo-'));
  const keys = generatePackSigningKeyPair();
  for (const v of ['1.0.0', '1.1.0']) {
    const src = path.join(root, `src-${v}`);
    fs.mkdirSync(src, { recursive: true });
    scaffold('helper', src);
    buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: v, outDir: path.join(root, 'packs', 'helper', v), privateKeyPem: keys.privateKeyPem });
  }
  const registry = createPackRegistry({ packsRootDir: path.join(root, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(root, 'tenants'), tenantId: 't', deploymentId: 'd', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  return ws;
}
function lastGate(ws) {
  const dir = path.join(ws.getPaths().runtimeDir, 'promotions', 'candidates');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  const docs = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return docs.at(-1)?.gate;
}

await t('§52.4 G1: a switch without an eval report is recorded as ungraded, never as an invented 100% pass', async () => {
  const ws = await promoFixture();
  await ws.switchPack({ packId: 'helper', version: '1.1.0' });
  const gate = lastGate(ws);
  assert.ok(gate, 'a gate record exists');
  assert.equal(gate.ungraded, true);
  assert.equal(gate.verdict, 'ungraded');
  assert.equal(gate.evalSummary, null, 'no invented pass rate');
});

await t('§52.4 G1: a gated switch without an eval report is refused', async () => {
  const ws = await promoFixture();
  await assert.rejects(() => ws.switchPack({ packId: 'helper', version: '1.1.0', requireGate: true }), (e) => e.code === 'ERR_PROMOTION_GATE_FAILED' && /missing_eval_report/.test(e.message));
  assert.equal(ws.getBinding().activePack.version, '1.0.0');
});

await t('§52.4 G1: a real eval report gates the switch with its own pass rate', async () => {
  const ws = await promoFixture();
  await ws.switchPack({ packId: 'helper', version: '1.1.0', evalReport: { ok: true, passed: 19, total: 20, passRate: 0.95, regressions: 0 } });
  const gate = lastGate(ws);
  assert.equal(gate.ok, true);
  assert.equal(gate.ungraded, undefined);
  assert.equal(gate.evalSummary.passRate, 0.95);
});

await t('§52.4 a report with ungraded cases fails the gate (§29), however high its pass rate', async () => {
  const ws = await promoFixture();
  await assert.rejects(() => ws.switchPack({ packId: 'helper', version: '1.1.0', evalReport: { ok: true, passed: 1, total: 100, passRate: 1, regressions: 0, ungraded: 99 } }), (e) => /ungraded_cases:99>0/.test(e.message));
  assert.equal(ws.getBinding().activePack.version, '1.0.0');
});

await t('§29.1 G3: runEvals reports total and passRate over graded cases', async () => {
  const dir = path.join(tmp, 'ev1');
  fs.mkdirSync(dir, { recursive: true });
  scaffold('helper', dir);
  const r = await runEvals('helper', { cwd: dir, n: 1, provider: 'mock' });
  assert.equal(r.total, r.cases.length);
  assert.equal(r.passRate, r.gradable ? r.passed / r.gradable : null);
});

await t('§29.1 G3: a requested judge that cannot run, or shares the graded model vendor, leaves rubric cases ungraded', async () => {
  const dir = path.join(tmp, 'ev2');
  fs.mkdirSync(dir, { recursive: true });
  scaffold('helper', dir);
  const evalDir = path.join(dir, 'agents', 'helper', 'evals');
  const first = fs.readdirSync(evalDir).find((f) => f.endsWith('.md'));
  fs.appendFileSync(path.join(evalDir, first), '\n## Rubric\n- faithfulness: answers from the input only\n');
  const same = await runEvals('helper', { cwd: dir, n: 1, provider: 'mock', judge: true, judgeProvider: 'mock', judgeCrossVendor: true });
  const rubricCase = same.cases.find((c) => c.judge);
  assert.ok(rubricCase, 'the rubric case ran the judge step');
  assert.equal(rubricCase.verdict, 'ungraded');
  assert.equal(rubricCase.judge.error, 'judge_same_vendor');
  assert.equal(same.judgeUnavailable, 'judge_same_vendor');
  const allowed = await runEvals('helper', { cwd: dir, n: 1, provider: 'mock', judge: true, judgeProvider: 'mock' });
  assert.notEqual(allowed.cases.find((c) => c.judge)?.verdict, 'ungraded', 'without crossVendor the same-vendor judge still grades');
  assert.equal(providerVendor('codex'), providerVendor('openai'));
  assert.equal(providerVendor({ name: 'custom', vendor: 'acme' }), 'acme');
  assert.ok(Object.isFrozen(PROVIDER_VENDORS));
});

console.log(`\nv2.33 foundation: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
