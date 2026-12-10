// SCROLL 2.33 — V3: persistent goals with measured progress (§80). Only machine- or
// person-verified observations count; the agent's own report never does.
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
  createDurableJobStore,
  createPrincipalProvider,
  normalizeGoal,
  evaluateGoalProgress,
  createGoalStore,
  verifyAuditChain,
} from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name} -- ${err?.stack || err}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-v233-goals-'));
console.log('SCROLL 2.33 — persistent goals');
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 10);
const iso = (ms) => new Date(ms).toISOString();

const TICKETS = { goalId: 'open_tickets', statement: 'Keep open support tickets at or below 5', metric: { key: 'open_tickets', unit: 'count', direction: 'down', target: 5, baseline: 18 }, by: iso(T0 + 20 * DAY), review: { everyMs: 2 * 3600_000 } };

await t('§80 a goal definition is validated; the agent\'s own report can never be made to count', () => {
  assert.equal(normalizeGoal(TICKETS).ok, true);
  assert.equal(normalizeGoal({ ...TICKETS, extra: 1 }).error, 'ERR_GOAL_FIELDS_UNKNOWN');
  assert.equal(normalizeGoal({ ...TICKETS, metric: { ...TICKETS.metric, formula: 'x' } }).error, 'ERR_GOAL_FIELDS_UNKNOWN');
  assert.equal(normalizeGoal({ ...TICKETS, countsTowardAchieved: ['system_verified', 'agent_reported'] }).error, 'ERR_GOAL_SELF_REPORT_CANNOT_COUNT');
  assert.equal(normalizeGoal({ ...TICKETS, metric: { key: 'k', direction: 'down' } }).error, 'ERR_GOAL_METRIC_TARGET');
  assert.equal(normalizeGoal({ ...TICKETS, metric: { key: 'k', direction: 'band', band: [5, 1] } }).error, 'ERR_GOAL_METRIC_BAND');
  assert.equal(normalizeGoal({ ...TICKETS, review: { everyMs: 1000 } }).error, 'ERR_GOAL_REVIEW');
  assert.deepEqual(normalizeGoal(TICKETS).goal.countsTowardAchieved, ['system_verified', 'human']);
});

await t('§80 progress: on track, behind/at risk, achieved, stale, no data — from counted observations only', () => {
  const g = normalizeGoal(TICKETS).goal;
  const obs = (d, v, source = 'system_verified') => ({ goalId: 'open_tickets', value: v, observedAt: iso(T0 + d * DAY), source });
  assert.equal(evaluateGoalProgress(g, [], T0).status, 'no_data');
  const falling = [obs(0, 18), obs(1, 16), obs(2, 14), obs(3, 12)];
  assert.equal(evaluateGoalProgress(g, falling, T0 + 3 * DAY).status, 'on_track');
  const flat = [obs(0, 18), obs(1, 18), obs(2, 18), obs(3, 18)];
  assert.equal(evaluateGoalProgress(g, flat, T0 + 3 * DAY).status, 'at_risk');
  assert.equal(evaluateGoalProgress(g, [...falling, obs(4, 4)], T0 + 4 * DAY).status, 'achieved');
  assert.equal(evaluateGoalProgress(g, falling, T0 + 3 * DAY + g.staleAfterMs + 1).status, 'stale');
  const selfClaim = [...flat, obs(3.5, 2, 'agent_reported')];
  const ev = evaluateGoalProgress(g, selfClaim, T0 + 3.6 * DAY);
  assert.notEqual(ev.status, 'achieved', 'the agent saying "2 tickets left" does not make the goal achieved');
  assert.equal(ev.latest, 18);
  assert.equal(ev.agentReportedLatest, 2);
  const up = normalizeGoal({ goalId: 'signups', statement: 'Grow weekly sign-ups', metric: { key: 'signups', direction: 'up', target: 200 } }).goal;
  assert.equal(evaluateGoalProgress(up, [{ goalId: 'signups', value: 120, observedAt: iso(T0), source: 'human' }, { goalId: 'signups', value: 150, observedAt: iso(T0 + DAY), source: 'human' }], T0 + DAY).status, 'on_track');
  const band = normalizeGoal({ goalId: 'temp', statement: 'Keep fridge between 2 and 5', metric: { key: 'temp', direction: 'band', band: [2, 5] } }).goal;
  assert.equal(evaluateGoalProgress(band, [{ goalId: 'temp', value: 4, observedAt: iso(T0), source: 'system_verified' }], T0).status, 'achieved');
});

