// SCROLL 2.33 — V4: learning from real outcomes (§31.6). A lesson must cite delayed outcomes
// (§76) the host can resolve, waits for review by default, and a whole learning batch can be
// reverted.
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
  openStore,
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-learn-'));
console.log('SCROLL 2.33 — learning from outcomes');

const KNOWN = [{ outcomeId: 'out_aaaaaaaaaaaaaaaa', verdict: 'fail' }, { outcomeId: 'out_bbbbbbbbbbbbbbbb', verdict: 'edited' }];
const resolver = (ids) => KNOWN.filter((o) => ids.includes(o.outcomeId));

await t('§31.6 the gate: lessons must cite resolvable outcomes; other provenance cannot write lesson.*', () => {
  const noResolver = openStore({ root: path.join(tmp, 'm0') });
  const s0 = noResolver.createSubject();
  assert.equal(noResolver.propose(s0, { key: 'lesson.refunds', value: 'Check order status first', provenance: 'outcome_derived', outcome_refs: ['out_aaaaaaaaaaaaaaaa'] }).reason, 'outcome_resolver_missing');
  const m = openStore({ root: path.join(tmp, 'm1'), resolveOutcomes: resolver });
  const sid = m.createSubject();
  assert.equal(m.propose(sid, { key: 'lesson.refunds', value: 'x', provenance: 'derived', derived_from: ['f_1'] }).reason, 'requires_outcome_citation');
  assert.equal(m.propose(sid, { key: 'lesson.refunds', value: 'x', provenance: 'outcome_derived', outcome_refs: [] }).reason, 'outcome_without_citation');
  assert.equal(m.propose(sid, { key: 'lesson.refunds', value: 'x', provenance: 'outcome_derived', outcome_refs: ['out_zzzzzzzzzzzzzzzz'] }).reason, 'bad_outcome_citation');
  const queued = m.propose(sid, { key: 'lesson.refunds', value: 'Check the order status tool before promising a refund date', provenance: 'outcome_derived', outcome_refs: ['out_aaaaaaaaaaaaaaaa'] });
  assert.equal(queued.ok, false);
  assert.ok(queued.queued, 'a lesson waits for review by default');
  assert.equal(m.state(sid).facts.length, 0);
  const item = m.listReview(sid)[0];
  assert.equal(m.resolveReview(sid, item.id, 'accept', { by: 'owner' }).ok, true);
  const fact = m.state(sid).facts.find((f) => f.key === 'lesson.refunds');
  assert.equal(fact.provenance, 'outcome_derived');
  assert.deepEqual(fact.evidence.outcomes, ['out_aaaaaaaaaaaaaaaa']);
});

await t('§31.6 a dream sees outcomes, learns a batch, and the whole batch can be reverted (superseded lessons come back)', async () => {
  const m = openStore({ root: path.join(tmp, 'm2'), resolveOutcomes: resolver, policy: { learn: { require_review: false } } });
  const sid = m.createSubject();
  const first = await m.dream(sid, { force: true, outcomes: KNOWN, propose: async () => ({ ops: [{ action: 'add', key: 'lesson.tone', value: 'Keep replies short', outcome_refs: ['out_bbbbbbbbbbbbbbbb'] }] }) });
  assert.match(first.batchId, /^b_[0-9a-f]{12}$/);
  let seen = null;
  const second = await m.dream(sid, { force: true, outcomes: KNOWN, propose: async (input) => { seen = input; return { ops: [{ action: 'add', key: 'lesson.tone', value: 'Write long detailed replies', outcome_refs: ['out_aaaaaaaaaaaaaaaa'] }, { action: 'add', key: 'lesson.refunds', value: 'Never mention refunds', outcome_refs: ['out_aaaaaaaaaaaaaaaa'] }] }; } });
  assert.deepEqual(seen.outcomes.map((o) => o.outcomeId), KNOWN.map((o) => o.outcomeId), 'the proposer sees the outcomes');
  assert.equal(m.state(sid).facts.find((f) => f.key === 'lesson.tone').value, 'Write long detailed replies');
  const rev = m.revertDreamBatch(sid, second.batchId, { by: 'drift-guard' });
  assert.equal(rev.ok, true);
  assert.equal(rev.expired.length, 2);
  const facts = m.state(sid).facts;
  assert.equal(facts.find((f) => f.key === 'lesson.tone')?.value, 'Keep replies short', 'the lesson the bad batch replaced is back');
  assert.equal(facts.find((f) => f.key === 'lesson.refunds'), undefined, 'what the bad batch added is gone');
  assert.equal(m.revertDreamBatch(sid, second.batchId).alreadyReverted, true);
  assert.equal(m.revertDreamBatch(sid, 'b_000000000000').reason, 'batch_not_found');
  assert.equal(m.revertDreamBatch(sid, 'nope').reason, 'bad_batch');
});

