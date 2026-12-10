// SCROLL 2.33 — persistent goals (§80, `scroll-goal/v1`, `scroll-goal-observation/v1`).
//
// A persistent agent works toward an outcome, not a task: "keep open tickets at or below 5",
// "grow weekly sign-ups to 200". A goal has a metric, a target, an optional deadline, a review
// cadence and a budget. Progress is measured from observations over time.
//
// The rule that matters: only observations from a machine (`system_verified`, e.g. a probe that
// reads the ticket system) or a person (`human`) count toward "achieved". What the agent says
// about its own progress (`agent_reported`) is shown but never counted, and the agent cannot
// change a goal's target — the owner can, and every change is audited. This is the machine-level
// answer to an agent that reports success instead of producing it.
//
// Pure evaluation (`evaluateGoalProgress`) + a small store: goals in one JSON file (atomic
// writes), observations append-only on the hash-chained audit log. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createAuditChain, withShortFileLockSync } from './chat-telemetry.js';
import { redactText } from './redact.js';

export const GOAL_SCHEMA = 'scroll-goal/v1';
export const GOAL_OBSERVATION_SCHEMA = 'scroll-goal-observation/v1';
export const GOAL_STATUSES = Object.freeze(['active', 'paused', 'achieved', 'retired']);
export const GOAL_PROGRESS = Object.freeze(['on_track', 'behind', 'at_risk', 'achieved', 'stale', 'no_data']);
export const GOAL_OBSERVATION_SOURCES = Object.freeze(['system_verified', 'human', 'agent_reported']);
export const GOAL_COUNTED_SOURCES_DEFAULT = Object.freeze(['system_verified', 'human']);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const GOAL_FIELDS = new Set(['schema', 'goalId', 'statement', 'metric', 'by', 'review', 'budget', 'owner', 'status', 'countsTowardAchieved', 'staleAfterMs', 'initiatives']);
const METRIC_FIELDS = new Set(['key', 'unit', 'direction', 'target', 'baseline', 'band']);
const NESTED_FIELDS = { review: new Set(['everyMs', 'cron', 'timezone']), budget: new Set(['maxUsdPerDay', 'maxInitiativesPerDay']), owner: new Set(['principalId']) };
const DAY = 86_400_000;