await t('§80 store: changing a target needs an actor and is audited; observations are idempotent and chained', () => {
  const dir = path.join(tmp, 'store');
  const st = createGoalStore({ dir, now: () => new Date(T0) });
  assert.equal(st.defineGoal(TICKETS).ok, true);
  assert.equal(st.defineGoal({ ...TICKETS, metric: { ...TICKETS.metric, target: 50 } }).error, 'ERR_GOAL_CHANGE_NEEDS_ACTOR');
  const changed = st.defineGoal({ ...TICKETS, metric: { ...TICKETS.metric, target: 4 } }, { actor: 'owner-1' });
  assert.equal(changed.targetChanged, true);
  const o1 = st.recordObservation({ goalId: 'open_tickets', value: 9, source: 'system_verified', idempotencyKey: 'probe.2026-01-10T00' });
  const o2 = st.recordObservation({ goalId: 'open_tickets', value: 9, source: 'system_verified', idempotencyKey: 'probe.2026-01-10T00' });
  assert.equal(o2.deduplicated, true);
  assert.equal(o2.observation.observationId, o1.observation.observationId);
  assert.equal(st.recordObservation({ goalId: 'open_tickets', value: 1, source: 'agent' }).error, 'ERR_GOAL_OBSERVATION_SOURCE');
  assert.equal(st.recordObservation({ goalId: 'nope', value: 1, source: 'human' }).error, 'ERR_GOAL_NOT_FOUND');
  const rows = fs.readFileSync(path.join(dir, 'goal-observations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(rows.some((r) => r.kind === 'goal_changed' && r.actor === 'owner-1'));
  assert.equal(rows.filter((r) => r.kind === 'goal_observation').length, 1);
  assert.equal(verifyAuditChain(path.join(dir, 'goal-observations.jsonl')).ok, true);
  const again = createGoalStore({ dir });
  assert.equal(again.getGoal('open_tickets').metric.target, 4, 'persisted');
});

const TRUSTED = (actor) => (actor && actor.id === 'ticket-system' ? 'system_verified' : null);
async function makeHost({ userMd = null, plan = [{ text: 'ok' }], hostOpts = {}, withOwner = false } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'h-'));
  const keys = generatePackSigningKeyPair();
  const src = path.join(dir, 'src'); fs.mkdirSync(src, { recursive: true }); scaffold('helper', src);
  buildAgentPack({ sourceDir: src, agentName: 'helper', packId: 'helper', version: '1.0.0', outDir: path.join(dir, 'packs', 'helper', '1.0.0'), privateKeyPem: keys.privateKeyPem });
  const registry = createPackRegistry({ packsRootDir: path.join(dir, 'packs'), publicKeyPem: keys.publicKeyPem, requireSignature: true });
  const ws = openTenantWorkspace({ tenantsRootDir: path.join(dir, 'tenants'), tenantId: 't1', deploymentId: 'd1', packRegistry: registry, initialPack: { packId: 'helper', version: '1.0.0' } });
  if (userMd) ws.writeUserMd(userMd);
  const calls = [];
  const provider = { name: 'scripted', model: 'm', ready: true, supportsTools: true, nativeToolManager: false, async generate(prompt, opts = {}) { calls.push({ prompt: String(prompt), messages: JSON.stringify(opts.messages || []) }); const s = plan[Math.min(calls.length - 1, plan.length - 1)]; return { text: s.text || '', toolCalls: [], usage: { uncachedInputTokens: 10, cachedInputTokens: 0, outputTokens: 2, providerTotalTokens: 12 }, durationMs: 1 }; } };
  const principalProvider = withOwner ? createPrincipalProvider({ storePath: path.join(ws.getPaths().runtimeDir, 'principals.json'), ownerPrincipalId: 'owner_1', initialLinks: [{ principalId: 'owner_1', surface: 'web', externalId: 'owner-web', role: 'owner' }] }) : null;
  const host = await createScrollAgentHost({ workspace: ws, packRegistry: registry, provider, trustedObservationSource: TRUSTED, ...(principalProvider ? { principalProvider } : {}), ...hostOpts });
  return { host, ws, calls };
}

const USER_MD = `---
principal:
  kind: org
  name: Example Shop
goals:
  - goalId: open_tickets
    statement: Keep open support tickets at or below 5
    metric:
      key: open_tickets
      direction: down
      target: 5
    initiatives: true
    budget:
      maxInitiativesPerDay: 1
      maxUsdPerDay: 1
  - goalId: broken
    statement: this one is invalid
    metric:
      key: x
      direction: sideways
      target: 1
---
Owner notes.
`;

