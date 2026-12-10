// SCROLL 2.27 -- Pure zero-I/O Durable Multi-Day Job Policy & Wire Kernel (`scroll-job/v1`, `scroll-job-wire/1`).
// Zero external dependencies, ZERO filesystem, ZERO OS, ZERO path, ZERO SQLite, ZERO LLM loop (only `node:crypto`).
//
// Designed for direct consumption via `@agentpro/scroll/edge` and `@agentpro/scroll/jobs-pure`
// across multi-tenant BYOA hosts (PostgreSQL 18 + RLS + DEK) and standalone SCROLL hosts alike.
import crypto from 'node:crypto';
import {
  redactTicketText,
  redactTicketPayload,
  evaluateGroupOwnerActionGate,
  computeTicketSpecHash,
} from './tickets-pure.js';
import {
  normalizeScrollLocale,
  foldUnicodeText,
  formatJobMessage,
  getLocalePatterns,
} from './job-i18n.js';

export const DURABLE_JOB_SCHEMA = 'scroll-job/v1';
export const JOB_WIRE_VERSION = 'scroll-job-wire/1';

export const DURABLE_JOB_STATUSES = Object.freeze([
  'queued',
  'running',
  'waiting',
  'reconciling',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);

export const DURABLE_TERMINAL_STATUSES = Object.freeze(new Set([
  'completed',
  'failed',
  'cancelled',
]));

export const DURABLE_WAIT_REASONS = Object.freeze([
  'timer',
  'requester',
  'owner_approval',
  'companion',
  'external',
  'authority',
]);

export const TEMPO_TIERS = Object.freeze([
  'micro',
  'sprint',
  'marathon',
]);

export const ASK_KINDS = Object.freeze([
  'choice',
  'text',
  'handoff',
]);

export const ASK_TARGET_ROLES = Object.freeze([
  'requester',
  'owner',
]);

export const STEERING_COMMANDS = Object.freeze([
  'clarify',
  'amend',
  'pause',
  'resume',
  'cancel',
]);

export const SPRINT_PROBE_SCHEDULE_SEC = Object.freeze([30, 60, 120, 180]);
export const MARATHON_PROBE_SCHEDULE_SEC = Object.freeze([900, 1800, 3600, 14400]);

export const DEFAULT_JOB_BUDGET = Object.freeze({
  maxSlices: 40,
  maxSlicesPerDay: 20,
  maxActiveMinutes: 60,
  maxUsd: 5.0,
  maxUsdPerDay: 2.0,
  maxConsecutiveFailures: 3,
  maxRestartsPerSlice: 2,
  maxImplicitYields: 2,
  horizonDays: 7,
  statutoryMaxDays: 90,
});

export const HARD_JOB_BUDGET_CEILING = Object.freeze({
  maxSlices: 200,
  maxSlicesPerDay: 60,
  maxActiveMinutes: 480,
  maxUsd: 250.0,
  maxUsdPerDay: 50.0,
  horizonDays: 30,
  statutoryMaxDays: 90,
});

export const JOB_WAIT_MAX_SEC = 45;
export const DEFAULT_INLINE_ASK_WAIT_SEC = 0; // D5: park immediately, never block serial queue
export const DEFAULT_MAX_ASKS_PER_HOUR = 6;
export const DEFAULT_ASK_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_NUDGES = 2;

export const SLICE_EXIT_TOOLS = Object.freeze([
  'job_yield',
  'job_ask',
  'ask_requester',
  'escalate_owner',
  'job_complete',
  'job_fail',
]);

export const SLICE_NON_EXIT_TOOLS = Object.freeze([
  'job_notify',
  'job_wait',
  'job_status',
]);

const SLICE_EXIT_TOOL_SET = new Set(SLICE_EXIT_TOOLS);
const JOB_NOTIFY_KINDS = Object.freeze(new Set(['ack_card', 'progress_edit', 'eta_slip', 'final_result']));
const ALLOWED_DIRECTIVE_TOOLS = Object.freeze(new Set([
  'job_yield',
  'job_notify',
  'job_wait',
  'ask_requester',
  'escalate_owner',
  'job_complete',
  'job_fail',
]));

const WAIT_REASON_SET = new Set(DURABLE_WAIT_REASONS);
const ASK_KIND_SET = new Set(ASK_KINDS);
const STEERING_CMD_SET = new Set(STEERING_COMMANDS);
const UNRESOLVED_EFFECT_STATUSES = Object.freeze(new Set(['dispatched', 'accepted', 'running', 'unknown']));
const FORBIDDEN_PROP_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export const DURABLE_JOB_STATUS_TRANSITIONS = Object.freeze({
  queued: Object.freeze(new Set(['running', 'waiting', 'paused', 'cancelled', 'failed'])),
  running: Object.freeze(new Set(['queued', 'waiting', 'reconciling', 'paused', 'completed', 'failed', 'cancelled'])),
  waiting: Object.freeze(new Set(['queued', 'reconciling', 'paused', 'cancelled', 'failed'])),
  reconciling: Object.freeze(new Set(['queued', 'waiting', 'failed', 'cancelled'])),
  paused: Object.freeze(new Set(['queued', 'cancelled'])),
  completed: Object.freeze(new Set([])),
  failed: Object.freeze(new Set([])),
  cancelled: Object.freeze(new Set([])),
});

export const STATUS_TRANSITIONS = DURABLE_JOB_STATUS_TRANSITIONS;

function hasUnresolvedEffectIntents(job) {
  if (!job?.effectIntents || typeof job.effectIntents !== 'object') return false;
  for (const k of Object.keys(job.effectIntents)) {
    const it = job.effectIntents[k];
    if (it && UNRESOLVED_EFFECT_STATUSES.has(it.status)) return true;
  }
  return false;
}

function clampNum(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function stableHash(value) {
  const canon = (v) => {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v)) return v.map(canon);
    if (typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
      return out;
    }
    return v;
  };
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(canon(value))).digest('hex')}`;
}

export function computeJobArgsHash(args) {
  return stableHash(args && typeof args === 'object' ? args : {});
}

export function normalizeJobBudget(raw = {}, { nowMs = Date.now() } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const statutoryLock = Boolean(src.statutoryLock);
  const maxDays = statutoryLock ? HARD_JOB_BUDGET_CEILING.statutoryMaxDays : HARD_JOB_BUDGET_CEILING.horizonDays;
  const horizonDays = Math.round(clampNum(src.horizonDays, DEFAULT_JOB_BUDGET.horizonDays, 1, maxDays));
  const maxSlices = Math.round(clampNum(src.maxSlices, DEFAULT_JOB_BUDGET.maxSlices, 1, HARD_JOB_BUDGET_CEILING.maxSlices));
  const maxSlicesPerDay = Math.round(clampNum(src.maxSlicesPerDay, DEFAULT_JOB_BUDGET.maxSlicesPerDay, 1, Math.min(maxSlices, HARD_JOB_BUDGET_CEILING.maxSlicesPerDay)));
  const maxActiveMinutes = clampNum(src.maxActiveMinutes, DEFAULT_JOB_BUDGET.maxActiveMinutes, 1, HARD_JOB_BUDGET_CEILING.maxActiveMinutes);
  const maxUsd = clampNum(src.maxUsd, DEFAULT_JOB_BUDGET.maxUsd, 0.01, HARD_JOB_BUDGET_CEILING.maxUsd);
  const maxUsdPerDay = clampNum(src.maxUsdPerDay, Math.min(DEFAULT_JOB_BUDGET.maxUsdPerDay, maxUsd), 0.01, Math.min(maxUsd, HARD_JOB_BUDGET_CEILING.maxUsdPerDay));
  const maxExpiresAtMs = nowMs + maxDays * 24 * 60 * 60 * 1000;
  const defaultExpiresAtMs = nowMs + horizonDays * 24 * 60 * 60 * 1000;
  const rawExpires = src.expiresAtMs !== undefined && src.expiresAtMs !== null && Number.isFinite(Number(src.expiresAtMs))
    ? Number(src.expiresAtMs)
    : defaultExpiresAtMs;
  const expiresAtMs = Math.max(nowMs + 60_000, Math.min(maxExpiresAtMs, rawExpires));

  return {
    maxSlices,
    usedSlices: Math.max(0, Number(src.usedSlices || 0)),
    maxSlicesPerDay,
    dailyDateKey: src.dailyDateKey || new Date(nowMs).toISOString().slice(0, 10),
    usedSlicesToday: Math.max(0, Number(src.usedSlicesToday || 0)),
    maxActiveMinutes,
    usedActiveMinutes: Math.max(0, Number(src.usedActiveMinutes || 0)),
    maxUsd,
    maxUsdPerDay,
    usedUsd: Math.max(0, Number(src.usedUsd || 0)),
    usedUsdToday: Math.max(0, Number(src.usedUsdToday || 0)),
    reservedUsd: Math.max(0, Number(src.reservedUsd || 0)),
    maxConsecutiveFailures: Math.round(clampNum(src.maxConsecutiveFailures, DEFAULT_JOB_BUDGET.maxConsecutiveFailures, 1, 10)),
    consecutiveFailures: Math.max(0, Number(src.consecutiveFailures || 0)),
    maxRestartsPerSlice: Math.round(clampNum(src.maxRestartsPerSlice, DEFAULT_JOB_BUDGET.maxRestartsPerSlice, 1, 5)),
    restartsForCurrentSlice: Math.max(0, Number(src.restartsForCurrentSlice || 0)),
    maxImplicitYields: Math.round(clampNum(src.maxImplicitYields, DEFAULT_JOB_BUDGET.maxImplicitYields, 1, 5)),
    implicitYields: Math.max(0, Number(src.implicitYields || 0)),
    horizonDays,
    expiresAtMs,
    // §12.1 (2.33): what a spend breach does to the job. 'fail' (default, 2.32 behavior) or 'pause'.
    ...(src.onExceed === 'pause' ? { onExceed: 'pause' } : {}),
    statutoryLock,
    statutoryEscalationTarget: src.statutoryEscalationTarget ? String(src.statutoryEscalationTarget) : null,
  };
}

export function evaluateJobBudget(budget, { nowMs = Date.now(), reserveUsd = 0 } = {}) {
  const b = budget || DEFAULT_JOB_BUDGET;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const slicesToday = b.dailyDateKey === today ? Number(b.usedSlicesToday || 0) : 0;
  const usdToday = b.dailyDateKey === today ? Number(b.usedUsdToday || 0) : 0;
  const effReserve = Math.max(0, Number(reserveUsd || 0));

  if (Number(b.usedSlices || 0) >= Number(b.maxSlices || DEFAULT_JOB_BUDGET.maxSlices)) {
    return { allowed: false, code: 'MAX_SLICES_REACHED', reason: `Slice budget exhausted (${b.usedSlices}/${b.maxSlices}).` };
  }
  if (slicesToday >= Number(b.maxSlicesPerDay || DEFAULT_JOB_BUDGET.maxSlicesPerDay)) {
    return { allowed: false, code: 'DAILY_SLICE_CAP_REACHED', reason: `Daily slice cap reached (${slicesToday}/${b.maxSlicesPerDay}).`, retryNextDay: true };
  }
  if (Number(b.usedActiveMinutes || 0) >= Number(b.maxActiveMinutes || DEFAULT_JOB_BUDGET.maxActiveMinutes)) {
    return { allowed: false, code: 'MAX_ACTIVE_MINUTES_REACHED', reason: `Active compute budget exhausted (${Number(b.usedActiveMinutes || 0).toFixed(1)}m/${b.maxActiveMinutes}m).` };
  }
  if (Number(b.usedUsd || 0) + Number(b.reservedUsd || 0) + effReserve > Number(b.maxUsd || DEFAULT_JOB_BUDGET.maxUsd) + 1e-9) {
    return { allowed: false, code: 'MAX_USD_REACHED', reason: `Hard USD cap reached ($${Number(b.usedUsd || 0).toFixed(2)}/$${b.maxUsd}).` };
  }
  if (usdToday + Number(b.reservedUsd || 0) + effReserve > Number(b.maxUsdPerDay || DEFAULT_JOB_BUDGET.maxUsdPerDay) + 1e-9) {
    return { allowed: false, code: 'DAILY_USD_CAP_REACHED', reason: `Daily USD cap reached ($${usdToday.toFixed(2)}/$${b.maxUsdPerDay}).`, retryNextDay: true };
  }
  if (Number(b.consecutiveFailures || 0) >= Number(b.maxConsecutiveFailures || DEFAULT_JOB_BUDGET.maxConsecutiveFailures)) {
    return { allowed: false, code: 'MAX_CONSECUTIVE_FAILURES_REACHED', reason: `Halted after ${b.consecutiveFailures} consecutive failures.` };
  }
  if (b.expiresAtMs && nowMs >= Number(b.expiresAtMs)) {
    if (b.statutoryLock) {
      return { allowed: false, code: 'STATUTORY_HORIZON_ESCALATE', reason: 'Statutory lock reached deadline; owner escalation required without silent expiry.', statutoryEscalate: true };
    }
    return { allowed: false, code: 'HORIZON_EXPIRED', reason: 'Job calendar horizon expired.' };
  }
  return { allowed: true, code: 'OK' };
}

// -- Dual-Speed Tempo Gear & Quiet Hours (Notifications ONLY, never blocks work) --
export function computeTempoTier({
  createdAtMs = 0,
  nowMs = Date.now(),
  requestedSleepSec = 0,
  hasYielded = false,
} = {}) {
  const ageMs = Math.max(0, nowMs - Number(createdAtMs || nowMs));
  const sleepSec = Math.max(0, Number(requestedSleepSec || 0));
  if (!hasYielded && ageMs < 90_000 && sleepSec <= JOB_WAIT_MAX_SEC) return 'micro';
  if (sleepSec > 15 * 60 || ageMs >= 2 * 60 * 60 * 1000) return 'marathon';
  return 'sprint';
}

export function computeNextProbeDelaySec({
  tempoTier = 'sprint',
  negativeProbes = 0,
  pollAfterSec = null,
  etaMs = null,
  nowMs = Date.now(),
  slaDeadlineMs = null,
  jitterRatio = 0,
} = {}) {
  let delaySec;
  if (Number.isFinite(Number(pollAfterSec)) && Number(pollAfterSec) > 0) {
    delaySec = Math.max(10, Math.round(Number(pollAfterSec)));
  } else if (etaMs && Number.isFinite(Number(etaMs)) && Number(etaMs) > nowMs) {
    const untilEtaSec = Math.round((Number(etaMs) - nowMs) / 1000);
    // Wake slightly before or near ETA, bounded by tier cap
    delaySec = Math.max(15, Math.min(untilEtaSec, tempoTier === 'sprint' ? 180 : 3600));
  } else {
    const ladder = tempoTier === 'marathon' ? MARATHON_PROBE_SCHEDULE_SEC : SPRINT_PROBE_SCHEDULE_SEC;
    const idx = Math.min(ladder.length - 1, Math.max(0, Math.floor(Number(negativeProbes || 0))));
    delaySec = ladder[idx];
  }

  if (jitterRatio > 0 && delaySec >= 30) {
    const spread = Math.round(delaySec * Math.min(0.25, jitterRatio));
    delaySec = Math.max(10, delaySec + spread);
  }

  if (slaDeadlineMs && Number.isFinite(Number(slaDeadlineMs)) && Number(slaDeadlineMs) > nowMs) {
    const remainingSec = Math.max(10, Math.floor((Number(slaDeadlineMs) - nowMs) / 1000));
    delaySec = Math.min(delaySec, remainingSec);
  }
  return Math.max(10, delaySec);
}

function parseHm(str, fallbackH, fallbackM) {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackH * 60 + fallbackM;
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const min = Math.max(0, Math.min(59, Number(m[2])));
  return h * 60 + min;
}

function localWallParts(nowMs, tz = 'UTC') {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = fmt.formatToParts(new Date(nowMs));
    const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: get('hour') % 24,
      minute: get('minute'),
      second: get('second'),
    };
  } catch {
    const d = new Date(nowMs);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
  }
}

function localMinutesOfDay(nowMs, tz = 'UTC') {
  const p = localWallParts(nowMs, tz);
  return p.hour * 60 + p.minute;
}

function resolveZonedWallTimeMs(year, month, day, hour, minute, tz = 'UTC', minUtcMs = null) {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 4; i++) {
    const lp = localWallParts(guess, tz);
    const localAsUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second, 0);
    const diff = localAsUtc - targetAsUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  // Probe around guess to capture BOTH occurrences of a fall-back repeated hour (and 30m DST zones) (H9)
  const exactSet = new Set();
  for (const off of [-7200_000, -3600_000, -1800_000, 0, 1800_000, 3600_000, 7200_000]) {
    const cand = Math.floor((guess + off) / 60_000) * 60_000;
    const lp = localWallParts(cand, tz);
    if (lp.year === year && lp.month === month && lp.day === day && lp.hour === hour && lp.minute === minute) {
      exactSet.add(cand);
    }
  }
  if (exactSet.size > 0) {
    const sorted = [...exactSet].sort((a, b) => a - b);
    if (minUtcMs !== null) {
      const next = sorted.find((t) => t > minUtcMs);
      return next !== undefined ? next : null;
    }
    return sorted[0];
  }
  // Spring-forward gap policy (H9): target wall time does not exist on this date.
  // Binary-search for the earliest valid minute instant where local wall time crosses >= target wall time.
  let lo = Math.floor((guess - 7200_000) / 60_000);
  let hi = Math.ceil((guess + 7200_000) / 60_000);
  const isAtOrAfterTarget = (minuteEpoch) => {
    const lp = localWallParts(minuteEpoch * 60_000, tz);
    const localAsUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, 0, 0);
    return localAsUtc >= targetAsUtc;
  };
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (isAtOrAfterTarget(mid)) hi = mid;
    else lo = mid + 1;
  }
  const firstAfterGap = lo * 60_000;
  if (minUtcMs !== null && firstAfterGap <= minUtcMs) return null;
  return firstAfterGap;
}

/**
 * Checks whether `nowMs` falls inside room-level quiet hours.
 * IMPORTANT (Council D9): Quiet hours apply ONLY to proactive human notifications/nudges;
 * Sprint/Marathon execution and 0-LLM internal probes NEVER pause for quiet hours.
 */
export function isWithinQuietHours(nowMs, quietHours = null) {
  if (!quietHours || typeof quietHours !== 'object') return false;
  if (quietHours.enabled === false) return false;
  if (!quietHours.start || !quietHours.end) return false;
  const tz = quietHours.tz || quietHours.timezone || 'UTC';
  const cur = localMinutesOfDay(nowMs, tz);
  const start = parseHm(quietHours.start, 22, 0);
  const end = parseHm(quietHours.end, 7, 30);
  if (start === end) return false;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end; // overnight window e.g. 22:00-07:30
}

export function nextNotificationWindowMs(nowMs, quietHours = null, { urgent = false } = {}) {
  if (urgent || !isWithinQuietHours(nowMs, quietHours)) return nowMs;
  const tz = quietHours.tz || quietHours.timezone || 'UTC';
  const lp = localWallParts(nowMs, tz);
  const curMin = lp.hour * 60 + lp.minute;
  const endMin = parseHm(quietHours.end, 7, 30);
  const endH = Math.floor(endMin / 60);
  const endM = endMin % 60;
  // Target calendar date in local IANA timezone (DST-safe across spring-forward gap & fall-back repeated hour)
  const addDay = curMin >= endMin ? 1 : 0;
  const targetDate = new Date(Date.UTC(lp.year, lp.month - 1, lp.day + addDay));
  let resolved = resolveZonedWallTimeMs(
    targetDate.getUTCFullYear(),
    targetDate.getUTCMonth() + 1,
    targetDate.getUTCDate(),
    endH,
    endM,
    tz,
    nowMs,
  );
  if (resolved === null || resolved <= nowMs) {
    const nextDate = new Date(Date.UTC(lp.year, lp.month - 1, lp.day + addDay + 1));
    resolved = resolveZonedWallTimeMs(
      nextDate.getUTCFullYear(),
      nextDate.getUTCMonth() + 1,
      nextDate.getUTCDate(),
      endH,
      endM,
      tz,
      nowMs,
    );
  }
  return resolved;
}

// -- Anti-Bailout Interceptor (Explicit Exit Contract First + 10-Language W24 Fallback) --
const PENDING_TOOL_STATUS_RE = /\b(pending|processing|queued|in_progress|running|accepted|not_ready|still_generating)\b/i;

export function detectPoliteBailout(replyText, {
  toolTraces = [],
  hasJobYield = false,
  hasJobAsk = false,
  hasJobComplete = false,
  hasJobFail = false,
  hasPendingToolStatus = false,
  locale = null,
  extraLocalePacks = null,
  localePacks = null,
  activeJob = null,
  requireExplicitExit = false,
} = {}) {
  if (hasJobYield || hasJobAsk || hasJobComplete || hasJobFail) {
    return { detected: false, reason: 'explicit_hook_present' };
  }

  // Layer 1 (Language-agnostic): Active running job with Explicit Exit Contract enforced
  if (requireExplicitExit && activeJob && activeJob.status === 'running') {
    return {
      detected: true,
      code: 'EXPLICIT_EXIT_CONTRACT_REQUIRED',
      reason: 'Active running job requires an explicit exit hook (job_yield | job_ask | ask_requester | escalate_owner | job_complete | job_fail); job_notify does not satisfy slice exit.',
      explicitExitRequired: true,
    };
  }

  const text = foldUnicodeText(replyText);
  if (!text) return { detected: false, reason: 'ok' };

  const tracePending = Boolean(hasPendingToolStatus) || (Array.isArray(toolTraces) && toolTraces.some((tr) => {
    const raw = typeof tr === 'string' ? tr : JSON.stringify(tr || {});
    return PENDING_TOOL_STATUS_RE.test(raw);
  }));

  const packs = extraLocalePacks || localePacks || null;
  const patterns = getLocalePatterns(locale, { extraLocalePacks: packs });
  const matchesFirstPerson = patterns.firstPersonPromise.some((re) => re.test(text));
  const matchesPendingPhrase = patterns.pendingContextPromise.some((re) => re.test(text));

  if ((matchesFirstPerson || matchesPendingPhrase) && tracePending) {
    return {
      detected: true,
      code: 'POLITE_BAILOUT_BLOCKED',
      reason: 'Model promised future follow-up after pending tool output without scheduling job_yield.',
      localesChecked: patterns.locales,
    };
  }
  if (matchesFirstPerson) {
    return {
      detected: true,
      code: 'PROMISE_WITHOUT_HOOK',
      reason: 'Model emitted future follow-up promise without an active durable hook.',
      localesChecked: patterns.locales,
    };
  }
  return { detected: false, reason: 'ok' };
}

// -- sec 63: Live Re-Authorization (`effectiveScope = snapshotScope intersect liveScope`) --
const GROUP_FORBIDDEN_CAPABILITIES = new Set(['secret_fill', 'secret_resolve', 'captcha_handoff']);

function matchesApproverPrincipal(job, cleanActor) {
  if (!cleanActor || !job?.principals?.approver) return false;
  const ap = job.principals.approver;
  if (typeof ap === 'string') return cleanActor === ap.trim();
  if (typeof ap === 'object') {
    return (ap.principalId && cleanActor === String(ap.principalId).trim())
      || (ap.externalId && cleanActor === String(ap.externalId).trim());
  }
  return false;
}

export function evaluateEffectiveAuthority({
  job,
  liveAuth = null,
  nowMs = Date.now(),
} = {}) {
  if (!job || typeof job !== 'object') {
    return { allowed: false, code: 'JOB_NOT_FOUND', parkWaitingFor: 'authority' };
  }
  const hasLiveObj = Boolean(liveAuth && typeof liveAuth === 'object');
  const live = hasLiveObj ? liveAuth : {};
  if (live.policyLookupFailed === true) {
    return { allowed: false, code: 'AUTHORITY_LOOKUP_FAILED', reason: 'Live policy check failed; failing closed.', parkWaitingFor: 'authority' };
  }
  if (live.agentPaused === true) {
    return { allowed: false, code: 'AGENT_PAUSED', reason: 'Agent is paused; suspending durable job.', parkWaitingFor: 'authority' };
  }
  if (job.authority?.expiresAtMs && nowMs >= Number(job.authority.expiresAtMs)) {
    return { allowed: false, code: 'AUTHORITY_EXPIRED', reason: 'Job authority grant expired.', parkWaitingFor: 'authority' };
  }

  const isGroup = Boolean(job.audienceRoom?.isGroup);
  const snapshotTools = Array.isArray(job.authority?.toolScope) ? job.authority.toolScope.map(String) : null;
  const liveTools = Array.isArray(live.allowedTools) ? new Set(live.allowedTools.map(String)) : null;

  if (job.authority?.ticketId && live.ticketRevoked === true) {
    return { allowed: false, code: 'TICKET_REVOKED', reason: 'Backing approval ticket was revoked or rejected.', parkWaitingFor: 'authority' };
  }

  const ownerSet = new Set((job.principals?.ownerIds || []).map(String));
  const reqId = String(job.principals?.requester?.principalId || '');
  const isOwnerRequester = Boolean(
    job.authority?.policySnapshot?.isOwnerSender === true
    || (reqId && ownerSet.has(reqId))
    || (ownerSet.size === 0 && reqId === 'owner'),
  );

  if (isGroup) {
    if (live.botInRoom === false) {
      return { allowed: false, code: 'BOT_REMOVED', reason: 'Bot is no longer a member of the originating group.', parkWaitingFor: 'authority' };
    }
    const effectivePolicy = String(live.groupPolicy || job.authority?.policySnapshot?.groupPolicy || 'owner_or_approve').toLowerCase();
    if (effectivePolicy === 'owner_dm_only') {
      return { allowed: false, code: 'POLICY_RESTRICTED', reason: 'Group policy tightened to owner_dm_only.', parkWaitingFor: 'authority' };
    }
    if (live.ownerInRoom === false) {
      return { allowed: false, code: 'OWNER_LEFT_ROOM', reason: 'Owner is no longer verified in the originating group.', parkWaitingFor: 'authority' };
    }
    if (!hasLiveObj || live.botInRoom !== true || live.ownerInRoom !== true) {
      return {
        allowed: false,
        code: 'AUTHORITY_LOOKUP_FAILED',
        reason: 'Group durable job requires verified liveAuth (botInRoom=true and ownerInRoom=true).',
        parkWaitingFor: 'authority',
      };
    }
    const ownerInRoom = true;
    const gate = evaluateGroupOwnerActionGate({
      isGroup: true,
      isOwnerSender: Boolean(job.authority?.policySnapshot?.isOwnerSender),
      ownerInRoom,
      policy: effectivePolicy,
    });
    if (gate.decision === 'deny') {
      return { allowed: false, code: 'GROUP_GATE_DENIED', reason: gate.reason, parkWaitingFor: 'authority' };
    }
    if (gate.decision === 'require_approval' && !job.authority?.ticketId) {
      return { allowed: false, code: 'APPROVAL_GRANT_REQUIRED', reason: 'Group job requires an active approved ticket grant.', parkWaitingFor: 'authority' };
    }
    if (live.ownerGroupSafe === false && job.authority?.policySnapshot?.ownerGroupSafe === true) {
      return { allowed: false, code: 'OWNER_GROUP_SAFE_REVOKED', reason: 'Companion ownerGroupSafe capability was revoked.', parkWaitingFor: 'authority' };
    }
  } else if (!isOwnerRequester) {
    // Non-owner DM job: require explicit approval ticket and forbid secrets/CAPTCHA handoff!
    if (!job.authority?.ticketId) {
      return {
        allowed: false,
        code: 'APPROVAL_GRANT_REQUIRED',
        reason: 'Non-owner DM durable job requires an active approved ticket grant.',
        parkWaitingFor: 'authority',
      };
    }
  }

  // Verify specHash integrity if ticket-backed (fail-closed if specHash exists and liveSpecHash is missing or mismatched)
  const liveSpecHash = live.liveSpecHash ?? live.approvedSpecHash ?? null;
  if (job.authority?.specHash) {
    if (!liveSpecHash) {
      return { allowed: false, code: 'AUTHORITY_LOOKUP_FAILED', reason: 'Live specHash verification missing for ticket-backed job.', parkWaitingFor: 'authority' };
    }
    if (job.authority.specHash !== liveSpecHash) {
      return { allowed: false, code: 'SPEC_HASH_MISMATCH', reason: 'Ticket specHash changed after approval.', parkWaitingFor: 'authority' };
    }
  }

  const forbidSecrets = isGroup || !isOwnerRequester;
  // Compute strict intersection: effectiveScope = snapshotScope intersect liveScope
  let effectiveTools = snapshotTools ? [...snapshotTools] : (liveTools ? [...liveTools] : []);
  if (snapshotTools && liveTools) {
    effectiveTools = snapshotTools.filter((t) => liveTools.has(t));
  }
  if (forbidSecrets) {
    effectiveTools = effectiveTools.filter((t) => !GROUP_FORBIDDEN_CAPABILITIES.has(t));
  }

  return {
    allowed: true,
    code: 'OK',
    isGroup,
    effectiveTools,
    forbidSecrets,
    forbidCaptchaHandoff: forbidSecrets,
  };
}

// -- sec 63: Requester vs Owner vs Approver vs Stranger Steering Matrix --
export function evaluateSteeringPermission({
  job,
  actorId,
  actorRole = null,
  actorChannel = null,
  commandKind = 'clarify',
  requestedCapabilities = [],
} = {}) {
  if (!job || typeof job !== 'object') {
    return { allowed: false, code: 'JOB_NOT_FOUND' };
  }
  const cmd = String(commandKind || '').trim().toLowerCase();
  if (!STEERING_CMD_SET.has(cmd)) {
    return { allowed: false, code: 'INVALID_STEERING_COMMAND' };
  }
  const cleanActor = actorId != null ? String(actorId).trim() : '';
  const ownerSet = new Set((job.principals?.ownerIds || []).map(String));
  const req = job.principals?.requester || {};
  const isOwner = actorRole === 'owner' || (cleanActor && ownerSet.has(cleanActor));
  const isApprover = !isOwner && (actorRole === 'approver' || matchesApproverPrincipal(job, cleanActor));
  const channelMatches = !actorChannel || !job.audienceRoom?.channel || String(actorChannel).trim().toLowerCase() === String(job.audienceRoom.channel).trim().toLowerCase();
  const isRequester = !isOwner && !isApprover && (
    (cleanActor && req.principalId && cleanActor === String(req.principalId))
    || (cleanActor && channelMatches && req.externalId && cleanActor === String(req.externalId))
  );

  if (isOwner) {
    return { allowed: true, effectiveRole: 'owner', requiresNewApproval: false, code: 'OK' };
  }
  if (!isApprover && !isRequester) {
    return {
      allowed: false,
      effectiveRole: 'stranger',
      code: 'STEERING_DENIED_STRANGER',
      reason: 'Only the task requester, designated approver, or workspace owner may steer, pause, or cancel this job.',
    };
  }
  const nonOwnerRole = isApprover ? 'approver' : 'requester';
  // Neither requester NOR designated approver may resume OR relabel/overwrite an owner/statutory pause (SPEC sec 63 / R3 / N1)
  if ((cmd === 'resume' || cmd === 'pause') && (job.pausedByRole === 'owner' || job.pausedReason === 'statutory')) {
    return {
      allowed: false,
      effectiveRole: nonOwnerRole,
      requiresNewApproval: false,
      code: 'OWNER_PAUSE_LOCKED',
      reason: 'Only the workspace owner may modify or resume a job locked by an owner or statutory pause.',
    };
  }
  if (isApprover) {
    if (cmd === 'amend') {
      return {
        allowed: false,
        effectiveRole: 'approver',
        requiresNewApproval: true,
        code: 'REAPPROVAL_REQUIRED',
        reason: 'Approvers may clarify, pause, resume, or cancel, but scope amendments require owner/new approval.',
      };
    }
    return { allowed: true, effectiveRole: 'approver', requiresNewApproval: false, code: 'OK' };
  }
  if (cmd === 'clarify' || cmd === 'pause' || cmd === 'resume' || cmd === 'cancel') {
    return { allowed: true, effectiveRole: 'requester', requiresNewApproval: false, code: 'OK' };
  }

  // `amend` by requester: allowed ONLY inside granted toolScope; expanding scope needs fresh approval
  const granted = new Set((job.authority?.toolScope || []).map(String));
  const reqCaps = Array.isArray(requestedCapabilities) ? requestedCapabilities.map(String).filter(Boolean) : [];
  const unauthorized = reqCaps.filter((c) => !granted.has(c));
  if (unauthorized.length > 0) {
    return {
      allowed: false,
      effectiveRole: 'requester',
      requiresNewApproval: true,
      unauthorizedCapabilities: unauthorized,
      code: 'REAPPROVAL_REQUIRED',
      reason: `Amendment expands scope beyond approved grant: ${unauthorized.join(', ')}`,
    };
  }
  return { allowed: true, effectiveRole: 'requester', requiresNewApproval: false, code: 'OK' };
}

function statusMessageKey(status, waitingFor) {
  if (status === 'waiting') {
    if (waitingFor === 'owner_approval' || waitingFor === 'authority' || waitingFor === 'owner_approval_neutral') {
      return 'job_status_waiting_owner';
    }
    return 'job_status_waiting_requester';
  }
  if (status === 'paused') return 'job_status_paused';
  if (status === 'completed') return 'job_status_completed';
  if (status === 'failed') return 'job_status_failed';
  if (status === 'cancelled') return 'job_status_cancelled';
  return 'job_status_running';
}

// -- Audience-safe job projection (never leaks DM notes, owner rejections, or secrets to groups) --
export function projectJobForAudience(job, {
  isOwner = false,
  isGroup = false,
  chatId = null,
  locale = null,
  catalog = null,
} = {}) {
  if (!job || typeof job !== 'object') return null;
  if (isOwner && !isGroup) return structuredClone(job);
  const reqChat = chatId != null ? String(chatId).trim() : '';
  const jobChat = job.audienceRoom?.chatId != null ? String(job.audienceRoom.chatId).trim() : '';
  if (!reqChat || !jobChat || reqChat !== jobChat) return null;

  const effLocale = normalizeScrollLocale(locale || job.audienceRoom?.locale || 'en', 'en');
  const isWaitingOwner = job.status === 'waiting' && (job.waitingFor === 'owner_approval' || job.waitingFor === 'authority');
  const neutralNoticeKey = isWaitingOwner ? 'job_waiting_owner_neutral' : null;
  const neutralNoticeParams = isWaitingOwner ? Object.freeze({}) : null;
  const neutralNotice = isWaitingOwner
    ? formatJobMessage(effLocale, neutralNoticeKey, {}, { catalog })
    : null;
  const statusKey = statusMessageKey(job.status, isWaitingOwner ? 'owner_approval_neutral' : job.waitingFor);

  return {
    jobId: job.jobId,
    status: job.status,
    statusKey,
    statusLabel: formatJobMessage(effLocale, statusKey, {}, { catalog }),
    locale: effLocale,
    waitingFor: isWaitingOwner ? 'owner_approval_neutral' : job.waitingFor,
    neutralNoticeKey,
    neutralNoticeParams,
    neutralNotice,
    tempoTier: job.tempoTier,
    requesterName: job.principals?.requester?.name || null,
    immutableGoal: redactTicketText(job.checkpoint?.immutableGoal || '', 500),
    milestone: job.checkpoint?.milestone || null,
    progressSummary: redactTicketText(job.checkpoint?.progressSummary || '', 300),
    finalReport: job.finalReport ? {
      summary: redactTicketText(job.finalReport.summary || '', 2000),
      deliverables: Array.isArray(job.finalReport.deliverables) ? job.finalReport.deliverables : [],
      completedAt: job.finalReport.completedAt || null,
    } : null,
    nextReviewAt: job.wake?.nextReviewAt || null,
    usedSlices: job.budget?.usedSlices || 0,
    maxSlices: job.budget?.maxSlices || DEFAULT_JOB_BUDGET.maxSlices,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

// -- Pure 8-State Transition & CAS Validator for DB-backed Hosts (e.g. PostgreSQL 18 + RLS) --
const ACTION_TO_TARGET_STATUS = Object.freeze({
  claim: 'running',
  start: 'running',
  park: 'waiting',
  yield: 'waiting',
  ask: 'waiting',
  wake: 'queued',
  requeue: 'queued',
  resume: 'queued',
  reconcile: 'reconciling',
  pause: 'paused',
  complete: 'completed',
  fail: 'failed',
  cancel: 'cancelled',
});

const SLICE_COMMIT_ACTIONS = Object.freeze(new Set(['park', 'yield', 'ask', 'complete', 'fail', 'reconcile']));

/**
 * Pure deterministic validator for the 8-state DurableJob lifecycle (`scroll-job/v1`),
 * CAS fencing (`expectedRevision`, `expectedJobEpoch`, `leaseToken`), effect-intent reconciliation,
 * and owner/statutory pause locks. Lets PostgreSQL/edge stores enforce 100% identical semantics
 * to SCROLL's reference store without duplicating transition rules.
 */
export function validateJobTransition(currentJob, actionOrEvent, ctx = {}) {
  if (!currentJob || typeof currentJob !== 'object') {
    return { ok: false, code: 'JOB_NOT_FOUND', from: null, to: null, reason: 'Missing currentJob object.' };
  }
  const from = String(currentJob.status || '').trim().toLowerCase();
  if (!DURABLE_JOB_STATUS_TRANSITIONS[from]) {
    return { ok: false, code: 'INVALID_CURRENT_STATUS', from, to: null, reason: `Unknown current job status: ${from}` };
  }

  const ev = typeof actionOrEvent === 'string'
    ? { action: actionOrEvent }
    : (actionOrEvent && typeof actionOrEvent === 'object' ? actionOrEvent : {});
  const context = ctx && typeof ctx === 'object' ? ctx : {};
  const nowMs = Number.isFinite(Number(context.nowMs ?? ev.nowMs)) ? Number(context.nowMs ?? ev.nowMs) : Date.now();

  const rawAction = String(ev.action || ev.type || ev.to || ev.status || '').trim().toLowerCase();
  const explicitTarget = String(ev.to || ev.targetStatus || ev.status || '').trim().toLowerCase();
  let to = explicitTarget && DURABLE_JOB_STATUS_TRANSITIONS[explicitTarget]
    ? explicitTarget
    : (ACTION_TO_TARGET_STATUS[rawAction] || (DURABLE_JOB_STATUS_TRANSITIONS[rawAction] ? rawAction : ''));

  if (!to || !DURABLE_JOB_STATUS_TRANSITIONS[to]) {
    return { ok: false, code: 'INVALID_TARGET_STATUS', from, to: to || null, reason: `Unsupported transition action/target: ${rawAction || explicitTarget}` };
  }

  // Terminal states are strictly immutable
  if (DURABLE_TERMINAL_STATUSES.has(from)) {
    return {
      ok: false,
      code: 'TERMINAL_STATE_IMMUTABLE',
      from,
      to,
      reason: `Cannot transition durable job out of terminal status "${from}".`,
    };
  }

  // Unresolved effect intents guard (never silently cancel or complete with unknown in-flight side effects!)
  const unresolved = context.hasUnresolvedEffects === true
    || ev.hasUnresolvedEffects === true
    || hasUnresolvedEffectIntents(currentJob);
  if (unresolved && (to === 'cancelled' || to === 'completed')) {
    if (rawAction === 'cancel' && DURABLE_JOB_STATUS_TRANSITIONS[from].has('reconciling')) {
      return {
        ok: false,
        code: 'UNRESOLVED_EFFECTS_REQUIRE_RECONCILING',
        from,
        to,
        recommendedTarget: 'reconciling',
        reason: 'Job has unresolved effectIntents; must enter reconciling before confirming cancelled.',
      };
    }
    return {
      ok: false,
      code: 'UNRESOLVED_EFFECTS_REQUIRE_RECONCILING',
      from,
      to,
      recommendedTarget: 'reconciling',
      reason: `Cannot transition to "${to}" while unresolved effectIntents exist.`,
    };
  }

  // 8-state transition matrix check
  if (!DURABLE_JOB_STATUS_TRANSITIONS[from].has(to)) {
    return {
      ok: false,
      code: 'INVALID_JOB_TRANSITION',
      from,
      to,
      reason: `Illegal durable job transition: ${from} -> ${to}`,
    };
  }

  // CAS & lease fencing (supports both nested `job.lease.leaseToken` and flat DB-row `job.leaseToken` / `job.job_epoch`)
  const curEpoch = Number(currentJob.jobEpoch ?? currentJob.job_epoch ?? 0);
  const activeLeaseToken = currentJob.lease?.leaseToken ?? currentJob.leaseToken ?? currentJob.lease_token ?? null;
  const activeLeaseExpires = currentJob.lease?.expiresAtMs ?? currentJob.leaseExpiresAtMs ?? currentJob.lease_expires_at_ms ?? null;
  const expectedRevision = ev.expectedRevision ?? ev.revision ?? context.expectedRevision ?? context.revision;
  const expectedJobEpoch = ev.expectedJobEpoch ?? ev.jobEpoch ?? context.expectedJobEpoch ?? context.jobEpoch;
  const leaseToken = ev.leaseToken ?? context.leaseToken;
  const isSliceCommit = from === 'running' && (SLICE_COMMIT_ACTIONS.has(rawAction) || to === 'waiting' || to === 'completed');

  if (expectedRevision !== undefined && expectedRevision !== null) {
    if (!Number.isFinite(Number(expectedRevision)) || Number(expectedRevision) !== Number(currentJob.revision)) {
      return {
        ok: false,
        code: 'CAS_REVISION_CONFLICT',
        from,
        to,
        expectedRevision: currentJob.revision,
        receivedRevision: expectedRevision,
        reason: `CAS revision mismatch: expected ${currentJob.revision}, received ${expectedRevision}.`,
      };
    }
  } else if (isSliceCommit && !ev.force && !context.force) {
    return {
      ok: false,
      code: 'CAS_REVISION_REQUIRED',
      from,
      to,
      expectedRevision: currentJob.revision,
      reason: 'Slice commit transitions from running require expectedRevision.',
    };
  }

  if (expectedJobEpoch !== undefined && expectedJobEpoch !== null) {
    if (!Number.isFinite(Number(expectedJobEpoch)) || Number(expectedJobEpoch) !== curEpoch) {
      return {
        ok: false,
        code: 'STALE_JOB_EPOCH',
        from,
        to,
        expectedJobEpoch: curEpoch,
        receivedJobEpoch: expectedJobEpoch,
        reason: `Stale jobEpoch: expected ${curEpoch}, received ${expectedJobEpoch}.`,
      };
    }
  } else if (isSliceCommit && !ev.force && !context.force) {
    return {
      ok: false,
      code: 'STALE_JOB_EPOCH',
      from,
      to,
      expectedJobEpoch: curEpoch,
      reason: 'Slice commit transitions from running require expectedJobEpoch.',
    };
  }

  if (from === 'running' && activeLeaseToken && !ev.force && !context.force) {
    if (leaseToken !== undefined && leaseToken !== null) {
      if (String(leaseToken) !== String(activeLeaseToken)) {
        return {
          ok: false,
          code: 'LEASE_TOKEN_MISMATCH',
          from,
          to,
          reason: 'Lease token does not match active worker lease.',
        };
      }
    } else if (isSliceCommit) {
      return {
        ok: false,
        code: 'LEASE_TOKEN_MISMATCH',
        from,
        to,
        reason: 'Slice commit transitions from running require active leaseToken.',
      };
    }
    if (isSliceCommit && activeLeaseExpires !== null && Number.isFinite(Number(activeLeaseExpires)) && nowMs >= Number(activeLeaseExpires)) {
      return {
        ok: false,
        code: 'LEASE_EXPIRED',
        from,
        to,
        reason: 'Worker lease has expired; slice cannot commit.',
      };
    }
  }

  // Wait reason validation
  const waitingFor = ev.waitingFor ?? context.waitingFor ?? null;
  if (to === 'waiting' && waitingFor !== null && !WAIT_REASON_SET.has(String(waitingFor))) {
    return {
      ok: false,
      code: 'INVALID_WAIT_REASON',
      from,
      to,
      reason: `Unsupported waitingFor reason: ${waitingFor}`,
    };
  }

  // Actor authorization checks for pause / resume / cancel
  const actor = context.actor && typeof context.actor === 'object'
    ? context.actor
    : {
        id: context.actorId ?? ev.actorId ?? null,
        role: context.actorRole ?? ev.actorRole ?? null,
        channel: context.actorChannel ?? ev.actorChannel ?? null,
      };
  const hasActor = Boolean(actor.id || actor.role);

  if (from === 'paused' && to === 'queued') {
    const isLocked = currentJob.pausedByRole === 'owner' || currentJob.pausedReason === 'statutory';
    if (isLocked && hasActor) {
      const perm = evaluateSteeringPermission({
        job: currentJob,
        actorId: actor.id,
        actorRole: actor.role,
        actorChannel: actor.channel,
        commandKind: 'resume',
      });
      if (!perm.allowed) {
        return {
          ok: false,
          code: perm.code || 'OWNER_PAUSE_LOCKED',
          from,
          to,
          reason: perm.reason || 'Only workspace owner may resume an owner/statutory paused job.',
        };
      }
    }
  } else if ((to === 'paused' || to === 'cancelled') && hasActor && actor.role !== 'system') {
    const perm = evaluateSteeringPermission({
      job: currentJob,
      actorId: actor.id,
      actorRole: actor.role,
      actorChannel: actor.channel,
      commandKind: to === 'paused' ? 'pause' : 'cancel',
    });
    if (!perm.allowed) {
      return {
        ok: false,
        code: perm.code || 'STEERING_DENIED_STRANGER',
        from,
        to,
        reason: perm.reason || 'Actor is not authorized to pause or cancel this job.',
      };
    }
  }

  // Claim-time guards (budget + liveAuth when claiming queued -> running)
  if (from === 'queued' && to === 'running') {
    if (currentJob.cancelRequested) {
      return {
        ok: false,
        code: unresolved ? 'UNRESOLVED_EFFECTS_REQUIRE_RECONCILING' : 'JOB_CANCELLED',
        from,
        to,
        recommendedTarget: unresolved ? 'reconciling' : 'cancelled',
        reason: 'Job has a pending cancellation request and cannot be claimed.',
      };
    }
    if (currentJob.pauseRequested) {
      return {
        ok: false,
        code: 'JOB_PAUSED',
        from,
        to,
        recommendedTarget: 'paused',
        reason: 'Job has a pending pause request and cannot be claimed.',
      };
    }
    if (currentJob.budget) {
      const bCheck = evaluateJobBudget(currentJob.budget, { nowMs, reserveUsd: Number(context.reserveUsd || 0) });
      if (!bCheck.allowed) {
        return {
          ok: false,
          code: bCheck.code,
          from,
          to,
          retryNextDay: Boolean(bCheck.retryNextDay),
          statutoryEscalate: Boolean(bCheck.statutoryEscalate),
          reason: bCheck.reason,
        };
      }
    }
    if (context.liveAuth !== undefined) {
      const aCheck = evaluateEffectiveAuthority({ job: currentJob, liveAuth: context.liveAuth, nowMs });
      if (!aCheck.allowed) {
        return {
          ok: false,
          code: aCheck.code,
          from,
          to,
          parkWaitingFor: aCheck.parkWaitingFor || 'authority',
          reason: aCheck.reason,
        };
      }
    }
  }

  const nextRevision = Number(currentJob.revision || 0) + 1;
  const nextJobEpoch = to === 'running'
    ? Number(currentJob.jobEpoch || 0) + 1
    : Number(currentJob.jobEpoch || 0);

  return {
    ok: true,
    code: 'OK',
    action: rawAction || to,
    from,
    to,
    nextRevision,
    nextJobEpoch,
    releasesLease: from === 'running' && to !== 'running',
    waitingFor: to === 'waiting' ? (waitingFor || currentJob.waitingFor || 'timer') : null,
  };
}

// -- Pure Three-Tempo Wake Schedule Calculator (Quiet Hours decouples Notifications from 0-LLM Probes) --
export function evaluateWakeSchedule(job = {}, {
  nowMs = Date.now(),
  probeResult = null,
  quietHours = null,
  requestedSleepSec = null,
  wakeAtMs = null,
  pollAfterSec = null,
  urgent = false,
  jitterRatio = 0,
} = {}) {
  const j = job && typeof job === 'object' ? job : {};
  const wakeObj = j.wake && typeof j.wake === 'object' ? j.wake : {};
  const createdAtMs = Number.isFinite(Number(j.createdAtMs)) ? Number(j.createdAtMs) : nowMs;
  const effQuiet = quietHours || j.quietHours || j.audienceRoom?.quietHours || null;
  const inQuietHoursNow = isWithinQuietHours(nowMs, effQuiet);

  // Immediate wake on positive 0-LLM probe result
  const probeReady = Boolean(
    probeResult && typeof probeResult === 'object' && (
      probeResult.ready === true
      || probeResult.wakeNow === true
      || probeResult.changed === true
      || probeResult.status === 'ready'
    ),
  );
  if (probeReady) {
    const tier = computeTempoTier({
      createdAtMs,
      nowMs,
      requestedSleepSec: 0,
      hasYielded: Number(j.waitGeneration || 0) > 0,
    });
    const nextNotificationAtMs = nextNotificationWindowMs(nowMs, effQuiet, { urgent });
    return {
      shouldWakeNow: true,
      tempoTier: tier,
      delaySec: 0,
      negativeProbes: 0,
      nextProbeAtMs: nowMs,
      nextProbeAt: new Date(nowMs).toISOString(),
      nextReviewAtMs: nowMs,
      nextReviewAt: new Date(nowMs).toISOString(),
      nextNotificationAtMs,
      nextNotificationAt: new Date(nextNotificationAtMs).toISOString(),
      inQuietHoursNow,
      quietHoursDeferredNotification: nextNotificationAtMs > nowMs,
      reason: 'probe_ready',
    };
  }

  const isNegativeProbe = Boolean(probeResult && typeof probeResult === 'object' && probeResult.ready === false);
  const negativeProbes = Math.max(
    0,
    Math.floor(Number(wakeObj.negativeProbes || 0)) + (isNegativeProbe ? 1 : 0),
  );

  const explicitWakeMs = wakeAtMs != null && Number.isFinite(Number(wakeAtMs)) && Number(wakeAtMs) > nowMs
    ? Number(wakeAtMs)
    : null;
  const reqSleep = requestedSleepSec != null && Number.isFinite(Number(requestedSleepSec)) && Number(requestedSleepSec) > 0
    ? Number(requestedSleepSec)
    : (explicitWakeMs ? Math.max(1, Math.round((explicitWakeMs - nowMs) / 1000)) : 0);

  const tempoTier = computeTempoTier({
    createdAtMs,
    nowMs,
    requestedSleepSec: reqSleep,
    hasYielded: Number(j.waitGeneration || 0) > 0 || isNegativeProbe || Boolean(j.tempoTier && j.tempoTier !== 'micro'),
  });

  let delaySec;
  if (explicitWakeMs) {
    delaySec = Math.max(5, Math.round((explicitWakeMs - nowMs) / 1000));
  } else if (reqSleep > 0) {
    delaySec = tempoTier === 'micro'
      ? Math.max(5, Math.min(JOB_WAIT_MAX_SEC, Math.round(reqSleep)))
      : Math.max(10, Math.round(reqSleep));
  } else if (tempoTier === 'micro') {
    delaySec = Math.min(15, Math.max(5, 5 + negativeProbes * 5));
  } else {
    delaySec = computeNextProbeDelaySec({
      tempoTier,
      negativeProbes,
      pollAfterSec: pollAfterSec ?? probeResult?.pollAfterSec ?? null,
      etaMs: probeResult?.etaMs ?? wakeObj.etaMs ?? null,
      nowMs,
      slaDeadlineMs: wakeObj.slaDeadlineMs ?? null,
      jitterRatio,
    });
  }

  // Clamp against SLA deadline if present
  if (wakeObj.slaDeadlineMs && Number.isFinite(Number(wakeObj.slaDeadlineMs)) && Number(wakeObj.slaDeadlineMs) > nowMs) {
    const remainingSec = Math.max(5, Math.floor((Number(wakeObj.slaDeadlineMs) - nowMs) / 1000));
    delaySec = Math.min(delaySec, remainingSec);
  }

  // Quiet hours NEVER delay internal 0-LLM probes or execution wakes — ONLY human notifications!
  const nextProbeAtMs = nowMs + delaySec * 1000;
  const nextNotificationAtMs = nextNotificationWindowMs(nextProbeAtMs, effQuiet, { urgent });

  return {
    shouldWakeNow: false,
    tempoTier,
    delaySec,
    negativeProbes,
    nextProbeAtMs,
    nextProbeAt: new Date(nextProbeAtMs).toISOString(),
    nextReviewAtMs: nextProbeAtMs,
    nextReviewAt: new Date(nextProbeAtMs).toISOString(),
    nextNotificationAtMs,
    nextNotificationAt: new Date(nextNotificationAtMs).toISOString(),
    inQuietHoursNow,
    quietHoursDeferredNotification: nextNotificationAtMs > nextProbeAtMs,
    reason: isNegativeProbe ? 'negative_probe_backoff' : 'scheduled',
  };
}

// -- Wire Protocol `scroll-job-wire/1`: Context Block, Explicit Exit Contract & Directive Fallback --

/**
 * Formats a bounded `[SCROLL_DURABLE_JOB]` prompt context block (`scroll-job-wire/1`) for any
 * harness (Claude, Codex, Antigravity, Grok, ACP/CLI workers). Locks line 0 to `[GOAL]` and
 * instructs the worker on room locale, remaining budget, steering items, and the Explicit Exit Contract.
 */
export function formatDurableJobContextBlock({
  job = {},
  workLedger = null,
  budgetRemaining = null,
  steeringItems = [],
  locale = null,
  catalog = null,
  maxChars = 3200,
} = {}) {
  const j = job && typeof job === 'object' ? job : {};
  const effLocale = normalizeScrollLocale(locale || j.audienceRoom?.locale || 'en', 'en');
  const jobId = String(j.jobId || 'unknown').replace(/[\r\n\]]/g, '').slice(0, 64);
  const rev = Number.isFinite(Number(j.revision)) ? Math.floor(Number(j.revision)) : 0;
  const epoch = Number.isFinite(Number(j.jobEpoch)) ? Math.floor(Number(j.jobEpoch)) : 0;
  const status = String(j.status || 'running').replace(/[\r\n\]]/g, '');
  const tempo = String(j.tempoTier || 'sprint').replace(/[\r\n\]]/g, '');
  const goal = redactTicketText(String(j.checkpoint?.immutableGoal || j.goal || '').trim(), 240);
  const statusKey = statusMessageKey(status, j.waitingFor);
  const statusLabel = formatJobMessage(effLocale, statusKey, {}, { catalog });

  const b = j.budget || {};
  const remSlices = budgetRemaining?.slices
    ?? Math.max(0, Number(b.maxSlices ?? DEFAULT_JOB_BUDGET.maxSlices) - Number(b.usedSlices || 0));
  const remDailySlices = budgetRemaining?.slicesToday
    ?? Math.max(0, Number(b.maxSlicesPerDay ?? DEFAULT_JOB_BUDGET.maxSlicesPerDay) - Number(b.usedSlicesToday || 0));
  const remUsd = budgetRemaining?.usd
    ?? Math.max(0, Number(b.maxUsd ?? DEFAULT_JOB_BUDGET.maxUsd) - Number(b.usedUsd || 0));
  const remMinutes = budgetRemaining?.activeMinutes
    ?? Math.max(0, Number(b.maxActiveMinutes ?? DEFAULT_JOB_BUDGET.maxActiveMinutes) - Number(b.usedActiveMinutes || 0));

  const header = `[SCROLL_DURABLE_JOB wire=${JOB_WIRE_VERSION} jobId=${jobId} rev=${rev} epoch=${epoch} status=${status} tempo=${tempo} locale=${effLocale}]`;
  const goalLine = `[GOAL] ${goal || '(unspecified)'}`;
  const metaLine = `Status: ${statusLabel} | BudgetRemaining: slices=${remSlices} (today=${remDailySlices}), activeMin=${Number(remMinutes).toFixed(1)}, usd=$${Number(remUsd).toFixed(2)} | RoomLocale: ${effLocale}`;
  const exitFooter = [
    `[EXIT_CONTRACT] Respond to humans in room locale "${effLocale}". Calling job_notify (ack_card/progress_edit) is Say-and-Continue and does NOT exit this slice. You MUST finish this slice by calling exactly one exit hook: job_yield | ask_requester | escalate_owner | job_complete | job_fail.`,
    '[/SCROLL_DURABLE_JOB]',
  ].join('\n');

  const bodyLines = [];
  if (j.checkpoint?.milestone) {
    bodyLines.push(`Milestone: ${redactTicketText(j.checkpoint.milestone, 120)}`);
  }
  if (j.checkpoint?.nextAction) {
    bodyLines.push(`NextAction: ${redactTicketText(j.checkpoint.nextAction, 260)}`);
  }

  const steerList = Array.isArray(steeringItems) ? steeringItems : [];
  if (steerList.length > 0) {
    bodyLines.push('[STEERING]');
    for (const s of steerList.slice(0, 6)) {
      const cmd = typeof s === 'string' ? 'note' : String(s?.commandKind || s?.kind || 'clarify');
      const txt = typeof s === 'string' ? s : String(s?.text || s?.message || s?.payload?.text || '');
      if (txt.trim()) {
        bodyLines.push(`- (${cmd}) ${redactTicketText(txt.trim(), 200)}`);
      }
    }
  }

  const ledgerSrc = Array.isArray(workLedger)
    ? workLedger
    : (Array.isArray(j.checkpoint?.workLedger) ? j.checkpoint.workLedger : []);
  const ledgerBody = ledgerSrc
    .map((l) => String(l || '').trim())
    .filter((l) => l && !l.startsWith('[GOAL]'))
    .slice(-24)
    .map((l) => redactTicketText(l, 220));
  if (ledgerBody.length > 0) {
    bodyLines.push('[WORK_LEDGER]');
    bodyLines.push(...ledgerBody);
  }

  const fixedPrefix = `${header}\n${goalLine}\n${metaLine}`;
  const limit = Math.max(480, Math.floor(Number(maxChars || 3200)));
  const budgetForBody = Math.max(0, limit - fixedPrefix.length - exitFooter.length - 4);

  let renderedBody = '';
  for (const ln of bodyLines) {
    const candidate = renderedBody ? `${renderedBody}\n${ln}` : ln;
    if (candidate.length > budgetForBody) break;
    renderedBody = candidate;
  }

  return renderedBody
    ? `${fixedPrefix}\n${renderedBody}\n${exitFooter}`
    : `${fixedPrefix}\n${exitFooter}`;
}

function normalizeToolCallNames(toolCalls) {
  if (!Array.isArray(toolCalls)) return [];
  const names = [];
  for (const tc of toolCalls) {
    if (typeof tc === 'string' && tc.trim()) {
      names.push(tc.trim());
    } else if (tc && typeof tc === 'object') {
      const n = String(tc.name || tc.tool || '').trim();
      if (n) names.push(n);
    }
  }
  return names;
}

/**
 * Evaluates the Explicit Exit Contract (`S2 [A*]`) for a slice turn:
 * 1. Explicit Exit Contract First: when `activeJob` is `running`, requires one of
 *    `job_yield | job_ask | ask_requester | escalate_owner | job_complete | job_fail`.
 *    Calling `job_notify` (`Say-and-Continue`) explicitly does NOT satisfy slice exit!
 * 2. 10-Language W24 Anti-Bailout fallback when no active running job is bound.
 */
export function evaluateSliceExitContract({
  activeJob = null,
  replyText = '',
  toolCalls = [],
  explicitHook = null,
  locale = null,
  localePacks = null,
  extraLocalePacks = null,
  hasPendingToolStatus = false,
  toolTraces = [],
  requireExplicitExit = true,
  allowStructuredDirectives = false,
} = {}) {
  const calledNames = normalizeToolCallNames(toolCalls);
  if (explicitHook) {
    const hookName = typeof explicitHook === 'string'
      ? explicitHook.trim()
      : String(explicitHook?.name || explicitHook?.tool || '').trim();
    if (hookName) calledNames.push(hookName);
  }
  if (allowStructuredDirectives && replyText) {
    const parsed = extractStructuredJobDirectives(replyText);
    for (const d of parsed.directives) {
      calledNames.push(d.tool);
    }
  }

  const exitHook = calledNames.find((n) => SLICE_EXIT_TOOL_SET.has(n)) || null;
  const calledJobNotify = calledNames.includes('job_notify');

  if (exitHook) {
    return {
      ok: true,
      action: 'accept_exit',
      code: 'EXPLICIT_EXIT_SATISFIED',
      exitHook,
      hook: exitHook,
      calledJobNotify,
      bailout: { detected: false, reason: 'explicit_hook_present' },
    };
  }

  const effLocale = locale || activeJob?.audienceRoom?.locale || null;
  const packs = extraLocalePacks || localePacks || null;
  const bailout = detectPoliteBailout(replyText, {
    toolTraces,
    hasPendingToolStatus,
    locale: effLocale,
    extraLocalePacks: packs,
  });

  if (activeJob && activeJob.status === 'running' && requireExplicitExit !== false) {
    const code = calledJobNotify ? 'JOB_NOTIFY_NOT_SLICE_EXIT' : 'EXPLICIT_EXIT_CONTRACT_REQUIRED';
    return {
      ok: false,
      action: 'repair_slice',
      code,
      exitHook: null,
      hook: null,
      calledJobNotify,
      bailout,
      reason: calledJobNotify
        ? 'job_notify (Say-and-Continue) does not exit an active slice; continue execution or call job_yield, ask_requester, escalate_owner, job_complete, or job_fail.'
        : 'Active running job slice ended without an explicit exit hook (job_yield | job_ask | ask_requester | escalate_owner | job_complete | job_fail).',
    };
  }

  if (bailout.detected) {
    return {
      ok: false,
      action: 'repair_slice',
      code: bailout.code,
      exitHook: null,
      hook: null,
      calledJobNotify,
      bailout,
      reason: bailout.reason,
    };
  }

  return {
    ok: true,
    action: 'accept_reply',
    code: 'OK',
    exitHook: null,
    hook: null,
    calledJobNotify,
    bailout,
  };
}

function hasForbiddenKeysDeep(val, depth = 0) {
  if (depth > 8 || !val || typeof val !== 'object') return false;
  if (Array.isArray(val)) return val.some((x) => hasForbiddenKeysDeep(x, depth + 1));
  for (const k of Object.keys(val)) {
    if (FORBIDDEN_PROP_NAMES.has(k)) return true;
    if (hasForbiddenKeysDeep(val[k], depth + 1)) return true;
  }
  return false;
}

function validateDirectiveObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'ERR_DIRECTIVE_NOT_OBJECT' };
  }
  if (hasForbiddenKeysDeep(obj)) {
    return { ok: false, error: 'ERR_DIRECTIVE_FORBIDDEN_KEY' };
  }
  const tool = String(obj.tool || obj.op || obj.name || '').trim();
  if (!ALLOWED_DIRECTIVE_TOOLS.has(tool)) {
    return { ok: false, error: `ERR_DIRECTIVE_TOOL_NOT_ALLOWED:${tool || 'empty'}` };
  }
  // Support both `{ tool, args: { ... } }` and flat wire form `{ op, ...fields }`
  let args = null;
  if (obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args)) {
    args = { ...obj.args };
  } else if (obj.op) {
    args = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'op' || k === 'tool' || k === 'name') continue;
      args[k] = v;
    }
  }
  if (!args) {
    return { ok: false, error: `ERR_DIRECTIVE_ARGS_REQUIRED:${tool}` };
  }

  if (tool === 'job_yield') {
    if (!args.checkpoint || typeof args.checkpoint !== 'object' || Array.isArray(args.checkpoint)) {
      return { ok: false, error: 'ERR_DIRECTIVE_CHECKPOINT_REQUIRED' };
    }
    if (args.waitingFor !== undefined && !WAIT_REASON_SET.has(String(args.waitingFor))) {
      return { ok: false, error: `ERR_DIRECTIVE_INVALID_WAIT_REASON:${args.waitingFor}` };
    }
  } else if (tool === 'job_complete') {
    if (typeof args.summary !== 'string' || !args.summary.trim()) {
      return { ok: false, error: 'ERR_DIRECTIVE_SUMMARY_REQUIRED' };
    }
  } else if (tool === 'job_fail') {
    if (typeof args.reason !== 'string' || !args.reason.trim()) {
      return { ok: false, error: 'ERR_DIRECTIVE_REASON_REQUIRED' };
    }
  } else if (tool === 'job_notify') {
    if (!JOB_NOTIFY_KINDS.has(String(args.kind || ''))) {
      return { ok: false, error: `ERR_DIRECTIVE_INVALID_NOTIFY_KIND:${args.kind || 'empty'}` };
    }
    if (typeof args.text !== 'string' || !args.text.trim()) {
      return { ok: false, error: 'ERR_DIRECTIVE_TEXT_REQUIRED' };
    }
  } else if (tool === 'job_wait') {
    const sec = Number(args.seconds);
    if (!Number.isFinite(sec) || sec <= 0) {
      return { ok: false, error: 'ERR_DIRECTIVE_SECONDS_REQUIRED' };
    }
    args.seconds = Math.max(1, Math.min(JOB_WAIT_MAX_SEC, Math.round(sec)));
  } else if (tool === 'ask_requester' || tool === 'escalate_owner') {
    if (!ASK_KIND_SET.has(String(args.kind || ''))) {
      return { ok: false, error: `ERR_DIRECTIVE_INVALID_ASK_KIND:${args.kind || 'empty'}` };
    }
    if (typeof args.question !== 'string' || !args.question.trim()) {
      return { ok: false, error: 'ERR_DIRECTIVE_QUESTION_REQUIRED' };
    }
  }

  const redactedArgs = redactTicketPayload(args);
  return {
    ok: true,
    directive: {
      ...redactedArgs,
      tool,
      op: tool,
      args: redactedArgs,
      isExitHook: SLICE_EXIT_TOOL_SET.has(tool),
    },
  };
}

const FENCED_DIRECTIVE_RE = /```scroll-job-directive\s*\r?\n([\s\S]*?)```/g;
const XML_DIRECTIVE_RE = /<scroll-job-directive(?:\s+[^>]*)?>([\s\S]*?)<\/scroll-job-directive>/g;
const BRACKET_DIRECTIVE_RE = /\[SCROLL_JOB_DIRECTIVE\]\s*([\s\S]*?)\s*\[\/SCROLL_JOB_DIRECTIVE\]/gi;

/**
 * Safely parses and strictly validates structured fallback job directive blocks
 * (`scroll-job-directive` fenced JSON, XML tag, or `[SCROLL_JOB_DIRECTIVE]` wire tag)
 * for headless CLI runners without native MCP tool-calling.
 */
export function extractStructuredJobDirectives(text, { maxDirectives = 8, maxBlockBytes = 16_384 } = {}) {
  const src = String(text ?? '');
  const cap = Math.max(1, Math.min(32, Math.floor(Number(maxDirectives || 8))));
  const directives = [];
  const errors = [];

  const handlePayload = (rawJson) => {
    const trimmed = String(rawJson || '').trim();
    if (!trimmed) {
      errors.push('ERR_DIRECTIVE_EMPTY');
      return;
    }
    if (trimmed.length > maxBlockBytes) {
      errors.push('ERR_DIRECTIVE_TOO_LARGE');
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      errors.push('ERR_DIRECTIVE_INVALID_JSON');
      return;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (directives.length >= cap) {
        errors.push('ERR_DIRECTIVE_LIMIT_EXCEEDED');
        break;
      }
      const res = validateDirectiveObject(item);
      if (res.ok) directives.push(res.directive);
      else errors.push(res.error);
    }
  };

  let cleaned = src.replace(FENCED_DIRECTIVE_RE, (_m, body) => {
    handlePayload(body);
    return '';
  });
  cleaned = cleaned.replace(XML_DIRECTIVE_RE, (_m, body) => {
    handlePayload(body);
    return '';
  });
  cleaned = cleaned.replace(BRACKET_DIRECTIVE_RE, (_m, body) => {
    handlePayload(body);
    return '';
  });

  const cleanText = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  const notifications = directives.filter((d) => d.tool === 'job_notify');
  const exitDirectives = directives.filter((d) => d.isExitHook);
  const explicitExit = exitDirectives.length > 0 ? exitDirectives[exitDirectives.length - 1] : null;
  const explicitHook = explicitExit ? explicitExit.tool : null;

  return {
    ok: errors.length === 0,
    wireVersion: JOB_WIRE_VERSION,
    directives,
    notifications,
    explicitExit,
    explicitHook,
    cleanText,
    cleanedText: cleanText,
    errors,
  };
}

// -- Canonical Durable Job Tool Schemas (scroll-core) --
export const SCROLL_DURABLE_JOB_TOOL_SCHEMAS = Object.freeze([
  Object.freeze({
    name: 'job_wait',
    description: 'Pause briefly (1..45s) inside the current active slice while a fast UI transition or upload settles. For waits longer than 45s, call job_yield.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'read_only',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', description: 'Seconds to pause (clamped to 1..45).' },
        reason: { type: 'string', description: 'Brief wait reason.' },
      },
      required: ['seconds'],
    },
  }),
  Object.freeze({
    name: 'job_yield',
    description: 'Persist durable checkpoint, release active slice resources (0 sleep cost), and schedule an automatic recheck via sleepSec/wakeAt, event wakeOn[], or a host-registered 0-LLM probeName.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        waitingFor: { type: 'string', enum: DURABLE_WAIT_REASONS },
        sleepSec: { type: 'number', description: 'Seconds until next review/probe.' },
        wakeAt: { type: 'string', description: 'ISO-8601 timestamp for next review.' },
        wakeOn: { type: 'array', items: { type: 'object' }, description: 'Event wake triggers (matched via ANY).' },
        probeName: { type: 'string', description: 'Host-registered 0-LLM probe identifier (raw URLs/paths forbidden).' },
        probeArgs: { type: 'object' },
        checkpoint: { type: 'object', description: 'Updated progressSummary, milestone, nextAction, reacquireAnchors, artifactRefs, state.' },
      },
      required: ['checkpoint'],
    },
  }),
  Object.freeze({
    name: 'job_complete',
    description: 'Mark a DurableJob completed with verified deliverables matching the immutable line-0 goal.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        summary: { type: 'string' },
        deliverables: { type: 'array', items: { type: 'object' } },
        verifiedCriteria: { type: 'array', items: { type: 'string' } },
      },
      required: ['summary'],
    },
  }),
  Object.freeze({
    name: 'job_fail',
    description: 'Terminate a DurableJob cleanly when blocked by an unrecoverable error.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        code: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['reason'],
    },
  }),
  Object.freeze({
    name: 'job_status',
    description: 'Inspect status, active slice budget, and next scheduled review of a DurableJob.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'read_only',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
      },
    },
  }),
  Object.freeze({
    name: 'job_cancel',
    description: 'Request cancellation of a DurableJob (requester or owner only; reconciles in-flight effects before confirming cancelled).',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['jobId'],
    },
  }),
  Object.freeze({
    name: 'ask_requester',
    description: 'Ask the task requester a business/output clarification in the originating room thread (`choice | text | handoff`). Parks immediately (inlineWaitSec=0); never requests secrets.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'external_comm',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        kind: { type: 'string', enum: ASK_KINDS },
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'object' } },
        dedupeKey: { type: 'string' },
        defaultOption: { type: 'string', description: 'Optional safe default for Default-Unless-Vetoed (read_only/reversible choices only).' },
        defaultAfterSec: { type: 'number', description: 'Seconds before applying safe default if requester stays silent.' },
        checkpoint: { type: 'object' },
      },
      required: ['kind', 'question'],
    },
  }),
  Object.freeze({
    name: 'escalate_owner',
    description: 'Escalate risk approvals, permission blocks, or owner-only actions privately to Owner DM. Emits only a neutral status line in multi-user groups; parks immediately (inlineWaitSec=0).',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'external_comm',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        kind: { type: 'string', enum: ASK_KINDS },
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'object' } },
        dedupeKey: { type: 'string' },
        checkpoint: { type: 'object' },
      },
      required: ['kind', 'question'],
    },
  }),
  Object.freeze({
    name: 'job_notify',
    description: 'Emit an idempotent milestone update or Edit-in-Place status card refresh via the Transactional Outbox (Say-and-Continue: does NOT exit the active slice).',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'external_comm',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        kind: { type: 'string', enum: ['ack_card', 'progress_edit', 'eta_slip', 'final_result'] },
        milestoneId: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['jobId', 'kind', 'text'],
    },
  }),
]);

export { computeTicketSpecHash };