function fail(code, extra = {}) { return { ok: false, error: code, ...extra }; }
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Validate a goal definition. Unknown fields are refused (§28). */
export function normalizeGoal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('ERR_GOAL_INVALID');
  const rejected = Object.keys(raw).filter((k) => !GOAL_FIELDS.has(k));
  if (rejected.length) return fail('ERR_GOAL_FIELDS_UNKNOWN', { rejected });
  if (raw.schema != null && raw.schema !== GOAL_SCHEMA) return fail('ERR_GOAL_SCHEMA', { expected: GOAL_SCHEMA });
  if (!ID_RE.test(String(raw.goalId || ''))) return fail('ERR_GOAL_ID');
  const statement = redactText(String(raw.statement || '').trim()).slice(0, 500);
  if (!statement) return fail('ERR_GOAL_STATEMENT');
  const m = raw.metric && typeof raw.metric === 'object' ? raw.metric : null;
  if (!m) return fail('ERR_GOAL_METRIC');
  const nested = Object.keys(m).filter((k) => !METRIC_FIELDS.has(k)).map((k) => `metric.${k}`);
  for (const [k, allowed] of Object.entries(NESTED_FIELDS)) {
    const v = raw[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const nk of Object.keys(v)) if (!allowed.has(nk)) nested.push(`${k}.${nk}`);
  }
  if (nested.length) return fail('ERR_GOAL_FIELDS_UNKNOWN', { rejected: nested });
  if (!ID_RE.test(String(m.key || ''))) return fail('ERR_GOAL_METRIC_KEY');
  const direction = String(m.direction || '');
  if (!['up', 'down', 'band'].includes(direction)) return fail('ERR_GOAL_METRIC_DIRECTION', { allowed: ['up', 'down', 'band'] });
  let band = null;
  if (direction === 'band') {
    if (!Array.isArray(m.band) || m.band.length !== 2 || !m.band.every((x) => Number.isFinite(Number(x))) || Number(m.band[0]) > Number(m.band[1])) return fail('ERR_GOAL_METRIC_BAND');
    band = [Number(m.band[0]), Number(m.band[1])];
  } else if (!Number.isFinite(num(m.target))) {
    return fail('ERR_GOAL_METRIC_TARGET');
  }
  if (m.baseline != null && !Number.isFinite(num(m.baseline))) return fail('ERR_GOAL_METRIC_BASELINE');
  const by = raw.by != null ? new Date(raw.by) : null;
  if (by && Number.isNaN(by.getTime())) return fail('ERR_GOAL_BY');
  const review = raw.review && typeof raw.review === 'object' ? raw.review : {};
  const everyMs = review.everyMs != null ? Number(review.everyMs) : null;
  if (everyMs != null && !(everyMs >= 60_000)) return fail('ERR_GOAL_REVIEW', { min: '60000 ms' });
  const status = raw.status != null ? String(raw.status) : 'active';
  if (!GOAL_STATUSES.includes(status)) return fail('ERR_GOAL_STATUS', { allowed: GOAL_STATUSES });
  const counts = Array.isArray(raw.countsTowardAchieved) ? raw.countsTowardAchieved.map(String) : [...GOAL_COUNTED_SOURCES_DEFAULT];
  if (counts.includes('agent_reported')) return fail('ERR_GOAL_SELF_REPORT_CANNOT_COUNT');
  if (!counts.length || !counts.every((c) => GOAL_COUNTED_SOURCES_DEFAULT.includes(c))) return fail('ERR_GOAL_COUNTED_SOURCES', { allowed: GOAL_COUNTED_SOURCES_DEFAULT });
  const budget = raw.budget && typeof raw.budget === 'object' ? raw.budget : {};
  for (const k of ['maxUsdPerDay', 'maxInitiativesPerDay']) {
    if (budget[k] != null && !(Number(budget[k]) >= 0)) return fail('ERR_GOAL_BUDGET', { field: `budget.${k}` });
  }
  const staleAfterMs = raw.staleAfterMs != null ? Number(raw.staleAfterMs) : (everyMs ? everyMs * 3 : 2 * DAY);
  if (!(staleAfterMs >= 60_000)) return fail('ERR_GOAL_STALE_AFTER');
  return {
    ok: true,
    goal: {
      schema: GOAL_SCHEMA,
      goalId: String(raw.goalId),
      statement,
      metric: {
        key: String(m.key),
        ...(m.unit != null ? { unit: String(m.unit).slice(0, 40) } : {}),
        direction,
        ...(direction === 'band' ? { band } : { target: Number(m.target) }),
        ...(m.baseline != null ? { baseline: Number(m.baseline) } : {}),
      },
      ...(by ? { by: by.toISOString() } : {}),
      review: { ...(everyMs ? { everyMs } : {}), ...(review.cron ? { cron: String(review.cron) } : {}), ...(review.timezone ? { timezone: String(review.timezone) } : {}) },
      budget: { ...(budget.maxUsdPerDay != null ? { maxUsdPerDay: Number(budget.maxUsdPerDay) } : {}), ...(budget.maxInitiativesPerDay != null ? { maxInitiativesPerDay: Number(budget.maxInitiativesPerDay) } : {}) },
      ...(raw.owner && typeof raw.owner === 'object' && raw.owner.principalId ? { owner: { principalId: String(raw.owner.principalId).slice(0, 120) } } : {}),
      status,
      countsTowardAchieved: counts,
      staleAfterMs,
      initiatives: raw.initiatives === true,
    },
  };
}

function meets(goal, value) {
  const m = goal.metric;
  if (m.direction === 'up') return value >= m.target;
  if (m.direction === 'down') return value <= m.target;
  return value >= m.band[0] && value <= m.band[1];
}

