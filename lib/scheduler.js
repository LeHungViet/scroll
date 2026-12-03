// SCROLL 2.0 -- §49 Timezone-Aware Cron, Heartbeat & Reminder Scheduler.
//
// Features:
//   - Standard 5-field cron expressions (`min hour dom month dow`) evaluated in any IANA timezone
//     (e.g. `Asia/Ho_Chi_Minh`, `UTC`, `America/New_York`) via native `Intl.DateTimeFormat`.
//   - Interval (`everyMs`) and one-shot (`at` ISO timestamp) reminders.
//   - Atomic `0600` JSON persistence outside git.
//   - Exponential backoff on transient / 429 failures.
//   - Global kill-switch (`paused`) and per-job `maxDailyRuns` budget ceiling.
//   - Owner DM authority: `canManageJob(actor, job)` permits a verified `owner`/`admin` in DM
//     to inspect, pause, edit, or delete ANY group's scheduled job.
//
// Zero runtime dependencies. Node >= 20 built-ins only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  parseCronExpression,
  parseCron,
  zonedParts,
  matchesCron,
  computeNextOccurrence,
  evaluateMisfireDecision,
} from './scheduler-pure.js';

export {
  parseCronExpression,
  parseCron,
  zonedParts,
  matchesCron,
  computeNextOccurrence,
  evaluateMisfireDecision,
};

export const SCHEDULER_SCHEMA = 'scroll-scheduler/1';
export const SCHEDULER_DELIVERY_MODES = Object.freeze([
  'direct',
  'pool',
  'trigger',
  'anchor',
  'immediate',
]);

function normalizeDeliveryMode(mode, fallback = 'direct') {
  const val = String(mode ?? fallback).trim().toLowerCase();
  if (!SCHEDULER_DELIVERY_MODES.includes(val)) {
    throw new Error(`invalid_delivery_mode:${val}`);
  }
  return val;
}

function writeAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
}

export function canManageJob(actor, job) {
  if (!actor || !job) return false;
  const roles = Array.isArray(actor.roles) ? actor.roles.map((r) => String(r).toLowerCase()) : [];
  const isOwnerOrAdmin = roles.includes('owner') || roles.includes('admin');
  // Verified owner/admin in DM can manage ANY job (including group crons)
  if (actor.isInternal && isOwnerOrAdmin && actor.isDm) return true;
  // Owner/admin in same chat or explicit job creator
  if (actor.isInternal && isOwnerOrAdmin) return true;
  if (actor.isInternal && actor.id && job.ownerId && actor.id === job.ownerId) return true;
  return false;
}

