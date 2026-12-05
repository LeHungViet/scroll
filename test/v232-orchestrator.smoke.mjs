// SCROLL 2.32 -- SC3 SPEC sec 9.2: a rule-based host engine may be the orchestrator; agents still
// never assign work to each other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkWork, WORK_ENGINE_CONTROLLER_RE } from '../lib/scroll.js';
import { parseWork, runWork } from '../lib/runtime.js';
import { applyTaskMessage } from '../lib/task-protocol.js';
import { computeJcsHash } from '../lib/canonical-json.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function writeAgent(root, name) {
  const dir = path.join(root, 'agents', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'IDENTITY.md'), `---\nname: ${name}\ntitle: ${name}\nversion: 1.0.0\nruntimes: [cowork]\nmodel: { primary: mock-1 }\ncapabilities: [fs.read]\n---\n${name} agent.`);
  fs.writeFileSync(path.join(dir, 'SOUL.md'), `${name} thinks carefully and cites sources.`);
}

const task = (id, owner, extra = '') => `\`\`\`task
id: ${id}
title: ${id}
status: todo
owner: ${owner}
objective: Summarize the topic for ${id} using [S1].
output_format: markdown
boundaries: [read only]
source_guidance: [S1]
${extra}\`\`\`
`;

function workFile(controller) {
  return `---\ncontroller: ${controller}\n---\n${task('gather', 'scout', 'blockedBy: []\n')}${task('memo', 'writer', 'blockedBy: [gather]\nfinal: true\n')}`;
}

test('v2.32 SC3: scroll check accepts an engine orchestrator and still refuses a person', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-sc3-'));
  try {
    fs.writeFileSync(path.join(root, 'WORK.md'), workFile('engine:flow-runner'));
    assert.deepEqual(checkWork(root).errors, [], 'engine:<name> is a valid controller');

    fs.writeFileSync(path.join(root, 'WORK.md'), workFile('engine:Flow Runner'));
    assert.ok(checkWork(root).errors.some((e) => /must be engine:<name>/.test(e)), 'engine names are lowercase slugs');

    fs.writeFileSync(path.join(root, 'WORK.md'), workFile('person:ana'));
    assert.ok(checkWork(root).errors.some((e) => /is a person/.test(e)), 'a person still never owns the chain');

    fs.writeFileSync(path.join(root, 'WORK.md'), workFile('lead'));
    assert.deepEqual(checkWork(root).errors, [], 'an agent controller is unchanged');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.ok(WORK_ENGINE_CONTROLLER_RE.test('engine:a-b-1'));
  assert.ok(!WORK_ENGINE_CONTROLLER_RE.test('engine:'));
});

test('v2.32 SC3: the runner advances an engine-led chain deterministically and labels the controller kind', async () => {
  assert.equal(parseWork(workFile('engine:flow-runner')).controllerKind, 'engine');
  assert.equal(parseWork(workFile('engine:flow-runner')).controller, 'engine:flow-runner');
  assert.equal(parseWork(workFile('agent:lead')).controllerKind, 'agent');
  assert.equal(parseWork(workFile('agent:lead')).controller, 'lead');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-sc3-run-'));
  try {
    writeAgent(root, 'scout');
    writeAgent(root, 'writer');
    fs.writeFileSync(path.join(root, 'WORK.md'), workFile('engine:flow-runner'));
    const r = await runWork({ cwd: root, workFile: 'WORK.md', providerName: 'mock', runDir: path.join(root, 'run') });
    const events = fs.readFileSync(r.eventsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const contract = events.find((e) => e.type === 'work_contract');
    assert.equal(contract.data.controllerKind, 'engine');
    assert.equal(contract.data.controllerCount, 1);
    const dispatched = events.filter((e) => e.type === 'dispatch').flatMap((e) => e.data.tasks);
    assert.deepEqual(dispatched, ['gather', 'memo'], 'dependencies decide the order, not a model');
    const done = events.filter((e) => e.type === 'task_completed').map((e) => e.data.id);
    assert.deepEqual(done, ['gather', 'memo'], 'both steps finished');
    assert.ok(events.some((e) => e.type === 'completed'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v2.32 SC3: whichever controller leads, a worker cannot hand work to another worker', () => {
  const env = {
    v: 'scroll-task/v1', taskId: 't1', chainId: 'c1', hop: 1, parentTaskId: 't0', capability: 'review.code',
    contract: { goal: 'Review the diff.', outputFormat: 'findings list', boundaries: 'read only', tools: [] },
    inputs: [{ ref: 'blob://diff', hash: computeJcsHash({ d: 1 }), trust: 'data-only' }],
    maxRisk: 'read_only', budget: { maxTokens: 1000 }, deadlineMs: 2_000_000_000_000, lang: 'en',
  };
  const base = { v: 'scroll-task/v1', type: 'offer', taskId: 't1', chainId: 'c1', atMs: 1, task: env };
  const nowMs = 1_000_000_000_000;
  assert.equal(applyTaskMessage(null, { ...base, from: { role: 'orchestrator', id: 'flow-runner', kind: 'engine' } }, { nowMs }).ok, true);
  assert.equal(applyTaskMessage(null, { ...base, from: { role: 'orchestrator', id: 'lead', kind: 'agent' } }, { nowMs }).ok, true);
  assert.equal(applyTaskMessage(null, { ...base, from: { role: 'worker', id: 'scout' } }, { nowMs }).code, 'ERR_TASK_AGENT_CANNOT_ASSIGN');
  assert.equal(applyTaskMessage(null, { ...base, from: { role: 'orchestrator', id: 'x', kind: 'person' } }, { nowMs }).ok, false, 'only agent or engine orchestrators');

  const spec = fs.readFileSync(path.join(REPO, 'SPEC.md'), 'utf8');
  const s92 = spec.slice(spec.indexOf('### 9.2'), spec.indexOf('## 10 '));
  assert.match(s92, /rule-based host engine/);
  assert.match(s92, /MUST NOT\*\* assign or reassign tasks to each other/);
});