/** Least-squares slope (units per day) over [t, v] points; null with fewer than 2 points. */
function slopePerDay(points) {
  if (points.length < 2) return null;
  const xs = points.map((p) => p.t / DAY);
  const ys = points.map((p) => p.v);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num2 = 0; let den = 0;
  for (let i = 0; i < xs.length; i++) { num2 += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den ? num2 / den : null;
}

/**
 * Pure progress evaluation. Only observations whose source is in goal.countsTowardAchieved are
 * used for status and trend; self-reported values are returned separately for display.
 */
export function evaluateGoalProgress(goal, observations = [], nowMs = Date.now()) {
  const counted = observations
    .filter((o) => o && o.goalId === goal.goalId && goal.countsTowardAchieved.includes(o.source) && Number.isFinite(Number(o.value)))
    .map((o) => ({ t: Date.parse(o.observedAt), v: Number(o.value), source: o.source }))
    .filter((p) => Number.isFinite(p.t) && p.t <= nowMs)
    .sort((a, b) => a.t - b.t);
  const self = observations.filter((o) => o && o.goalId === goal.goalId && o.source === 'agent_reported').sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const base = { goalId: goal.goalId, metric: goal.metric.key, observationsCounted: counted.length, agentReportedLatest: self.length ? Number(self.at(-1).value) : null };
  if (!counted.length) return { ...base, status: 'no_data', latest: null, reason: 'no counted observation (machine or human) yet' };
  const latest = counted.at(-1);
  if (nowMs - latest.t > goal.staleAfterMs) return { ...base, status: 'stale', latest: latest.v, latestAt: new Date(latest.t).toISOString(), reason: 'the latest counted observation is older than staleAfterMs' };
  if (meets(goal, latest.v)) return { ...base, status: 'achieved', latest: latest.v, latestAt: new Date(latest.t).toISOString(), reason: 'the latest counted observation meets the target' };
  const window = counted.filter((p) => p.t >= latest.t - 14 * DAY);
  const slope = slopePerDay(window);
  const target = goal.metric.direction === 'band' ? (latest.v < goal.metric.band[0] ? goal.metric.band[0] : goal.metric.band[1]) : goal.metric.target;
  const gap = target - latest.v;
  const improving = slope != null && Math.sign(slope) === Math.sign(gap) && slope !== 0;
  let status;
  let projectedAtDeadline = null;
  if (goal.by) {
    const daysLeft = (Date.parse(goal.by) - nowMs) / DAY;
    // project from the time of the latest counted value, not from now
    const daysFromLatest = (Date.parse(goal.by) - latest.t) / DAY;
    projectedAtDeadline = slope != null ? latest.v + slope * Math.max(0, daysFromLatest) : latest.v;
    const projectedMeets = meets(goal, projectedAtDeadline);
    if (daysLeft <= 0) status = 'at_risk';
    else if (projectedMeets) status = 'on_track';
    else {
      const span = goal.metric.baseline != null ? Math.abs(target - goal.metric.baseline) || Math.abs(gap) : Math.abs(gap);
      const remainingShare = span ? Math.abs(target - projectedAtDeadline) / span : 1;
      status = remainingShare > 0.25 || !improving ? 'at_risk' : 'behind';
    }
  } else {
    status = improving ? 'on_track' : 'behind';
  }
  return { ...base, status, latest: latest.v, latestAt: new Date(latest.t).toISOString(), gap: +gap.toFixed(6), trendPerDay: slope != null ? +slope.toFixed(6) : null, ...(projectedAtDeadline != null ? { projectedAtDeadline: +projectedAtDeadline.toFixed(6) } : {}), reason: improving ? 'moving toward the target' : 'not moving toward the target' };
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/**
 * Goal store: goals in `<dir>/goals.json`, observations and goal changes on the hash-chained
 * `<dir>/goal-observations.jsonl`.
 */
export function createGoalStore({ dir = null, now = () => new Date() } = {}) {
  const goalsFile = dir ? path.join(dir, 'goals.json') : null;
  const obsFile = dir ? path.join(dir, 'goal-observations.jsonl') : null;
  const chain = createAuditChain({ filePath: obsFile });
  let memGoals = {};
  let memObs = [];
  let obsSize = -1;
  const obsKeys = new Set();

  // Goals are read once and kept in memory (no file call on the turn path); writes through this
  // store update both. reload() picks up changes made by another process.
  function loadGoalsFromDisk() {
    if (!goalsFile) return memGoals;
    try { return fs.existsSync(goalsFile) ? (JSON.parse(fs.readFileSync(goalsFile, 'utf8')).goals || {}) : {}; } catch { return {}; }
  }
  let goalsCache = loadGoalsFromDisk();
  function readGoals() { return { ...goalsCache }; }
  // Read-modify-write under a file lock, re-reading inside it, so two processes cannot lose
  // each other's changes.
  function mutateGoals(fn) {
    const run = () => {
      const goals = loadGoalsFromDisk();
      const out = fn(goals);
      if (out && out.write === false) return out;
      if (goalsFile) writeAtomic(goalsFile, { schema: 'scroll-goal-store/v1', goals });
      else memGoals = goals;
      goalsCache = loadGoalsFromDisk();
      return out;
    };
    if (!goalsFile) return run();
    fs.mkdirSync(path.dirname(goalsFile), { recursive: true });
    return withShortFileLockSync(`${goalsFile}.lock`, run, { maxWaitMs: 3000 });
  }
  function reload() { goalsCache = loadGoalsFromDisk(); obsSize = -1; return listGoals(); }
  function rows() {
    if (!obsFile) return memObs;
    const size = fs.existsSync(obsFile) ? fs.statSync(obsFile).size : 0;
    if (size !== obsSize) {
      memObs = size ? fs.readFileSync(obsFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
      obsKeys.clear();
      for (const r of memObs) if (r.kind === 'goal_observation' && r.observation?.idempotencyKey) obsKeys.add(r.observation.idempotencyKey);
      obsSize = size;
    }
    return memObs;
  }

  /** Create or change a goal. Changing a goal's metric target or direction requires an actor. */
  function defineGoal(raw, { actor = null, source = 'api' } = {}) {
    const n = normalizeGoal(raw);
    if (!n.ok) return n;
    let prev = null;
    let targetChanged = false;
    const res = mutateGoals((goals) => {
      prev = goals[n.goal.goalId] || null;
      targetChanged = Boolean(prev && JSON.stringify(prev.metric) !== JSON.stringify(n.goal.metric));
      if (targetChanged && !actor) return { write: false, error: 'ERR_GOAL_CHANGE_NEEDS_ACTOR' };
      goals[n.goal.goalId] = { ...n.goal, definedAt: prev?.definedAt || now().toISOString(), updatedAt: now().toISOString(), source };
      return { write: true };
    });
    if (res?.error) return fail(res.error);
    const next = readGoals()[n.goal.goalId];
    chain.append({ kind: prev ? 'goal_changed' : 'goal_defined', goalId: next.goalId, actor: actor ? String(actor).slice(0, 120) : null, source, metric: next.metric, ...(next.by ? { by: next.by } : {}) });
    const stored = readGoals()[next.goalId];
    if (!stored) return fail('ERR_GOAL_NOT_PERSISTED');
    return { ok: true, goal: stored, created: !prev, targetChanged: Boolean(targetChanged) };
  }

  function setGoalStatus(goalId, status, { actor = null } = {}) {
    if (!GOAL_STATUSES.includes(status)) return fail('ERR_GOAL_STATUS', { allowed: GOAL_STATUSES });
    if (!actor) return fail('ERR_GOAL_CHANGE_NEEDS_ACTOR');
    const res = mutateGoals((goals) => {
      if (!goals[goalId]) return { write: false, error: 'ERR_GOAL_NOT_FOUND' };
      goals[goalId] = { ...goals[goalId], status, updatedAt: now().toISOString() };
      return { write: true };
    });
    if (res?.error) return fail(res.error);
    chain.append({ kind: 'goal_status', goalId, status, actor: String(actor).slice(0, 120) });
    return { ok: true, goal: readGoals()[goalId] };
  }

  function getGoal(goalId) { return readGoals()[goalId] || null; }
  function listGoals({ status = null } = {}) { return Object.values(readGoals()).filter((g) => !status || g.status === status); }

  /** Append one observation; a duplicate idempotencyKey is returned, not written twice. */
  function recordObservation({ goalId, value, observedAt = null, source, ref = null, idempotencyKey = null } = {}) {
    const goal = getGoal(String(goalId || ''));
    if (!goal) return fail('ERR_GOAL_NOT_FOUND');
    if (!GOAL_OBSERVATION_SOURCES.includes(source)) return fail('ERR_GOAL_OBSERVATION_SOURCE', { allowed: GOAL_OBSERVATION_SOURCES });
    if (!Number.isFinite(Number(value))) return fail('ERR_GOAL_OBSERVATION_VALUE');
    const at = observedAt != null ? new Date(observedAt) : now();
    if (Number.isNaN(at.getTime())) return fail('ERR_GOAL_OBSERVATION_AT');
    if (idempotencyKey != null && !ID_RE.test(String(idempotencyKey))) return fail('ERR_GOAL_OBSERVATION_KEY');
    rows();
    if (idempotencyKey && obsKeys.has(String(idempotencyKey))) {
      const existing = memObs.find((r) => r.observation?.idempotencyKey === String(idempotencyKey));
      return { ok: true, deduplicated: true, observation: existing?.observation || null };
    }
    const observation = {
      schema: GOAL_OBSERVATION_SCHEMA,
      observationId: `obs_${crypto.randomBytes(8).toString('hex')}`,
      goalId: goal.goalId,
      value: Number(value),
      observedAt: at.toISOString(),
      source,
      ...(ref != null ? { ref: redactText(typeof ref === 'string' ? ref : JSON.stringify(ref)).slice(0, 300) } : {}),
      ...(idempotencyKey ? { idempotencyKey: String(idempotencyKey) } : {}),
      counted: goal.countsTowardAchieved.includes(source),
      recordedAt: now().toISOString(),
    };
    const appended = chain.append({ kind: 'goal_observation', observation }, observation.idempotencyKey ? { dedupe: (r) => r?.kind === 'goal_observation' && r.observation?.idempotencyKey === observation.idempotencyKey } : {});
    if (appended.duplicate) { rows(); return { ok: true, deduplicated: true, observation: appended.observation }; }
    if (!obsFile) memObs.push({ kind: 'goal_observation', observation });
    if (observation.idempotencyKey) obsKeys.add(observation.idempotencyKey);
    const stored = rows().find((r) => r.observation?.observationId === observation.observationId);
    if (!stored) return fail('ERR_GOAL_OBSERVATION_NOT_PERSISTED');
    return { ok: true, deduplicated: false, observation: stored.observation };
  }

  function listObservations(goalId, { since = null } = {}) {
    const sinceMs = since ? Date.parse(since) : null;
    return rows().filter((r) => r.kind === 'goal_observation' && r.observation.goalId === goalId && (sinceMs == null || Date.parse(r.observation.observedAt) >= sinceMs)).map((r) => r.observation);
  }

  function evaluate(goalId, nowMs = now().getTime()) {
    const goal = getGoal(goalId);
    if (!goal) return fail('ERR_GOAL_NOT_FOUND');
    return { ok: true, ...evaluateGoalProgress(goal, listObservations(goalId), nowMs) };
  }

  return { defineGoal, setGoalStatus, getGoal, listGoals, recordObservation, listObservations, evaluate, reload, files: { goalsFile, obsFile } };
}