export function createScheduler({
  filePath = null,
  defaultTz = 'UTC',
  clock = () => Date.now(),
  onTrigger = null,
  budgetGovernor = null,
  precheck = null,
  defaultServiceTier = 'standard',
  tickIntervalMs = 15_000,
  baseRetryMs = 30_000,
  maxRetryMs = 600_000,
} = {}) {
  const absPath = filePath ? path.resolve(filePath) : null;
  let timer = null;
  const runningJobs = new Set();
  const precheckHandlers = new Map();

  function registerPrecheck(key, fn) {
    if (!key || typeof fn !== 'function') {
      throw new Error('registerPrecheck: key and function are required');
    }
    precheckHandlers.set(String(key), fn);
    return { ok: true, key: String(key) };
  }

  function empty() {
    return { schema: SCHEDULER_SCHEMA, paused: false, jobs: {} };
  }

  function load() {
    if (!absPath || !fs.existsSync(absPath)) return empty();
    const raw = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    return {
      schema: raw.schema || SCHEDULER_SCHEMA,
      paused: Boolean(raw.paused),
      jobs: raw.jobs && typeof raw.jobs === 'object' ? { ...raw.jobs } : {},
    };
  }

  let state = load();

  function persist() {
    if (absPath) writeAtomic(absPath, state);
  }

  function validateTz(tz) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; }
    catch { throw new Error(`invalid_timezone:${tz}`); }
  }

  function addJob({
    id = null,
    name = 'Scheduled job',
    cron = null,
    everyMs = null,
    at = null,
    tz = defaultTz,
    targetChatId = null,
    agentName = null,
    prompt = '',
    enabled = true,
    maxDailyRuns = 24,
    maxRetries = 3,
    ownerId = null,
    budgetBucket = 'background',
    serviceTier = defaultServiceTier,
    precheckKey = null,
    deliveryMode = 'direct',
    deferOnFocus = false,
    metadata = {},
  } = {}) {
    const validTz = validateTz(tz || defaultTz);
    const validDeliveryMode = normalizeDeliveryMode(deliveryMode, 'direct');
    if (!cron && !everyMs && !at) {
      throw new Error('addJob: one of cron, everyMs, or at is required');
    }
    if (cron) parseCron(cron); // validates syntax upfront
    if (everyMs != null && (!Number.isFinite(Number(everyMs)) || Number(everyMs) < 1000)) {
      throw new Error('addJob: everyMs must be >= 1000');
    }
    if (at && Number.isNaN(Date.parse(at))) {
      throw new Error(`addJob: invalid ISO timestamp "${at}"`);
    }
    const jobId = id || `job_${crypto.randomBytes(4).toString('hex')}`;
    const nowIso = new Date(clock()).toISOString();
    const job = {
      id: jobId,
      name: String(name || jobId),
      cron: cron ? String(cron).trim() : null,
      everyMs: everyMs != null ? Number(everyMs) : null,
      at: at ? new Date(at).toISOString() : null,
      tz: validTz,
      targetChatId: targetChatId != null ? String(targetChatId) : null,
      agentName: agentName || null,
      prompt: String(prompt || ''),
      enabled: Boolean(enabled),
      maxDailyRuns: Math.max(1, Number(maxDailyRuns || 24)),
      maxRetries: Math.max(0, Number(maxRetries ?? 3)),
      ownerId: ownerId || null,
      budgetBucket: String(budgetBucket || 'background'),
      serviceTier: serviceTier ? String(serviceTier) : (defaultServiceTier || 'standard'),
      precheckKey: precheckKey ? String(precheckKey) : null,
      deliveryMode: validDeliveryMode,
      deferOnFocus: Boolean(deferOnFocus),
      metadata: metadata || {},
      createdAt: nowIso,
      updatedAt: nowIso,
      lastRunAt: null,
      lastCheckedAt: null,
      lastMinuteKey: null,
      lastStatus: null,
      lastSkipReason: null,
      lastError: null,
      dailyDateKey: null,
      dailyRuns: 0,
      dailyProbeRuns: 0,
      probeRuns: 0,
      llmRuns: 0,
      consecutiveFailures: 0,
      retryAt: null,
    };
    state.jobs[jobId] = job;
    persist();
    return { ...job };
  }

  function updateJob(id, patch = {}) {
    const cur = state.jobs[id];
    if (!cur) throw new Error(`job_not_found:${id}`);
    if (patch.cron) parseCron(patch.cron);
    if (patch.tz) validateTz(patch.tz);
    const nextDeliveryMode = patch.deliveryMode !== undefined
      ? normalizeDeliveryMode(patch.deliveryMode, cur.deliveryMode || 'direct')
      : (cur.deliveryMode || 'direct');
    const nextDeferOnFocus = patch.deferOnFocus !== undefined
      ? Boolean(patch.deferOnFocus)
      : Boolean(cur.deferOnFocus);
    const next = {
      ...cur,
      ...patch,
      deliveryMode: nextDeliveryMode,
      deferOnFocus: nextDeferOnFocus,
      id: cur.id,
      updatedAt: new Date(clock()).toISOString(),
    };
    state.jobs[id] = next;
    persist();
    return { ...next };
  }

  function removeJob(id) {
    if (!state.jobs[id]) return { ok: false, removed: false };
    delete state.jobs[id];
    persist();
    return { ok: true, removed: true };
  }

  function getJob(id) {
    return state.jobs[id] ? { ...state.jobs[id] } : null;
  }

  function listJobs({ chatId = null, agentName = null, enabledOnly = false } = {}) {
    return Object.values(state.jobs)
      .filter((j) => (!chatId || j.targetChatId === String(chatId))
        && (!agentName || j.agentName === agentName)
        && (!enabledOnly || j.enabled))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((j) => ({ ...j }));
  }

  function setPaused(paused) {
    state.paused = Boolean(paused);
    persist();
    return { paused: state.paused };
  }

  function isJobDue(job, nowMs) {
    if (!job.enabled) return { due: false, reason: 'disabled' };
    if (runningJobs.has(job.id)) return { due: false, reason: 'running' };
    const parts = zonedParts(nowMs, job.tz || defaultTz);
    const runsToday = job.dailyDateKey === parts.dateKey ? Number(job.dailyRuns || 0) : 0;
    if (runsToday >= Number(job.maxDailyRuns || 24)) {
      return { due: false, reason: 'daily_budget_cap' };
    }
    // Retry window takes precedence when a previous attempt failed
    if (job.retryAt) {
      const retryMs = Date.parse(job.retryAt);
      if (Number.isFinite(retryMs) && nowMs >= retryMs) {
        return { due: true, reason: 'retry', parts };
      }
      return { due: false, reason: 'retry_backoff' };
    }
    if (job.at) {
      const atMs = Date.parse(job.at);
      if (!job.lastRunAt && Number.isFinite(atMs) && nowMs >= atMs) {
        return { due: true, reason: 'oneshot', parts };
      }
      return { due: false, reason: 'oneshot_not_due' };
    }
    if (job.everyMs) {
      const lastRunMs = job.lastRunAt ? Date.parse(job.lastRunAt) : 0;
      const lastChkMs = job.lastCheckedAt ? Date.parse(job.lastCheckedAt) : 0;
      const lastMs = Math.max(Number.isFinite(lastRunMs) ? lastRunMs : 0, Number.isFinite(lastChkMs) ? lastChkMs : 0);
      if (!lastMs || nowMs - lastMs >= job.everyMs) {
        return { due: true, reason: 'interval', parts };
      }
      return { due: false, reason: 'interval_wait' };
    }
    if (job.cron) {
      if (job.lastMinuteKey === parts.minuteKey) return { due: false, reason: 'already_ran_minute' };
      const parsed = parseCron(job.cron);
      if (matchesCron(parsed, nowMs, job.tz || defaultTz)) {
        return { due: true, reason: 'cron', parts };
      }
    }
    return { due: false, reason: 'not_matched' };
  }

  async function executeJob(job, reason, parts, handler, { precheckFn = null } = {}) {
    runningJobs.add(job.id);
    const live = state.jobs[job.id];
    const nowIso = new Date(clock()).toISOString();
    const effectiveBucket = live.budgetBucket || 'background';
    const effectiveTier = live.serviceTier || defaultServiceTier || 'standard';
    const effectiveDeliveryMode = live.deliveryMode || 'direct';
    const effectiveDeferOnFocus = Boolean(live.deferOnFocus);
    try {
      // 1. 0-LLM deterministic pre-check gate: skip idle ticks with zero LLM calls and zero dailyRuns burn
      const activePrecheck = precheckFn
        || (live.precheckKey ? precheckHandlers.get(live.precheckKey) : null)
        || precheckHandlers.get(live.id)
        || precheck;
      let precheckData = null;
      if (typeof activePrecheck === 'function') {
        const pr = await Promise.resolve(activePrecheck({ ...live }, {
          reason,
          parts,
          deliveryMode: effectiveDeliveryMode,
          deferOnFocus: effectiveDeferOnFocus,
        }));
        const shouldRun = pr === true || (pr && typeof pr === 'object' && pr.run !== false);
        if (!shouldRun) {
          const skipReason = (pr && typeof pr === 'object' && pr.reason) ? String(pr.reason) : 'precheck_no_change';
          if (live.dailyDateKey !== parts.dateKey) {
            live.dailyDateKey = parts.dateKey;
            live.dailyRuns = 0;
            live.dailyProbeRuns = 0;
          }
          live.probeRuns = Number(live.probeRuns || 0) + 1;
          live.dailyProbeRuns = Number(live.dailyProbeRuns || 0) + 1;
          live.lastCheckedAt = nowIso;
          live.lastMinuteKey = parts.minuteKey;
          live.lastStatus = 'skipped_precheck';
          live.lastSkipReason = skipReason;
          live.updatedAt = new Date(clock()).toISOString();
          persist();
          return {
            jobId: live.id,
            ok: true,
            skipped: true,
            reason: skipReason,
            probeRuns: live.probeRuns,
            dailyProbeRuns: live.dailyProbeRuns,
          };
        }
        if (pr && typeof pr === 'object' && 'data' in pr) precheckData = pr.data;
      }

      // 2. Budget Governor pre-flight gate (enforces background sub-cap, daily cap, monthly cap)
      if (budgetGovernor && typeof budgetGovernor.checkBeforeCall === 'function') {
        const bChk = budgetGovernor.checkBeforeCall({
          conversationId: live.targetChatId || `cron:${live.id}`,
          bucket: effectiveBucket,
          serviceTier: effectiveTier,
        });
        if (!bChk.ok) {
          live.lastCheckedAt = nowIso;
          live.lastMinuteKey = parts.minuteKey;
          live.lastStatus = 'skipped_budget';
          live.lastSkipReason = bChk.reason;
          live.updatedAt = new Date(clock()).toISOString();
          persist();
          return { jobId: live.id, ok: true, skipped: true, reason: bChk.reason, budget: bChk };
        }
      }

      if (live.dailyDateKey !== parts.dateKey) {
        live.dailyDateKey = parts.dateKey;
        live.dailyRuns = 0;
        live.dailyProbeRuns = 0;
      }
      live.dailyRuns += 1;
      live.llmRuns = Number(live.llmRuns || 0) + 1;
      live.lastRunAt = nowIso;
      live.lastCheckedAt = nowIso;
      live.lastMinuteKey = parts.minuteKey;
      live.lastSkipReason = null;
      live.retryAt = null;
      persist();

      const out = typeof handler === 'function'
        ? await handler({ ...live }, {
            reason,
            parts,
            serviceTier: effectiveTier,
            budgetBucket: effectiveBucket,
            deliveryMode: effectiveDeliveryMode,
            deferOnFocus: effectiveDeferOnFocus,
            precheckData,
          })
        : null;
      live.lastStatus = 'ok';
      live.lastError = null;
      live.consecutiveFailures = 0;
      if (live.at && !live.cron && !live.everyMs) {
        live.enabled = false; // one-shot completes once
      }
      live.updatedAt = new Date(clock()).toISOString();
      persist();
      return {
        jobId: live.id,
        ok: true,
        output: out,
        serviceTier: effectiveTier,
        budgetBucket: effectiveBucket,
        deliveryMode: effectiveDeliveryMode,
        deferOnFocus: effectiveDeferOnFocus,
        llmRuns: live.llmRuns,
      };
    } catch (err) {
      const msg = String(err?.message || err);
      live.lastStatus = 'error';
      live.lastError = msg.slice(0, 300);
      live.consecutiveFailures = Number(live.consecutiveFailures || 0) + 1;
      if (live.consecutiveFailures <= Number(live.maxRetries ?? 3)) {
        const delay = err?.retryAfterMs
          ? Math.max(1000, Number(err.retryAfterMs))
          : Math.min(maxRetryMs, baseRetryMs * Math.pow(2, live.consecutiveFailures - 1));
        live.retryAt = new Date(clock() + delay).toISOString();
      } else {
        live.retryAt = null;
      }
      live.updatedAt = new Date(clock()).toISOString();
      persist();
      return { jobId: live.id, ok: false, error: msg, retryAt: live.retryAt };
    } finally {
      runningJobs.delete(job.id);
    }
  }

  async function tick({ handler = onTrigger, precheck: tickPrecheck = null } = {}) {
    if (state.paused) return { paused: true, triggered: [], skipped: [] };
    const nowMs = clock();
    const triggered = [];
    const skipped = [];
    for (const job of Object.values(state.jobs)) {
      const check = isJobDue(job, nowMs);
      if (!check.due) {
        if (check.reason === 'daily_budget_cap' || check.reason === 'retry_backoff') {
          skipped.push({ jobId: job.id, reason: check.reason });
        }
        continue;
      }
      const res = await executeJob(job, check.reason, check.parts, handler, { precheckFn: tickPrecheck });
      if (res && res.skipped) {
        skipped.push({ jobId: res.jobId, reason: res.reason, ...(res.budget ? { budget: res.budget } : {}) });
      } else {
        triggered.push(res);
      }
    }
    return { paused: false, triggered, skipped };
  }

  function start({ handler = onTrigger, precheck: startPrecheck = null } = {}) {
    if (timer) return;
    timer = setInterval(() => {
      tick({ handler, precheck: startPrecheck }).catch(() => {});
    }, Math.max(1000, Number(tickIntervalMs || 15_000)));
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    filePath: absPath,
    get paused() { return state.paused; },
    addJob,
    updateJob,
    removeJob,
    getJob,
    listJobs,
    setPaused,
    registerPrecheck,
    canManageJob,
    isJobDue,
    tick,
    start,
    stop,
  };
}
