// SCROLL 2.32 -- SC2 `scroll-task/v1` + `scroll-task-result/v1`: envelope, result gate, lifecycle
// (offer / claim / progress / blocked / submit / release) persisted through scroll-remote-job/v1.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as edge from '../lib/edge/index.js';
import * as root from '../index.js';
import { computeJcsHash } from '../lib/canonical-json.js';
import { createAsyncRemoteJobLedger, REMOTE_JOB_STATUSES } from '../lib/remote-tool-transport.js';
import { ERROR_DISPOSITIONS } from '../lib/autonomy-pure.js';
import {
  TASK_STATES,
  TASK_BLOCKED_DISPOSITIONS,
  validateTaskEnvelope,
  validateTaskResult,
  evaluateTaskResultGate,
  applyTaskMessage,
  computeTaskHash,
} from '../lib/task-protocol.js';
import { createTaskLedger, projectTaskState } from '../lib/task-ledger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const T0 = 1_780_000_000_000;

function envelope(overrides = {}) {
  return {
    v: 'scroll-task/v1',
    taskId: 'task-1',
    chainId: 'chain-1',
    hop: 0,
    parentTaskId: null,
    capability: 'draft.summary',
    contract: {
      goal: 'Summarize the attached report for the weekly review.',
      outputFormat: 'markdown, max 200 words, three bullet risks',
      boundaries: ['read only', 'do not contact anyone'],
      tools: ['read_file'],
    },
    inputs: [{ ref: 'blob://report-42', hash: computeJcsHash({ report: 42 }), trust: 'data-only', mediaType: 'text/markdown' }],
    maxRisk: 'read_only',
    budget: { maxUsd: 0.5, maxTokens: 20000 },
    deadlineMs: T0 + 60 * 60_000,
    lang: 'en',
    ...overrides,
  };
}

const ORCH = { role: 'orchestrator', id: 'flow-engine', kind: 'engine' };
const W1 = { role: 'worker', id: 'worker-a' };
const W2 = { role: 'worker', id: 'worker-b' };

function msg(type, from, extra = {}, ids = {}) {
  return { v: 'scroll-task/v1', type, taskId: ids.taskId || 'task-1', chainId: ids.chainId || 'chain-1', from, atMs: T0, ...extra };
}

function resultFor(task, taskHash, overrides = {}) {
  return {
    v: 'scroll-task-result/v1',
    taskId: task.taskId,
    chainId: task.chainId,
    hop: task.hop,
    taskHash,
    verdict: 'PASS',
    evidence: [{ kind: 'check', ref: 'checks/word-count', hash: computeJcsHash({ words: 180 }) }],
    output: { markdown: '- risk 1\n- risk 2\n- risk 3' },
    receipts: [],
    cost: { usd: 0.1, tokens: 4000, activeMs: 30_000 },
    submittedBy: 'worker-a',
    submittedAtMs: T0 + 1000,
    ...overrides,
  };
}

