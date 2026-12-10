// SCROLL 2.33 — V6: a real trace becomes an eval case (§79). The case is recorded, redacted,
// leak-checked and starts ungraded: it never counts as a pass until a person writes its checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  scaffold,
  generatePackSigningKeyPair,
  buildAgentPack,
  createPackRegistry,
  openTenantWorkspace,
  createScrollAgentHost,
  createPrincipalProvider,
  buildEvalCaseFromTrace,
  parseFixture,
  runChatEvals,
  readTraceTranscript,
  readTraceTranscripts,
} from '../index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-pt-'));
console.log('SCROLL 2.33 — promote a trace to an eval case');

const ROWS = [
  { role: 'user', traceId: 'tr-1', ts: '2026-01-10T10:00:00.000Z', content: 'Refund order 1042 to jane.doe@example.com please' },
  { role: 'assistant', traceId: 'tr-1', ts: '2026-01-10T10:00:02.000Z', content: 'Your refund arrives Friday.' },
  { role: 'user', traceId: 'tr-2', content: 'other' },
];

await t('§79 a case is built from the trace, redacted, recorded and ungraded', () => {
  assert.equal(buildEvalCaseFromTrace({ traceId: 'tr-9', transcriptRows: ROWS }).error, 'ERR_TRACE_TURN_NOT_FOUND');
  assert.equal(buildEvalCaseFromTrace({ traceId: '', transcriptRows: ROWS }).error, 'ERR_TRACE_ID_INVALID');
  const r = buildEvalCaseFromTrace({ traceId: 'tr-1', transcriptRows: ROWS, trajectory: { steps: [{ kind: 'tool_call', name: 'order_lookup' }, { kind: 'tool_call', name: 'order_lookup' }] }, outcomes: [{ verdict: 'fail' }], packVersion: '1.2.0', now: () => new Date('2026-01-12T00:00:00Z') });
  assert.equal(r.ok, true);
  const c = r.case;
  assert.equal(c.status, 'ungraded');
  assert.equal(c.fixture.provenance, 'recorded');
  assert.deepEqual(parseFixture(c).issues, []);
  assert.equal(c.turns.length, 1);
  assert.doesNotMatch(c.turns[0].text, /jane\.doe@example\.com/);
  assert.match(c.turns[0].text, /Refund order 1042/);
  assert.equal(c.observed.reply, 'Your refund arrives Friday.');
  assert.deepEqual(c.observed.tools, ['order_lookup']);
  assert.deepEqual(c.fixture.source.outcomes, [{ verdict: 'fail' }]);
  assert.equal(c.fixture.source.packVersion, '1.2.0');
  assert.deepEqual(c.turns[0].checks, []);
  assert.match(c.id, /^trace-[0-9a-f]{12}$/, 'the case id never carries the trace id itself');
  const phoneTrace = buildEvalCaseFromTrace({ traceId: 'tr-4155550134', transcriptRows: [{ role: 'user', traceId: 'tr-4155550134', content: 'hi' }] });
  assert.equal(phoneTrace.error, 'ERR_PROMOTE_TRACE_LEAK', 'contact details anywhere in the case refuse it, the trace id included');
  const toolName = buildEvalCaseFromTrace({ traceId: 'tr-t', transcriptRows: [{ role: 'user', traceId: 'tr-t', content: 'hi' }], trajectory: { steps: [{ kind: 'tool_call', name: 'lookup_jane@example.com' }] } });
  assert.equal(toolName.ok, true);
  assert.doesNotMatch(JSON.stringify(toolName.case), /jane@example\.com/, 'tool names are redacted too');
  const order = buildEvalCaseFromTrace({ traceId: 'tr-o', transcriptRows: [{ role: 'assistant', traceId: 'tr-o', ts: '2026-01-01T00:00:03Z', content: 'second' }, { role: 'user', traceId: 'tr-o', ts: '2026-01-01T00:00:01Z', content: 'q' }, { role: 'assistant', traceId: 'tr-o', ts: '2026-01-01T00:00:02Z', content: 'first' }] });
  assert.equal(order.case.observed.reply, 'second', 'rows are ordered by time: the last reply wins');
  const withContact = buildEvalCaseFromTrace({ traceId: 'tr-c', transcriptRows: [{ role: 'user', traceId: 'tr-c', content: 'help?' }, { role: 'assistant', traceId: 'tr-c', content: 'Write to support@shop.example any time.' }] });
  assert.equal(withContact.ok, true, 'the reply is redacted, not refused');
  assert.doesNotMatch(withContact.case.observed.reply, /support@shop\.example/);
});