await t('§80 host: goals load from USER.md (invalid ones are reported, not fatal); owners see goal status, outsiders do not', async () => {
  const { host, ws, calls } = await makeHost({ userMd: USER_MD, plan: [{ text: 'a' }, { text: 'b' }], withOwner: true });
  try {
    assert.deepEqual(host.listGoals().map((g) => g.goalId), ['open_tickets']);
    const rows = fs.readFileSync(path.join(ws.getPaths().runtimeDir, 'host-telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.some((r) => r.kind === 'goal_invalid' && r.goalId === 'broken'));
    await host.handleTurn({ surface: 'web', senderId: 'stranger', text: 'hello' });
    assert.doesNotMatch(calls[0].messages + calls[0].prompt, /goal-status/, 'an external sender does not see internal goals');
    await host.handleTurn({ surface: 'web', senderId: 'owner-web', text: 'how are we doing?' });
    assert.match(calls[1].messages + calls[1].prompt, /goal-status[\s\S]*open_tickets/, 'the owner sees goal status (Region C)');
  } finally { await host.close(); }
});

await t('§80 host: a KPI with an outcome becomes a counted observation; review opens one bounded job when behind; achieved goals close and reopen on regression', async () => {
  const jobs = createDurableJobStore({ filePath: path.join(tmp, 'goal-jobs.json') });
  const { host } = await makeHost({ userMd: USER_MD, hostOpts: { durableJobs: jobs, agentId: 'helper' }, withOwner: true });
  try {
    host.recordGoalObservation({ goalId: 'open_tickets', value: 18, actor: { id: 'ticket-system' }, observedAt: new Date(Date.now() - 2 * DAY).toISOString() });
    const out = host.recordOutcome({ target: { traceId: 'tr-x' }, verdict: 'success', actor: { kind: 'system', id: 'ticket-system' }, goalId: 'open_tickets', kpi: { name: 'open_tickets', value: 18 } });
    assert.equal(out.goalObservation.ok, true);
    assert.equal(out.goalObservation.observation.source, 'system_verified');
    const selfReport = host.recordGoalObservation({ goalId: 'open_tickets', value: 1, actor: { id: 'agent' } });
    assert.equal(selfReport.observation.source, 'agent_reported');
    const r1 = await host.reviewGoals();
    assert.notEqual(r1.reviewed[0].status, 'achieved', 'self-report ignored');
    assert.equal(r1.initiatives.length, 1, 'one initiative opened');
    const job = jobs.getJob(r1.initiatives[0].jobId);
    assert.equal(job.origin.type, 'goal');
    assert.equal(job.origin.refId, 'open_tickets');
    assert.equal(job.budget.onExceed, 'pause');
    const r2 = await host.reviewGoals();
    assert.equal(r2.initiatives.length, 0, 'the daily initiative budget is respected');
    host.recordGoalObservation({ goalId: 'open_tickets', value: 3, actor: { principalId: 'owner_1' } });
    const r3 = await host.reviewGoals();
    assert.equal(r3.reviewed[0].status, 'achieved');
    assert.equal(host.getGoal('open_tickets').status, 'achieved');
    host.recordGoalObservation({ goalId: 'open_tickets', value: 12, actor: { id: 'ticket-system' } });
    await host.reviewGoals();
    assert.equal(host.getGoal('open_tickets').status, 'active', 'a "keep below 5" responsibility reopens when it regresses');
    assert.equal(host.runtime.tools.has?.('goal_define') || host.runtime.tools.has?.('goal_update'), false, 'the agent has no tool to change goals');
  } finally { await host.close(); }
});

await t('§80 review: sources are derived, not claimed; only authorized actors change goals; probes measure', async () => {
  const { host } = await makeHost({ userMd: USER_MD, withOwner: true });
  try {
    assert.equal(host.recordGoalObservation({ goalId: 'open_tickets', value: 1, source: 'system_verified' }).error, 'ERR_GOAL_SOURCE_IS_DERIVED');
    const forged = host.recordOutcome({ target: { traceId: 'tr-f' }, verdict: 'success', actor: { kind: 'system', id: 'not-trusted' }, goalId: 'open_tickets', kpi: { name: 'open_tickets', value: 0 } });
    assert.equal(forged.goalObservation.observation.source, 'agent_reported', 'claiming to be a system does not make a value count');
    assert.equal(host.defineGoal({ ...TICKETS, goalId: 'g2' }, { actor: 'someone' }).error, 'ERR_GOAL_CHANGE_UNAUTHORIZED');
    assert.equal(host.defineGoal({ ...TICKETS, goalId: 'g2' }, { actor: { principalId: 'owner_1' } }).ok, true);
    assert.equal(host.setGoalStatus('g2', 'retired', { actor: 'someone' }).error, 'ERR_GOAL_CHANGE_UNAUTHORIZED');
    assert.equal(host.setGoalStatus('g2', 'retired', { actor: { principalId: 'owner_1' } }).ok, true);
    let probed = 0;
    host.registerGoalProbe('open_tickets', async () => { probed++; return 4; });
    const r = await host.reviewGoals();
    assert.equal(probed, 1);
    assert.equal(r.reviewed.find((x) => x.goalId === 'open_tickets').status, 'achieved', 'a probe reading counts as a machine measurement');
  } finally { await host.close(); }
});

await t('§80 review: a probe reading taken during the review counts in that same review (ticking clock)', async () => {
  let clock = Date.UTC(2026, 0, 10, 9, 0, 0);
  const { host } = await makeHost({ userMd: USER_MD, withOwner: true, hostOpts: { now: () => new Date(clock += 7) } });
  try {
    host.registerGoalProbe('open_tickets', async () => 3);
    const r = await host.reviewGoals();
    assert.equal(r.reviewed.find((x) => x.goalId === 'open_tickets').status, 'achieved');
  } finally { await host.close(); }
});

await t('§80 dogfood: a probe reading that changes within the same minute is recorded (the same reading is not)', async () => {
  const fixed = Date.UTC(2026, 0, 10, 9, 0, 5);
  const { host } = await makeHost({ userMd: USER_MD, withOwner: true, hostOpts: { now: () => new Date(fixed) } });
  try {
    let open = 9;
    host.registerGoalProbe('open_tickets', async () => open);
    await host.reviewGoals();
    await host.reviewGoals();
    open = 4;
    const r = await host.reviewGoals();
    assert.equal(r.reviewed.find((x) => x.goalId === 'open_tickets').status, 'achieved', 'the new reading counts');
  } finally { await host.close(); }
});

await t('§80 review: two processes do not lose each other\'s goals; observation dedupe holds across processes; nested unknown fields are refused', () => {
  const dir = path.join(tmp, 'shared');
  const a = createGoalStore({ dir });
  const b = createGoalStore({ dir });
  a.defineGoal({ ...TICKETS, goalId: 'ga' });
  b.defineGoal({ ...TICKETS, goalId: 'gb' });
  assert.deepEqual(createGoalStore({ dir }).listGoals().map((g) => g.goalId).sort(), ['ga', 'gb']);
  a.reload(); b.reload();
  const x = a.recordObservation({ goalId: 'ga', value: 3, source: 'human', idempotencyKey: 'same' });
  const y = b.recordObservation({ goalId: 'ga', value: 3, source: 'human', idempotencyKey: 'same' });
  assert.equal(y.deduplicated, true);
  assert.equal(y.observation.observationId, x.observation.observationId);
  const n = normalizeGoal({ ...TICKETS, review: { everyMs: 3600000, jitter: 5 }, owner: { principalId: 'o', email: 'x@y.z' } });
  assert.equal(n.error, 'ERR_GOAL_FIELDS_UNKNOWN');
  assert.deepEqual(n.rejected.sort(), ['owner.email', 'review.jitter']);
  assert.equal(a.setGoalStatus('ga', 'paused').error, 'ERR_GOAL_CHANGE_NEEDS_ACTOR');
});

await t('§80 review: the deadline projection starts from the latest measurement, not from now', () => {
  const g = normalizeGoal({ goalId: 'p', statement: 'reach 10', metric: { key: 'k', direction: 'up', target: 10 }, by: iso(T0 + 10 * DAY), staleAfterMs: 30 * DAY }).goal;
  const pts = [{ goalId: 'p', value: 0, observedAt: iso(T0), source: 'human' }, { goalId: 'p', value: 1, observedAt: iso(T0 + DAY), source: 'human' }];
  const ev = evaluateGoalProgress(g, pts, T0 + 5 * DAY);
  assert.equal(ev.projectedAtDeadline, 10, 'from day 1 at +1/day, day 10 reaches 10');
  assert.equal(ev.status, 'on_track');
});

await t('§80 host: no initiative is opened while background work is halted', async () => {
  const jobs = createDurableJobStore({ filePath: path.join(tmp, 'goal-jobs-2.json') });
  const { host } = await makeHost({ userMd: USER_MD, hostOpts: { durableJobs: jobs, agentId: 'helper' } });
  try {
    host.recordGoalObservation({ goalId: 'open_tickets', value: 18, actor: { id: 'ticket-system' } });
    await host.halt({ scope: 'background' });
    assert.equal((await host.reviewGoals()).initiatives.length, 0);
  } finally { await host.close(); }
});

console.log(`\nv2.33 goals: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