async function makeHost(memory, subject, plan) {
  const dir = fs.mkdtempSync(path.join(tmp, 'h-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(dir, 'src'); fs.mkdirSync(src, { recursive: true }); scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(dir, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(dir, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(dir, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  const calls = [];
  const provider = { name: 'scripted', model: 'm', ready: true, supportsTools: true, nativeToolManager: false, async generate(prompt, opts = {}) { calls.push(String(prompt) + JSON.stringify(opts.messages || [])); const s = plan[Math.min(calls.length - 1, plan.length - 1)]; return { text: s.text || '', toolCalls: [], usage: { uncachedInputTokens: 10, cachedInputTokens: 0, outputTokens: 2, providerTotalTokens: 12 }, durationMs: 1 }; } };
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider, lessons: memory ? { memory, subject } : null });
  return { host, calls };
}

await t('§31.6 host: real outcomes → proposed lesson → owner review → the agent uses it; nothing unreviewed or uncited gets in', async () => {
  let hostRef = null;
  const memory = openStore({ root: path.join(tmp, 'm3'), resolveOutcomes: (ids) => hostRef.resolveOutcomes(ids) });
  const subject = memory.createSubject();
  const { host, calls } = await makeHost(memory, subject, [{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
  hostRef = host;
  try {
    const o = host.recordOutcome({ target: { traceId: 'tr-refund-1' }, verdict: 'fail', reason: 'Promised a refund date the warehouse could not meet', actor: { kind: 'owner' } });
    host.recordOutcome({ target: { traceId: 'tr-ok' }, verdict: 'success', actor: { kind: 'system' } });
    let proposerSaw = null;
    const learned = await host.learnFromOutcomes({ propose: async ({ outcomes }) => { proposerSaw = outcomes; return { ops: [{ action: 'add', key: 'lesson.refunds', value: 'Check the order status tool before promising a refund date', outcome_refs: [outcomes[0].outcomeId] }, { action: 'add', key: 'lesson.made_up', value: 'Invented lesson', outcome_refs: ['out_ffffffffffffffff'] }] }; } });
    assert.deepEqual(proposerSaw.map((x) => x.verdict), ['fail'], 'only failures/edits/escalations are offered by default');
    assert.equal(learned.queued, 1, 'the cited lesson waits for review');
    assert.deepEqual(learned.rejected, ['bad_outcome_citation'], 'a lesson citing an outcome that does not exist is refused');
    await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'refund?' });
    assert.doesNotMatch(calls[0], /agent-lessons/, 'nothing unreviewed reaches the agent');
    const item = memory.listReview(subject)[0];
    memory.resolveReview(subject, item.id, 'accept', { by: 'owner' });
    host.refreshLessons();
    await host.handleTurn({ surface: 'web', senderId: 'u1', text: 'refund again?' });
    assert.match(calls[1], /agent-lessons[\s\S]*order status tool/, 'the accepted lesson is in the turn context');
    assert.equal(memory.state(subject).facts.find((f) => f.key === 'lesson.refunds').evidence.outcomes[0], o.outcome.outcomeId);
    await host.halt({ scope: 'background' });
    assert.equal((await host.learnFromOutcomes({ propose: async () => ({ ops: [] }) })).error, 'ERR_AGENT_HALTED', 'no learning while background work is halted');
  } finally { await host.close(); }
});

console.log(`\nv2.33 learning: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