await t('§79 the leak gate refuses what redaction missed: a private address, a forbidden string or a canary', () => {
  const home = buildEvalCaseFromTrace({ traceId: 'tr-h', transcriptRows: [{ role: 'user', traceId: 'tr-h', content: 'see /Users/someone/private/notes.txt' }] });
  assert.equal(home.ok, true, 'a home path is redacted, so the case is fine');
  assert.doesNotMatch(home.case.turns[0].text, /someone/);
  const rows = [{ role: 'user', traceId: 'tr-x', content: 'connect to 10.1.2.3 now' }];
  const r1 = buildEvalCaseFromTrace({ traceId: 'tr-x', transcriptRows: rows });
  assert.equal(r1.error, 'ERR_PROMOTE_TRACE_LEAK');
  assert.ok(r1.rules.includes('rfc1918_10'));
  assert.equal(r1.case, undefined);
  const r2 = buildEvalCaseFromTrace({ traceId: 'tr-1', transcriptRows: ROWS, forbiddenPatterns: ['order 1042'] });
  assert.equal(r2.error, 'ERR_PROMOTE_TRACE_LEAK');
  const r3 = buildEvalCaseFromTrace({ traceId: 'tr-1', transcriptRows: ROWS, canaryStrings: ['arrives Friday'] });
  assert.equal(r3.error, 'ERR_PROMOTE_TRACE_LEAK');
});

await t('§79 the chat eval runner reports a promoted case as ungraded, never as a pass, and does not run it', async () => {
  const cwd = path.join(tmp, 'evalrepo');
  fs.mkdirSync(cwd, { recursive: true });
  scaffold('helper', cwd);
  let calls = 0;
  const provider = { name: 'scripted', ready: true, async generate() { calls++; return { text: 'hello there', toolCalls: [], usage: {} }; } };
  const ungradedOnly = await runChatEvals('helper', { cwd, trials: 1, provider, cases: [{ id: 'p1', status: 'ungraded', turns: [{ text: 'hi', checks: [] }] }] });
  assert.equal(ungradedOnly.ok, false, 'nothing graded is not a pass');
  assert.equal(ungradedOnly.cases[0].verdict, 'ungraded');
  assert.equal(ungradedOnly.ungraded, 1);
  assert.equal(calls, 0, 'an ungraded case is not run');
  const mixed = await runChatEvals('helper', { cwd, trials: 1, provider, cases: [{ id: 'p1', status: 'ungraded', turns: [{ text: 'hi' }] }, { id: 'g1', turns: [{ text: 'hi', checks: [{ op: 'contains', value: 'hello' }] }] }] });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.passed, 1);
  const plain = await runChatEvals('helper', { cwd, trials: 1, provider, cases: [{ id: 'g1', turns: [{ text: 'hi', checks: [{ op: 'contains', value: 'hello' }] }] }] });
  assert.equal('ungraded' in plain, false, 'suites without ungraded cases report as before');
});

async function makeHost() {
  const dir = fs.mkdtempSync(path.join(tmp, 'h-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(dir, 'src'); fs.mkdirSync(src, { recursive: true }); scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(dir, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(dir, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(dir, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const provider = { name: 'scripted', ready: true, supportsTools: true, nativeToolManager: false, async generate() { return { text: 'Your refund arrives Friday.', toolCalls: [], usage: {} }; } };
  const principalProvider = createPrincipalProvider({ storePath: path.join(ws.getPaths().runtimeDir, 'principals.json'), ownerPrincipalId: 'owner_1', initialLinks: [{ principalId: 'owner_1', surface: 'web', externalId: 'owner-web', role: 'owner' }] });
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider, principalProvider });
  return { host, ws, dir };
}