test('v2.32 SC2: envelope carries the full contract and rejects what it does not understand', () => {
  const ok = validateTaskEnvelope(envelope());
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.match(ok.taskHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(ok.taskHash, computeTaskHash(ok.task));
  assert.ok(Object.isFrozen(ok.task) && Object.isFrozen(ok.task.contract));

  for (const part of ['goal', 'outputFormat', 'boundaries']) {
    const c = { ...envelope().contract };
    delete c[part];
    const r = validateTaskEnvelope(envelope({ contract: c }));
    assert.equal(r.code, 'ERR_TASK_INVALID', `missing contract.${part} must fail`);
  }
  const unknown = validateTaskEnvelope({ ...envelope(), assignTo: 'worker-b' });
  assert.equal(unknown.code, 'ERR_TASK_UNKNOWN_FIELD');
  assert.deepEqual(unknown.rejected, ['assignTo']);
  const nested = validateTaskEnvelope(envelope({ contract: { ...envelope().contract, runAs: 'admin' } }));
  assert.deepEqual(nested.rejected, ['contract.runAs']);

  const notData = validateTaskEnvelope(envelope({ inputs: [{ ref: 'blob://x', hash: computeJcsHash({ x: 1 }), trust: 'instructions' }] }));
  assert.equal(notData.ok, false, 'inputs must be marked data-only');
  const unhashed = validateTaskEnvelope(envelope({ inputs: [{ ref: 'blob://x', hash: 'abc', trust: 'data-only' }] }));
  assert.equal(unhashed.ok, false, 'inputs must be hashed');
  assert.equal(validateTaskEnvelope(envelope({ hop: 1 })).ok, false, 'hop > 0 needs a parent');
  assert.equal(validateTaskEnvelope(envelope({ hop: 0, parentTaskId: 'task-0' })).ok, false, 'root has no parent');
  assert.equal(validateTaskEnvelope(envelope({ hop: 17, parentTaskId: 'task-0' })).ok, false, 'hop limit');
  assert.equal(validateTaskEnvelope(envelope({ budget: {} })).ok, false, 'budget must cap something');
  assert.equal(validateTaskEnvelope(envelope({ maxRisk: 'anything' })).ok, false);
  assert.equal(validateTaskEnvelope(envelope({ lang: 'english please' })).ok, false);
  assert.equal(validateTaskEnvelope(envelope({ deadlineMs: undefined })).ok, false);
});

test('v2.32 SC2: result binds to the envelope and UNGRADED counts as FAIL at a required gate', () => {
  const { task, taskHash } = validateTaskEnvelope(envelope());
  const good = validateTaskResult(resultFor(task, taskHash), { task, taskHash });
  assert.equal(good.ok, true, good.errors.join('; '));
  assert.match(good.resultHash, /^sha256:/);

  assert.equal(validateTaskResult(resultFor(task, computeJcsHash({ other: 1 })), { task, taskHash }).ok, false, 'taskHash must match');
  assert.equal(validateTaskResult(resultFor(task, taskHash, { evidence: [] }), { task, taskHash }).ok, false, 'PASS needs evidence');
  assert.equal(validateTaskResult(resultFor(task, taskHash, { verdict: 'FAIL', evidence: [] }), { task, taskHash }).ok, false, 'FAIL needs proof');
  assert.equal(validateTaskResult(resultFor(task, taskHash, { output: null }), { task, taskHash }).ok, false, 'PASS needs output');
  assert.equal(validateTaskResult({ ...resultFor(task, taskHash), score: 99 }, { task, taskHash }).code, 'ERR_TASK_RESULT_UNKNOWN_FIELD');
  assert.equal(validateTaskResult(resultFor(task, taskHash, { verdict: 'UNGRADED', evidence: [] }), { task, taskHash }).ok, true);

  assert.deepEqual(
    { ...evaluateTaskResultGate({ verdict: 'UNGRADED' }, { required: true }) },
    { verdict: 'UNGRADED', countsAs: 'FAIL', passed: false, required: true, budgetExceeded: false },
  );
  const optional = evaluateTaskResultGate({ verdict: 'UNGRADED' }, { required: false });
  assert.equal(optional.countsAs, 'UNGRADED');
  assert.equal(optional.passed, false, 'UNGRADED is never PASS');
  assert.equal(evaluateTaskResultGate({ verdict: 'PASS' }).passed, true);

  const over = validateTaskResult(resultFor(task, taskHash, { cost: { usd: 3 } }), { task, taskHash });
  assert.equal(over.budgetExceeded, true);
  assert.equal(evaluateTaskResultGate({ verdict: 'PASS' }, { budgetExceeded: true }).passed, false);
});

function newLedger({ capacity = { 'worker-a': 1, 'worker-b': 2 }, file = null, clock } = {}) {
  const c = clock || { t: T0 };
  const workers = {
    'worker-a': { capabilities: ['draft.summary', 'review.code'] },
    'worker-b': { capabilities: ['draft.summary'] },
  };
  const store = createAsyncRemoteJobLedger({ filePath: file, now: () => c.t });
  const tl = createTaskLedger({
    ledger: store,
    capacityOf: (id) => capacity[id],
    workerOf: (id) => workers[id] || null,
    now: () => c.t,
  });
  return { tl, store, clock: c };
}

test('v2.32 SC2: only the orchestrator offers; dedupe follows the remote-job rule', () => {
  const { tl, store } = newLedger();
  const offered = tl.offer(msg('offer', ORCH, { task: envelope(), priority: 3 }));
  assert.equal(offered.ok, true, offered.code);
  assert.equal(offered.state.status, 'accepted');
  assert.equal(offered.state.orchestrator.kind, 'engine');

  const rec = store.lookup('task-1', { deploymentId: 'chain-1' });
  assert.equal(rec.schema, 'scroll-remote-job/v1', 'state lives in the existing remote-job ledger');
  assert.equal(rec.tool, 'scroll-task/v1');
  assert.equal(rec.status, 'accepted');

  assert.equal(tl.offer(msg('offer', ORCH, { task: envelope() })).code, 'TASK_OFFER_IDEMPOTENT');
  // The ledger's own dedupe guards the id even when the record was written by another host or job.
  assert.equal(store.accept({ deploymentId: 'chain-1', operationId: 'task-9', deviceId: 'dev', tool: 'other_tool', args: { a: 1 } }).ok, true);
  const taken = tl.offer(msg('offer', ORCH, { task: envelope({ taskId: 'task-9' }) }, { taskId: 'task-9' }));
  assert.equal(taken.code, 'ERR_TASK_CONFLICT', 'remote-job dedupe: same id, different identity');
  assert.equal(store.lookup('task-9', { deploymentId: 'chain-1' }).tool, 'other_tool', 'the existing record is untouched');
  assert.equal(tl.offer(msg('offer', ORCH, { task: envelope({ lang: 'vi' }) })).code, 'ERR_TASK_CONFLICT');

  const peer = tl.offer(msg('offer', W1, { task: envelope({ taskId: 'task-peer' }) }, { taskId: 'task-peer' }));
  assert.equal(peer.code, 'ERR_TASK_AGENT_CANNOT_ASSIGN', 'agents never assign work to each other');
  const rival = tl.offer(msg('offer', { role: 'orchestrator', id: 'other-engine', kind: 'engine' },
    { task: envelope({ taskId: 'task-2' }) }, { taskId: 'task-2' }));
  assert.equal(rival.code, 'ERR_TASK_NOT_CHAIN_ORCHESTRATOR', 'one orchestrator per chain');
  const agentLed = tl.offer(msg('offer', { role: 'orchestrator', id: 'lead', kind: 'agent' },
    { task: envelope({ chainId: 'chain-agent' }) }, { chainId: 'chain-agent' }));
  assert.equal(agentLed.ok, true, 'an agent may still be the orchestrator');
});

test('v2.32 SC2: claim leases within declared capacity; blocked and submit release the slot', () => {
  const { tl, clock } = newLedger();
  for (const id of ['task-1', 'task-2', 'task-3']) {
    assert.equal(tl.offer(msg('offer', ORCH, { task: envelope({ taskId: id }) }, { taskId: id })).ok, true);
  }
  const c1 = tl.apply(msg('claim', W1, { leaseMs: 60_000 }));
  assert.equal(c1.ok, true, c1.code);
  assert.equal(c1.state.status, 'running');
  assert.ok(typeof c1.leaseToken === 'string' && c1.leaseToken.length >= 16);
  assert.equal(c1.state.lease.token, undefined, 'state projection never carries the lease token');
  assert.equal(tl.get('chain-1', 'task-1').lease.token, undefined);

  const over = tl.apply(msg('claim', W1, {}, { taskId: 'task-2' }));
  assert.equal(over.code, 'ERR_TASK_CAPACITY_EXCEEDED', 'claim must not exceed the declared capacity');
  const undeclared = newLedger({ capacity: {} });
  undeclared.tl.offer(msg('offer', ORCH, { task: envelope() }));
  assert.equal(undeclared.tl.apply(msg('claim', W1)).code, 'ERR_TASK_CAPACITY_UNDECLARED');
  const noCap = tl.apply(msg('claim', { role: 'worker', id: 'worker-x' }, {}, { taskId: 'task-2' }));
  assert.equal(noCap.code, 'ERR_TASK_CAPABILITY_MISMATCH');
  assert.equal(tl.apply(msg('claim', W2)).code, 'ERR_TASK_NOT_CLAIMABLE', 'a running task cannot be claimed twice');

  const forged = tl.apply(msg('progress', W1, { leaseToken: 'x'.repeat(32) }));
  assert.equal(forged.code, 'ERR_TASK_LEASE_TOKEN_MISMATCH');
  const stolen = tl.apply(msg('progress', W2, { leaseToken: c1.leaseToken }));
  assert.equal(stolen.code, 'ERR_TASK_NOT_LEASE_HOLDER');
  clock.t += 30_000;
  const beat = tl.apply(msg('progress', W1, { leaseToken: c1.leaseToken, note: 'half way', percent: 50, leaseMs: 60_000 }));
  assert.equal(beat.ok, true);
  assert.equal(beat.state.lease.expiresAtMs, clock.t + 60_000, 'progress extends the lease');

  const badReason = tl.apply(msg('blocked', W1, { leaseToken: c1.leaseToken, disposition: 'gave_up', code: 'X_Y' }));
  assert.equal(badReason.code, 'ERR_TASK_BLOCKED_REASON_INVALID');
  const parked = tl.apply(msg('blocked', W1, { leaseToken: c1.leaseToken, disposition: 'park_waiting', code: 'WAITING_FOR_ACCESS', detail: 'needs a login' }));
  assert.equal(parked.ok, true);
  assert.equal(parked.releasesSlot, true);
  assert.equal(parked.state.status, 'accepted', 'park_waiting returns the task to the queue');
  assert.equal(parked.state.blocked.disposition, 'park_waiting');
  assert.equal(tl.activeClaims('worker-a'), 0, 'blocked releases the slot');

  const c2 = tl.apply(msg('claim', W1, {}, { taskId: 'task-2' }));
  assert.equal(c2.ok, true, 'the freed slot can be claimed again');
  const aborted = tl.apply(msg('blocked', W1, { leaseToken: c2.leaseToken, disposition: 'abort_job', code: 'PERMISSION_REVOKED' }, { taskId: 'task-2' }));
  assert.equal(aborted.state.status, 'failed', 'abort_job is terminal');
  assert.equal(tl.apply(msg('claim', W2, {}, { taskId: 'task-2' })).code, 'ERR_TASK_TERMINAL');

  const c3 = tl.apply(msg('claim', W1, {}, { taskId: 'task-3' }));
  const st = tl.get('chain-1', 'task-3');
  const done = tl.apply(msg('submit', W1, { leaseToken: c3.leaseToken, result: resultFor(st.task, st.taskHash, { taskId: 'task-3' }) }, { taskId: 'task-3' }));
  assert.equal(done.ok, true, done.code);
  assert.equal(done.state.status, 'succeeded');
  assert.equal(done.state.result.verdict, 'PASS');
  assert.equal(done.releasesSlot, true);
  assert.equal(tl.activeClaims('worker-a'), 0);
});

test('v2.32 SC2: UNGRADED submit fails the required gate; release, recall, lease expiry and cancel', () => {
  const { tl, clock } = newLedger({ capacity: { 'worker-a': 3, 'worker-b': 3 } });
  for (const id of ['t-a', 't-b', 't-c', 't-d']) tl.offer(msg('offer', ORCH, { task: envelope({ taskId: id }) }, { taskId: id }));

  const a = tl.apply(msg('claim', W1, {}, { taskId: 't-a' }));
  const sa = tl.get('chain-1', 't-a');
  const ungraded = tl.apply(msg('submit', W1, {
    leaseToken: a.leaseToken,
    result: resultFor(sa.task, sa.taskHash, { taskId: 't-a', verdict: 'UNGRADED', evidence: [], output: null }),
  }, { taskId: 't-a' }));
  assert.equal(ungraded.state.status, 'failed');
  assert.equal(ungraded.state.result.countsAs, 'FAIL');
  const wrongSubmitter = tl.apply(msg('claim', W1, {}, { taskId: 't-b' }));
  const sb = tl.get('chain-1', 't-b');
  const spoof = tl.apply(msg('submit', W1, { leaseToken: wrongSubmitter.leaseToken, result: resultFor(sb.task, sb.taskHash, { taskId: 't-b', submittedBy: 'worker-b' }) }, { taskId: 't-b' }));
  assert.equal(spoof.code, 'ERR_TASK_RESULT_INVALID');

  const gaveBack = tl.apply(msg('release', W1, { leaseToken: wrongSubmitter.leaseToken, reason: 'unable' }, { taskId: 't-b' }));
  assert.equal(gaveBack.state.status, 'accepted');
  assert.equal(gaveBack.releasesSlot, true);

  const c = tl.apply(msg('claim', W2, { leaseMs: 10_000 }, { taskId: 't-c' }));
  assert.equal(tl.apply(msg('release', ORCH, { reason: 'lease_expired' }, { taskId: 't-c' })).code, 'ERR_TASK_LEASE_ACTIVE');
  clock.t += 10_001;
  assert.deepEqual(tl.expiredLeases(), [{ chainId: 'chain-1', taskId: 't-c', workerId: 'worker-b' }]);
  assert.equal(tl.apply(msg('progress', W2, { leaseToken: c.leaseToken }, { taskId: 't-c' })).code, 'ERR_TASK_LEASE_EXPIRED');
  const expired = tl.apply(msg('release', ORCH, { reason: 'lease_expired' }, { taskId: 't-c' }));
  assert.equal(expired.state.status, 'accepted');
  assert.equal(tl.activeClaims('worker-b'), 0);

  assert.equal(tl.apply(msg('release', W1, { reason: 'cancel' }, { taskId: 't-d' })).code, 'ERR_TASK_RELEASE_REASON_INVALID', 'workers cannot cancel');
  const rival = tl.apply(msg('release', { role: 'orchestrator', id: 'other', kind: 'agent' }, { reason: 'cancel' }, { taskId: 't-d' }));
  assert.equal(rival.code, 'ERR_TASK_NOT_CHAIN_ORCHESTRATOR');
  const cancelled = tl.apply(msg('release', ORCH, { reason: 'cancel' }, { taskId: 't-d' }));
  assert.equal(cancelled.state.status, 'cancelled');
  assert.equal(tl.apply(msg('claim', W1, {}, { taskId: 't-d' })).code, 'ERR_TASK_TERMINAL');
});

test('v2.32 SC2: a crash turns running tasks into unknown (remote-job recovery); the orchestrator recalls them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-task-'));
  const file = path.join(dir, 'remote-jobs.jsonl');
  try {
    const clock = { t: T0 };
    const first = newLedger({ file, clock });
    first.tl.offer(msg('offer', ORCH, { task: envelope() }));
    const claim = first.tl.apply(msg('claim', W1));
    assert.equal(claim.state.status, 'running');

    const second = newLedger({ file, clock });
    const after = second.tl.get('chain-1', 'task-1');
    assert.equal(after.status, 'unknown', 'in-flight work is never assumed done or retried blindly');
    assert.equal(second.tl.apply(msg('progress', W1, { leaseToken: claim.leaseToken })).code, 'ERR_TASK_NOT_RUNNING');
    const recalled = second.tl.apply(msg('release', ORCH, { reason: 'recall' }));
    assert.equal(recalled.ok, true, recalled.code);
    assert.equal(recalled.state.status, 'accepted');
    assert.equal(second.tl.apply(msg('claim', W1)).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.32 SC2: pure kernel needs the caller clock, capacity and lease token; vocabulary equals remote-job', () => {
  const offered = applyTaskMessage(null, msg('offer', ORCH, { task: envelope() }), { nowMs: T0 });
  assert.equal(offered.ok, true);
  assert.equal(applyTaskMessage(null, msg('offer', ORCH, { task: envelope() }), {}).code, 'ERR_TASK_CLOCK_REQUIRED');
  const worker = { capabilities: ['draft.summary'] };
  assert.equal(applyTaskMessage(offered.state, msg('claim', W1), { nowMs: T0, worker, declaredCapacity: 1, activeClaims: 0 }).code, 'ERR_TASK_LEASE_TOKEN_REQUIRED');
  assert.equal(applyTaskMessage(offered.state, msg('claim', W1), { nowMs: T0, worker, activeClaims: 0, leaseToken: 'y'.repeat(24) }).code, 'ERR_TASK_CAPACITY_UNDECLARED');
  assert.equal(applyTaskMessage(offered.state, msg('claim', W1), { nowMs: T0, worker, declaredCapacity: 0, activeClaims: 0, leaseToken: 'y'.repeat(24) }).code, 'ERR_TASK_CAPACITY_EXCEEDED');
  assert.equal(applyTaskMessage(offered.state, msg('claim', W1), { nowMs: T0, worker: { capabilities: ['draft.summary'], maxRisk: 'read_only' }, declaredCapacity: 1, activeClaims: 0, leaseToken: 'y'.repeat(24) }).ok, true);
  assert.equal(applyTaskMessage(offered.state, msg('claim', W1), { nowMs: T0 + 61 * 60_000, worker, declaredCapacity: 1, activeClaims: 0, leaseToken: 'y'.repeat(24) }).code, 'ERR_TASK_DEADLINE_PASSED');

  assert.deepEqual([...TASK_STATES], [...REMOTE_JOB_STATUSES]);
  assert.deepEqual([...TASK_BLOCKED_DISPOSITIONS], [...ERROR_DISPOSITIONS]);
  assert.equal(projectTaskState({ lease: { holder: 'a', token: 'secret', grantedAtMs: 1, expiresAtMs: 2 } }).lease.token, undefined);

  const src = fs.readFileSync(path.join(REPO, 'lib', 'task-protocol.js'), 'utf8');
  assert.ok(!/from ['"]node:/.test(src), 'task-protocol.js must stay free of node:* I/O imports');
  assert.ok(!/Date\.now\(\)|Math\.random\(\)/.test(src), 'pure kernel takes clock and randomness from the caller');
  for (const name of ['validateTaskEnvelope', 'applyTaskMessage', 'evaluateTaskResultGate', 'TASK_SCHEMA']) {
    assert.ok(name in edge, `edge missing ${name}`);
    assert.ok(name in root, `root missing ${name}`);
  }
  assert.equal(typeof root.createTaskLedger, 'function');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./tasks'].import, './lib/task-ledger.js');
  assert.equal(pkg.exports['./tasks-pure'].import, './lib/task-protocol.js');
});