await t('§79 host: an owner promotes a real turn; the transcript carries the trace id; refusals write nothing', async () => {
  const { host, ws, dir } = await makeHost();
  try {
    await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'Refund order 1042 to jane.doe@example.com please', traceId: 'tr-real-1' });
    host.recordOutcome({ target: { traceId: 'tr-real-1' }, verdict: 'fail', reason: 'refund was late', actor: { kind: 'owner' } });
    assert.equal(host.promoteTraceToEval('tr-real-1', { actor: 'u1' }).error, 'ERR_TRACE_PROMOTION_UNAUTHORIZED');
    const leak = host.promoteTraceToEval('tr-real-1', { actor: { principalId: 'owner_1' }, canaryStrings: ['order 1042'] });
    assert.equal(leak.error, 'ERR_PROMOTE_TRACE_LEAK');
    const candDir = path.join(ws.getPaths().runtimeDir, 'eval-candidates');
    assert.equal(fs.existsSync(candDir) && fs.readdirSync(candDir).length, false, 'nothing written when the gate refuses');
    const r = host.promoteTraceToEval('tr-real-1', { actor: { principalId: 'owner_1' } });
    assert.equal(r.ok, true);
    const c = JSON.parse(fs.readFileSync(r.file, 'utf8'));
    assert.equal(c.status, 'ungraded');
    assert.match(c.turns[0].text, /Refund order 1042/);
    assert.doesNotMatch(c.turns[0].text, /jane\.doe/);
    assert.equal(c.observed.reply, 'Your refund arrives Friday.');
    assert.equal(c.fixture.source.packVersion, '1.0.0');
    assert.deepEqual(c.fixture.source.outcomes, [{ verdict: 'fail' }]);
    assert.equal(host.promoteTraceToEval('tr-real-1', { actor: { principalId: 'owner_1' } }).error, 'ERR_EVAL_CASE_EXISTS');
    // the CLI does the same from the state dir, into the agent's evals/chat folder
    const out = path.join(dir, 'cli-out');
    const stdout = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'scroll.js'), 'eval', 'helper', '--promote-trace', 'tr-real-1', '--state', ws.getPaths().runtimeDir, '--out', out], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    assert.match(stdout, /ungraded/);
    assert.doesNotMatch(stdout, /tr-real-1/, 'the CLI output does not echo the trace id');
    const cliFile = path.join(out, path.basename(r.file));
    const cli = JSON.parse(fs.readFileSync(cliFile, 'utf8'));
    assert.deepEqual(cli.turns, c.turns);
    assert.equal(fs.statSync(cliFile).mode & 0o777, 0o600, 'the CLI writes the case readable by its owner only');
    // one trace id in two conversations is refused, never merged
    await host.handleTurn({ surface: 'web', senderId: 'u2', text: 'first conversation', traceId: 'tr-dup' });
    await host.handleTurn({ surface: 'web', senderId: 'u3', text: 'second conversation', traceId: 'tr-dup' });
    assert.equal(host.promoteTraceToEval('tr-dup', { actor: { principalId: 'owner_1' } }).error, 'ERR_TRACE_AMBIGUOUS');
    assert.equal(readTraceTranscript(ws.getPaths().runtimeDir, 'tr-real-1', { maxFiles: 1 }).truncated, true, 'a capped scan says it is incomplete');
    const rt = ws.getPaths().runtimeDir;
    assert.equal(readTraceTranscripts(rt, new Set(['tr-real-1'])).get('tr-real-1').length >= 2, true);
    assert.equal(readTraceTranscripts(rt, new Set(['tr-real-1']), { maxBytes: 10 }).size, 0, 'the scan stops at its byte budget');
    assert.equal(readTraceTranscripts(rt, new Set(['tr-real-1']), { sinceMs: Date.now() + 3600_000 }).size, 0, 'files untouched since before the oldest turn are skipped');
    assert.equal(readTraceTranscripts(rt, new Set(['tr-dup'])).has('tr-dup'), false, 'an ambiguous trace is left out');
  } finally { await host.close(); }
});

console.log(`\nv2.33 promote trace: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
