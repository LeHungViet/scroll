// SCROLL 2.31 -- Pure Zero-I/O Global Timezone & DST-Aware Scheduler Kernel (`@agentpro/scroll/scheduler-pure`).
//
// Zero runtime dependencies, ZERO filesystem, ZERO SQLite, ZERO network I/O, ZERO hardcoded timezones.
// Safe to import from `@agentpro/scroll/edge`, BYOA platforms, multi-tenant control planes (PG 18 FORCE RLS),
// and local SCROLL runtimes alike.

export const SCHEDULER_PURE_VERSION = 'scroll-scheduler-pure/1';

export const SCHEDULE_KINDS = Object.freeze(['at', 'cron', 'every']);
export const SCHEDULE_EXECUTION_MODES = Object.freeze(['agent_first', 'reminder_only']);
// SCROLL 2.32 -- the core knows only generic delivery targets; every other target kind is registered by
// the host (`defineScheduleTargetKinds`) instead of being hardcoded here.
export const CORE_SCHEDULE_TARGET_KINDS = Object.freeze([
  'direct_message',
  'session_binding',
  'local_agent',
]);
export const SCHEDULE_TARGET_KIND_RE = /^[a-z][a-z0-9_]{1,47}$/;

// Product-specific kinds that 2.31 shipped as built-ins. Accepted until 2.33.0 when a host has not
// registered its own list, with one DeprecationWarning; register them with defineScheduleTargetKinds.
const DEPRECATED_BUILTIN_TARGET_KINDS = Object.freeze(['botroom_agent', 'native_ap', 'w24_flow']);

/** @deprecated SCROLL 2.32 -- core kinds plus 2.31's product-specific built-ins; removed in 2.33.0. */
export const SCHEDULE_TARGET_KINDS = Object.freeze([...CORE_SCHEDULE_TARGET_KINDS, ...DEPRECATED_BUILTIN_TARGET_KINDS]);

const warnedTargetKinds = new Set();
function warnDeprecatedTargetKind(kind) {
  if (warnedTargetKinds.has(kind)) return;
  warnedTargetKinds.add(kind);
  const proc = typeof globalThis.process === 'object' ? globalThis.process : null;
  if (!proc || proc.env?.SCROLL_NO_DEPRECATION === '1' || typeof proc.emitWarning !== 'function') return;
  proc.emitWarning(
    `Schedule target kind "${kind}" is no longer built in; register it with defineScheduleTargetKinds() (removed in 2.33.0)`,
    { type: 'DeprecationWarning', code: 'SCROLL_DEP_SCHEDULE_TARGET_KIND' },
  );
}

/**
 * Host-registered target kinds: the core kinds plus the host's own (lowercase `[a-z][a-z0-9_]`).
 * Returns a frozen list to pass as `targetKinds`. Throws `TypeError` on an invalid kind.
 */
export function defineScheduleTargetKinds(hostKinds = []) {
  if (!Array.isArray(hostKinds)) throw new TypeError('defineScheduleTargetKinds: expected a list of target kinds');
  const out = [...CORE_SCHEDULE_TARGET_KINDS];
  for (const raw of hostKinds) {
    const kind = typeof raw === 'string' ? raw.trim() : '';
    if (!SCHEDULE_TARGET_KIND_RE.test(kind)) {
      throw new TypeError(`defineScheduleTargetKinds: "${String(raw)}" is not a valid target kind`);
    }
    if (!out.includes(kind)) out.push(kind);
  }
  return Object.freeze(out);
}

/**
 * Checks a schedule's target kind against the host-registered list. Without `targetKinds` (a host
 * that has not migrated), 2.31's built-in product kinds are still accepted as deprecated.
 */
export function validateScheduleTargetKind(kind, { targetKinds = null } = {}) {
  const k = typeof kind === 'string' ? kind.trim() : '';
  if (Array.isArray(targetKinds)) {
    return targetKinds.includes(k)
      ? { ok: true, kind: k, deprecated: false, code: 'SCHEDULE_TARGET_KIND_OK' }
      : { ok: false, kind: k, deprecated: false, code: 'SCHEDULE_TARGET_KIND_UNREGISTERED' };
  }
  if (CORE_SCHEDULE_TARGET_KINDS.includes(k)) return { ok: true, kind: k, deprecated: false, code: 'SCHEDULE_TARGET_KIND_OK' };
  if (DEPRECATED_BUILTIN_TARGET_KINDS.includes(k)) {
    warnDeprecatedTargetKind(k);
    return { ok: true, kind: k, deprecated: true, code: 'SCHEDULE_TARGET_KIND_DEPRECATED_BUILTIN' };
  }
  return { ok: false, kind: k, deprecated: false, code: 'SCHEDULE_TARGET_KIND_UNREGISTERED' };
}
export const DST_GAP_POLICIES = Object.freeze(['shift_forward', 'skip']);
export const DST_FOLD_POLICIES = Object.freeze(['first_occurrence', 'second_occurrence']);
export const MISFIRE_POLICIES = Object.freeze([
  'fire_once_within_window',
  'coalesce_latest',
  'skip',
]);

export const DEFAULT_ONESHOT_MISFIRE_GRACE_MS = 24 * 60 * 60 * 1000; // 24h
export const DEFAULT_CRON_MISFIRE_GRACE_MS = 60 * 60 * 1000; // 1h
export const DEFAULT_AGENT_FIRST_TIMEOUT_MS = 60_000; // 60s
export const DEFAULT_MIN_RECURRING_INTERVAL_MS = 5 * 60 * 1000; // 5m anti-storm floor

const WEEKDAY_MAP = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 });

const MONTH_ALIASES = Object.freeze({
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
});

const DOW_ALIASES = Object.freeze({
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
});

const CRON_MACROS = Object.freeze({
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
});

const FORMATTER_CACHE = new Map();

function getFormatter(timeZone) {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    if (FORMATTER_CACHE.size > 256) FORMATTER_CACHE.clear();
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

function pad2(n) {
  return String(Math.trunc(Number(n) || 0)).padStart(2, '0');
}

function makeError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

/**
 * Validates an IANA timezone identifier without ever guessing or defaulting.
 */
export function isValidIanaTimeZone(tz) {
  const raw = String(tz ?? '').trim();
  if (!raw || raw.length > 80) {
    return { ok: false, timeZone: null, canonical: null };
  }
  // Reject bare numeric offsets like "+07:00" or "GMT+7" to enforce true DST-aware IANA names
  // (allow "UTC", "Etc/UTC", "Etc/GMT+N", and Area/Location names like "Asia/Ho_Chi_Minh").
  if (/^[+-]\d{1,2}(:\d{2})?$/.test(raw)) {
    return { ok: false, timeZone: null, canonical: null };
  }
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: raw });
    const resolved = fmt.resolvedOptions().timeZone || raw;
    // Preserve modern IANA identifiers (e.g. 'Asia/Ho_Chi_Minh', 'Asia/Kolkata', 'Europe/Kyiv')
    // instead of letting ICU downgrade them to legacy aliases ('Asia/Saigon', 'Asia/Calcutta', 'Europe/Kiev'),
    // while normalizing exact case mismatches like 'utc' -> 'UTC'.
    const canonical = resolved.toLowerCase() === raw.toLowerCase() ? resolved : raw;
    return { ok: true, timeZone: raw, canonical };
  } catch {
    return { ok: false, timeZone: null, canonical: null };
  }
}

/**
 * Machine-enforced locality/timezone confirmation check.
 * Never falls back silently to UTC or any hardcoded city.
 */
export function validateTimeZoneRequirement({
  timeZone = null,
  timeZoneConfirmedByUser = false,
  requireExplicitConfirmation = true,
  kind = 'at',
  isRelativeOffset = false,
} = {}) {
  const tzCheck = isValidIanaTimeZone(timeZone);
  if (!tzCheck.ok) {
    return {
      ok: false,
      code: 'TIMEZONE_REQUIRED',
      error:
        'A valid IANA timeZone is required (e.g. Asia/Ho_Chi_Minh, America/New_York, Europe/London, Asia/Tokyo, UTC). Never guess a default timezone.',
    };
  }
  if (requireExplicitConfirmation && !isRelativeOffset && timeZoneConfirmedByUser !== true) {
    return {
      ok: false,
      code: 'TIMEZONE_CONFIRMATION_REQUIRED',
      timeZone: tzCheck.canonical,
      error:
        `Locality/timezone must be explicitly stated or confirmed by the user before scheduling (${kind}). Ask the user which locality/timezone they mean, then retry with timeZone + timeZoneConfirmedByUser: true.`,
    };
  }
  return {
    ok: true,
    timeZone: tzCheck.canonical,
    inputTimeZone: tzCheck.timeZone,
  };
}

/**
 * Extracts civil wall-clock parts in an IANA timezone.
 */
export function zonedParts(date, timeZone = 'UTC') {
  const tzCheck = isValidIanaTimeZone(timeZone);
  if (!tzCheck.ok) {
    throw makeError('ERR_INVALID_TIMEZONE', `invalid_timezone:${timeZone}`);
  }
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw makeError('ERR_INVALID_DATE', `invalid_date:${date}`);
  }
  const fmt = getFormatter(tzCheck.canonical);
  const map = {};
  for (const p of fmt.formatToParts(d)) map[p.type] = p.value;
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const hh = pad2(hour);
  const mm = pad2(minute);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dow: WEEKDAY_MAP[map.weekday] ?? 0,
    dateKey: `${map.year}-${map.month}-${map.day}`,
    minuteKey: `${map.year}-${map.month}-${map.day}T${hh}:${mm}`,
    timeZone: tzCheck.canonical,
  };
}

/**
 * Formats an instant clearly in a target IANA timezone (with short offset label).
 */
export function formatInstantInTimeZone(ms, timeZone, locale = 'en-US') {
  const tzCheck = isValidIanaTimeZone(timeZone);
  if (!tzCheck.ok) {
    throw makeError('ERR_INVALID_TIMEZONE', `invalid_timezone:${timeZone}`);
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) {
    throw makeError('ERR_INVALID_DATE', `invalid_date:${ms}`);
  }
  const p = zonedParts(d, tzCheck.canonical);
  let tzOffsetLabel = tzCheck.canonical;
  try {
    const parts = new Intl.DateTimeFormat(locale || 'en-US', {
      timeZone: tzCheck.canonical,
      timeZoneName: 'shortOffset',
      hour: '2-digit',
    }).formatToParts(d);
    const tzPart = parts.find((x) => x.type === 'timeZoneName')?.value;
    if (tzPart) tzOffsetLabel = tzPart;
  } catch {
    // Keep canonical zone name fallback
  }
  return {
    isoUtc: d.toISOString(),
    localDateTime: `${p.dateKey} ${pad2(p.hour)}:${pad2(p.minute)}`,
    timeZone: tzCheck.canonical,
    offsetLabel: tzOffsetLabel,
    display: `${pad2(p.hour)}:${pad2(p.minute)} ${p.dateKey} (${tzCheck.canonical}, ${tzOffsetLabel})`,
  };
}

/**
 * Resolves a civil wall-clock timestamp (year, month, day, hour, minute) in any IANA timezone
 * into all exact UTC millisecond instants:
 *   - 0 occurrences -> DST spring-forward gap (`kind: 'gap'`, includes `firstAfterGapMs`)
 *   - 1 occurrence  -> standard civil time (`kind: 'normal'`)
 *   - 2 occurrences -> DST fall-back repeated hour (`kind: 'fold'`, handles 30m & 60m DST)
 */
export function resolveWallClockOccurrences(year, month, day, hour, minute, timeZone) {
  const tzCheck = isValidIanaTimeZone(timeZone);
  if (!tzCheck.ok) {
    throw makeError('ERR_INVALID_TIMEZONE', `invalid_timezone:${timeZone}`);
  }
  const tz = tzCheck.canonical;
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 4; i++) {
    const lp = zonedParts(guess, tz);
    const localAsUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second, 0);
    const diff = localAsUtc - targetAsUtc;
    if (diff === 0) break;
    guess -= diff;
  }

  // Probe around guess to capture any DST fold (handles 30m & 60m DST shifts cleanly).
  const exactSet = new Set();
  for (const off of [-3600_000, -1800_000, 0, 1800_000, 3600_000]) {
    const cand = Math.floor((guess + off) / 60_000) * 60_000;
    const lp = zonedParts(cand, tz);
    if (
      lp.year === year &&
      lp.month === month &&
      lp.day === day &&
      lp.hour === hour &&
      lp.minute === minute
    ) {
      exactSet.add(cand);
    }
  }

  if (exactSet.size > 0) {
    const occurrences = [...exactSet].sort((a, b) => a - b);
    return {
      kind: occurrences.length > 1 ? 'fold' : 'normal',
      occurrences,
      firstAfterGapMs: null,
      timeZone: tz,
    };
  }

  // DST spring-forward gap: binary search earliest valid minute instant crossing >= target wall time.
  let lo = Math.floor((guess - 7200_000) / 60_000);
  let hi = Math.ceil((guess + 7200_000) / 60_000);
  const isAtOrAfterTarget = (minuteEpoch) => {
    const lp = zonedParts(minuteEpoch * 60_000, tz);
    const localAsUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, 0, 0);
    return localAsUtc >= targetAsUtc;
  };
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (isAtOrAfterTarget(mid)) hi = mid;
    else lo = mid + 1;
  }
  const firstAfterGapMs = lo * 60_000;
  return {
    kind: 'gap',
    occurrences: [],
    firstAfterGapMs,
    timeZone: tz,
  };
}

/**
 * Resolves a one-shot timestamp input (either civil local `"YYYY-MM-DDTHH:MM"` in `timeZone`
 * or an explicit ISO-8601 timestamp with `Z`/offset) to an exact UTC ms instant with DST policy.
 */
export function resolveOneShotInstant({
  at,
  timeZone,
  dstGapPolicy = 'shift_forward',
  dstFoldPolicy = 'first_occurrence',
} = {}) {
  const tzCheck = isValidIanaTimeZone(timeZone);
  if (!tzCheck.ok) {
    return { ok: false, code: 'TIMEZONE_REQUIRED', error: `Invalid timeZone: ${timeZone}` };
  }
  const raw = String(at ?? '').trim();
  if (!raw) {
    return { ok: false, code: 'ERR_INVALID_AT', error: 'One-shot schedule requires `at` timestamp.' };
  }

  // Case A: Explicit ISO-8601 with Z or numeric offset (e.g. 2026-12-04T09:00:00+07:00 or ...Z)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) {
      return { ok: false, code: 'ERR_INVALID_AT', error: `Invalid ISO timestamp: ${raw}` };
    }
    const p = zonedParts(ms, tzCheck.canonical);
    return {
      ok: true,
      fireAtMs: ms,
      timeZone: tzCheck.canonical,
      dstStatus: 'explicit_instant',
      localSlot: p.minuteKey,
    };
  }

  // Case B: Civil local wall-clock time (`YYYY-MM-DDTHH:MM[:SS]` or `YYYY-MM-DD HH:MM[:SS]`)
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!m) {
    return {
      ok: false,
      code: 'ERR_INVALID_AT',
      error: `Invalid local date-time "${raw}". Expected YYYY-MM-DDTHH:MM or ISO-8601.`,
    };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || 0);
  // Validate real calendar date (reject 2026-02-30 etc.)
  const probeDate = new Date(Date.UTC(year, month - 1, day));
  if (
    probeDate.getUTCFullYear() !== year ||
    probeDate.getUTCMonth() + 1 !== month ||
    probeDate.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return { ok: false, code: 'ERR_INVALID_CALENDAR_DATE', error: `Nonexistent calendar date-time: ${raw}` };
  }

  const res = resolveWallClockOccurrences(year, month, day, hour, minute, tzCheck.canonical);
  if (res.kind === 'gap') {
    if (dstGapPolicy === 'skip') {
      return {
        ok: false,
        code: 'DST_GAP_NONEXISTENT_LOCAL_TIME',
        error: `Local time ${raw} does not exist in ${tzCheck.canonical} due to DST spring-forward.`,
        suggestedFireAtMs: res.firstAfterGapMs,
        timeZone: tzCheck.canonical,
      };
    }
    const shifted = res.firstAfterGapMs;
    const sp = zonedParts(shifted, tzCheck.canonical);
    return {
      ok: true,
      fireAtMs: shifted,
      timeZone: tzCheck.canonical,
      dstStatus: 'gap_shifted_forward',
      localSlot: sp.minuteKey,
    };
  }

  const chosen =
    res.kind === 'fold' && dstFoldPolicy === 'second_occurrence'
      ? res.occurrences[res.occurrences.length - 1]
      : res.occurrences[0];
  const fireAtMs = chosen + second * 1000;
  return {
    ok: true,
    fireAtMs,
    timeZone: tzCheck.canonical,
    dstStatus: res.kind === 'fold' ? `fold_${dstFoldPolicy}` : 'normal',
    localSlot: `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`,
    foldOccurrencesMs: res.kind === 'fold' ? res.occurrences : undefined,
  };
}

function replaceCronTokenAliases(token, aliases) {
  if (!aliases) return token;
  return token.replace(/[A-Za-z]{3}/g, (word) => {
    const key = word.toUpperCase();
    return key in aliases ? String(aliases[key]) : word;
  });
}

function parseCronField(expr, min, max, { mapSevenToZero = false, aliases = null } = {}) {
  const allowed = new Set();
  const raw = String(expr || '').trim();
  const parts = raw.split(',').filter(Boolean);
  if (!parts.length) {
    throw makeError('ERR_CRON_FIELD', `invalid_cron_field:${expr}`);
  }
  const upperBound = mapSevenToZero ? 7 : max;
  for (const rawPart of parts) {
    const part = replaceCronTokenAliases(rawPart.trim(), aliases);
    const slashSplit = part.split('/');
    if (slashSplit.length > 2) {
      throw makeError('ERR_CRON_STEP', `invalid_cron_step:${rawPart}`);
    }
    const [rangePart, stepPart] = slashSplit;
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) {
      throw makeError('ERR_CRON_STEP', `invalid_cron_step:${rawPart}`);
    }
    let start;
    let end;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) {
        throw makeError('ERR_CRON_RANGE', `invalid_cron_range:${rawPart}`);
      }
      const a = Number(bounds[0]);
      const b = Number(bounds[1]);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) {
        throw makeError('ERR_CRON_RANGE', `invalid_cron_range:${rawPart}`);
      }
      start = a;
      end = b;
    } else {
      const v = Number(rangePart);
      if (!Number.isInteger(v)) {
        throw makeError('ERR_CRON_VALUE', `invalid_cron_value:${rawPart}`);
      }
      start = v;
      end = stepPart !== undefined ? max : v;
    }
    if (start < min || end > upperBound) {
      throw makeError('ERR_CRON_OUT_OF_BOUNDS', `cron_out_of_bounds:${rawPart}`);
    }
    for (let i = start; i <= end; i += step) {
      allowed.add(mapSevenToZero && i === 7 ? 0 : i);
    }
  }
  return allowed;
}

/**
 * Parses a standard 5-field cron expression (`min hour dom month dow`) or macro (`@daily`, etc.).
 * Unified standard across SCROLL & W24: accepts both 0 and 7 for Sunday, plus JAN..DEC & SUN..SAT aliases.
 */
export function parseCronExpression(expression) {
  const trimmed = String(expression || '').trim();
  const expanded = CRON_MACROS[trimmed.toLowerCase()] || trimmed;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    throw makeError('ERR_CRON_FIELDS', `cron_must_have_5_fields:${expression}`);
  }
  const minute = parseCronField(fields[0], 0, 59);
  const hour = parseCronField(fields[1], 0, 23);
  const dom = parseCronField(fields[2], 1, 31);
  const month = parseCronField(fields[3], 1, 12, { aliases: MONTH_ALIASES });
  const dow = parseCronField(fields[4], 0, 6, { mapSevenToZero: true, aliases: DOW_ALIASES });
  return {
    expression: fields.join(' '),
    minute,
    hour,
    dom,
    month,
    dow,
    minutesSorted: [...minute].sort((a, b) => a - b),
    hoursSorted: [...hour].sort((a, b) => a - b),
    domWildcard: fields[2] === '*',
    dowWildcard: fields[4] === '*',
  };
}

// Backward-compatible alias for `scroll/lib/scheduler.js`
export const parseCron = parseCronExpression;

/**
 * Checks whether a given Date/ms matches a parsed cron expression in `timeZone`.
 */
export function matchesCron(parsed, date, timeZone = 'UTC') {
  const cron = typeof parsed === 'string' ? parseCronExpression(parsed) : parsed;
  const p = zonedParts(date, timeZone);
  if (!cron.minute.has(p.minute)) return false;
  if (!cron.hour.has(p.hour)) return false;
  if (!cron.month.has(p.month)) return false;
  const domMatch = cron.dom.has(p.day);
  const dowMatch = cron.dow.has(p.dow);
  if (!cron.domWildcard && !cron.dowWildcard) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function weekdayOfCivilDate(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function cronMatchesCalendarDay(parsed, year, month, day) {
  if (!parsed.month.has(month)) return false;
  const domMatch = parsed.dom.has(day);
  const dowMatch = parsed.dow.has(weekdayOfCivilDate(year, month, day));
  if (!parsed.domWildcard && !parsed.dowWildcard) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

/**
 * Builds a deterministic, idempotent occurrence key for a schedule firing slot.
 */
export function buildOccurrenceKey(scheduleId, { kind = 'cron', fireAtMs, localSlot = null, timeZone = 'UTC', foldIndex = 0 } = {}) {
  const sid = String(scheduleId || 'sch');
  if (kind === 'at') {
    return `${sid}:at:${Math.trunc(Number(fireAtMs) || 0)}`;
  }
  if (kind === 'every') {
    return `${sid}:every:${Math.trunc(Number(fireAtMs) || 0)}`;
  }
  const slot = localSlot || zonedParts(fireAtMs, timeZone).minuteKey;
  return foldIndex > 0 ? `${sid}:cron:${slot}#${foldIndex}:${timeZone}` : `${sid}:cron:${slot}:${timeZone}`;
}

/**
 * Estimates the minimum gap between two consecutive occurrences of a cron expression
 * (used to enforce anti-storm floors like >= 5 minutes without regex hacks).
 */
export function estimateMinCronIntervalMs(cronExpr, timeZone = 'UTC', sampleBaseMs = Date.UTC(2026, 0, 1, 0, 0, 0)) {
  const first = computeNextOccurrence(
    { kind: 'cron', cron: cronExpr, timeZone },
    sampleBaseMs,
    { dstGapPolicy: 'shift_forward', dstFoldPolicy: 'first_occurrence' },
  );
  if (!first.ok) return null;
  let minGap = Infinity;
  let cursor = first.fireAtMs;
  for (let i = 0; i < 6; i++) {
    const next = computeNextOccurrence(
      { kind: 'cron', cron: cronExpr, timeZone },
      cursor,
      { dstGapPolicy: 'shift_forward', dstFoldPolicy: 'first_occurrence' },
    );
    if (!next.ok) break;
    minGap = Math.min(minGap, next.fireAtMs - cursor);
    cursor = next.fireAtMs;
  }
  return Number.isFinite(minGap) ? minGap : null;
}

/**
 * Computes the exact next UTC fire instant strictly AFTER `afterMs` for `at`, `cron`, or `every` schedules.
 *
 * DST guarantees:
 *   - Spring-forward gap (`02:30` New York on 2026-03-08, `01:30` London on 2026-03-29, `02:15` Lord_Howe on 2026-10-04):
 *       * `dstGapPolicy: 'shift_forward'` -> fires at the earliest valid local minute after the jump (never silently lost).
 *       * `dstGapPolicy: 'skip'` -> skips that nonexistent local slot and advances to the next valid occurrence.
 *   - Fall-back repeated hour (`01:30` New York on 2026-11-01, `01:30` London on 2026-10-25, `01:45` Lord_Howe on 2026-04-05):
 *       * `dstFoldPolicy: 'first_occurrence'` -> fires ONLY on the first occurrence (never double-fires).
 *       * `dstFoldPolicy: 'second_occurrence'` -> fires ONLY on the second occurrence.
 *   - Leap-year safe (8-year search bound catches 29/02 and rejects impossible dates like 31/02 cleanly).
 */
export function computeNextOccurrence(spec, afterMs, policy = {}) {
  if (!spec || typeof spec !== 'object') {
    return { ok: false, code: 'ERR_INVALID_SPEC', error: 'Schedule spec object is required.' };
  }
  const baseMs = Number(afterMs);
  if (!Number.isFinite(baseMs)) {
    return { ok: false, code: 'ERR_INVALID_CLOCK', error: `Invalid afterMs: ${afterMs}` };
  }
  const kind = String(spec.kind || (spec.cron ? 'cron' : spec.everyMs ? 'every' : 'at')).toLowerCase();
  const tzCheck = isValidIanaTimeZone(spec.timeZone || spec.tz);
  if (!tzCheck.ok) {
    return { ok: false, code: 'TIMEZONE_REQUIRED', error: `Invalid IANA timeZone: ${spec.timeZone || spec.tz}` };
  }
  const timeZone = tzCheck.canonical;
  const dstGapPolicy = DST_GAP_POLICIES.includes(policy.dstGapPolicy || spec.dstGapPolicy)
    ? (policy.dstGapPolicy || spec.dstGapPolicy)
    : 'shift_forward';
  const dstFoldPolicy = DST_FOLD_POLICIES.includes(policy.dstFoldPolicy || spec.dstFoldPolicy)
    ? (policy.dstFoldPolicy || spec.dstFoldPolicy)
    : 'first_occurrence';
  const scheduleId = spec.id || 'sch';

  if (kind === 'at') {
    const resolved = resolveOneShotInstant({
      at: spec.at,
      timeZone,
      dstGapPolicy,
      dstFoldPolicy,
    });
    if (!resolved.ok) return resolved;
    if (resolved.fireAtMs <= baseMs) {
      return {
        ok: false,
        code: 'ERR_AT_IN_PAST',
        error: 'One-shot schedule instant is already at or before the reference time.',
        fireAtMs: resolved.fireAtMs,
      };
    }
    return {
      ok: true,
      kind: 'at',
      fireAtMs: resolved.fireAtMs,
      timeZone,
      localSlot: resolved.localSlot,
      dstStatus: resolved.dstStatus,
      occurrenceKey: buildOccurrenceKey(scheduleId, {
        kind: 'at',
        fireAtMs: resolved.fireAtMs,
        timeZone,
      }),
    };
  }

  if (kind === 'every') {
    const everyMs = Number(spec.everyMs);
    if (!Number.isFinite(everyMs) || everyMs < 1000) {
      return { ok: false, code: 'ERR_INVALID_INTERVAL', error: 'everyMs must be >= 1000.' };
    }
    const anchorMs = Number.isFinite(Number(spec.anchorMs)) ? Number(spec.anchorMs) : baseMs;
    const steps = anchorMs <= baseMs ? Math.floor((baseMs - anchorMs) / everyMs) + 1 : 0;
    const fireAtMs = anchorMs + steps * everyMs;
    const p = zonedParts(fireAtMs, timeZone);
    return {
      ok: true,
      kind: 'every',
      fireAtMs,
      timeZone,
      localSlot: p.minuteKey,
      dstStatus: 'normal',
      occurrenceKey: buildOccurrenceKey(scheduleId, {
        kind: 'every',
        fireAtMs,
        timeZone,
      }),
    };
  }

  if (kind === 'cron') {
    let parsed;
    try {
      parsed = typeof spec.cron === 'string' ? parseCronExpression(spec.cron) : spec.cron;
    } catch (err) {
      return { ok: false, code: err.code || 'ERR_CRON_INVALID', error: err.message };
    }
    if (!parsed || !parsed.minutesSorted?.length || !parsed.hoursSorted?.length) {
      return { ok: false, code: 'ERR_CRON_INVALID', error: 'Invalid parsed cron expression.' };
    }

    // Start searching from the civil date of `baseMs` (or 1 day prior to safely cover fall-back edge)
    const startParts = zonedParts(baseMs, timeZone);
    const maxYear = startParts.year + 8;

    let year = startParts.year;
    let month = startParts.month;
    let day = startParts.day;
    let best = null;

    // Limit scan to at most 8 calendar years (366 * 8 days)
    while (year <= maxYear) {
      if (!parsed.month.has(month)) {
        month += 1;
        day = 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
        continue;
      }

      const dim = daysInMonth(year, month);
      if (day > dim) {
        day = 1;
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
        continue;
      }

      if (cronMatchesCalendarDay(parsed, year, month, day)) {
        const isStartDay = year === startParts.year && month === startParts.month && day === startParts.day;
        let bestHour = null;
        // Collect earliest valid fire instant on this civil day strictly > baseMs.
        // Because DST shifts are <= 1h, once a match is found at `bestHour`, no `hour > bestHour + 1`
        // can ever produce an earlier UTC instant, avoiding wasted work on `* * * * *`.
        for (const hour of parsed.hoursSorted) {
          if (isStartDay && hour + 2 < startParts.hour) continue;
          if (bestHour !== null && hour > bestHour + 1) break;
          for (const minute of parsed.minutesSorted) {
            if (isStartDay && hour === startParts.hour && minute + 1 < startParts.minute && best === null) {
              // Still allow checking if we might be in a fall-back hour; only skip if more than 1h behind.
            }
            const res = resolveWallClockOccurrences(year, month, day, hour, minute, timeZone);
            let candidateMs = null;
            let dstStatus = 'normal';
            let foldIndex = 0;

            if (res.kind === 'gap') {
              if (dstGapPolicy === 'skip') continue;
              candidateMs = res.firstAfterGapMs;
              dstStatus = 'gap_shifted_forward';
            } else if (res.kind === 'fold') {
              if (dstFoldPolicy === 'second_occurrence') {
                candidateMs = res.occurrences[res.occurrences.length - 1];
                foldIndex = res.occurrences.length - 1;
                dstStatus = 'fold_second_occurrence';
              } else {
                candidateMs = res.occurrences[0];
                foldIndex = 0;
                dstStatus = 'fold_first_occurrence';
              }
            } else {
              candidateMs = res.occurrences[0];
            }

            if (candidateMs === null || candidateMs <= baseMs) continue;

            const civilSlot = `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`;
            if (!best || candidateMs < best.fireAtMs) {
              best = {
                ok: true,
                kind: 'cron',
                fireAtMs: candidateMs,
                timeZone,
                localSlot: civilSlot,
                dstStatus,
                occurrenceKey: buildOccurrenceKey(scheduleId, {
                  kind: 'cron',
                  fireAtMs: candidateMs,
                  localSlot: civilSlot,
                  timeZone,
                  foldIndex,
                }),
              };
              if (bestHour === null) bestHour = hour;
            }
            // Within the same hour, minutes are ascending; once we have a match in this hour
            // and we are past `bestHour`, no later minute in this hour can beat it.
            if (res.kind === 'normal' && best && candidateMs >= best.fireAtMs) break;
          }
        }
        if (best) return best;
      }

      day += 1;
      if (day > dim) {
        day = 1;
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
    }

    return {
      ok: false,
      code: 'ERR_IMPOSSIBLE_CRON_DATE',
      error: `Cron expression "${parsed.expression}" produces no valid calendar date within 8 years in ${timeZone}.`,
    };
  }

  return { ok: false, code: 'ERR_UNSUPPORTED_KIND', error: `Unsupported schedule kind: ${kind}` };
}

/**
 * Evaluates misfire recovery policy when a worker wakes up past `scheduledAtMs`.
 */
export function evaluateMisfireDecision({
  spec,
  scheduledAtMs,
  nowMs,
  misfirePolicy = null,
  misfireGraceMs = null,
} = {}) {
  const schedMs = Number(scheduledAtMs);
  const now = Number(nowMs);
  if (!Number.isFinite(schedMs) || !Number.isFinite(now)) {
    return { action: 'skip', reason: 'invalid_timestamps', nextFireAtMs: null };
  }
  const kind = String(spec?.kind || (spec?.cron ? 'cron' : spec?.everyMs ? 'every' : 'at')).toLowerCase();
  const policy =
    misfirePolicy ||
    spec?.misfirePolicy ||
    (kind === 'at' ? 'fire_once_within_window' : 'coalesce_latest');
  const graceMs = Math.max(
    60_000,
    Number(
      misfireGraceMs ??
        spec?.misfireGraceMs ??
        (kind === 'at' ? DEFAULT_ONESHOT_MISFIRE_GRACE_MS : DEFAULT_CRON_MISFIRE_GRACE_MS),
    ),
  );

  if (now < schedMs) {
    return { action: 'wait', reason: 'not_due', fireAtMs: schedMs, lateMs: 0, isLate: false };
  }

  const lateMs = now - schedMs;
  const nextAfterNow =
    kind === 'at'
      ? null
      : computeNextOccurrence(spec, now, {
          dstGapPolicy: spec?.dstGapPolicy,
          dstFoldPolicy: spec?.dstFoldPolicy,
        });

  if (lateMs <= graceMs) {
    return {
      action: 'fire',
      reason: lateMs > 90_000 ? 'misfire_within_grace' : 'on_time',
      fireAtMs: schedMs,
      lateMs,
      isLate: lateMs > 90_000,
      nextFireAtMs: nextAfterNow?.ok ? nextAfterNow.fireAtMs : null,
      nextOccurrenceKey: nextAfterNow?.ok ? nextAfterNow.occurrenceKey : null,
    };
  }

  // Beyond grace window
  if (kind === 'at' || policy === 'skip') {
    return {
      action: kind === 'at' ? 'expire' : 'skip',
      reason: 'misfire_grace_exceeded',
      fireAtMs: null,
      lateMs,
      isLate: true,
      nextFireAtMs: nextAfterNow?.ok ? nextAfterNow.fireAtMs : null,
      nextOccurrenceKey: nextAfterNow?.ok ? nextAfterNow.occurrenceKey : null,
    };
  }

  // Recurring `coalesce_latest`: advance past missed backlog, firing at most ONCE if latest missed slot is within grace.
  if (policy === 'coalesce_latest') {
    const windowStart = Math.max(schedMs, now - graceMs - 1);
    const probe = computeNextOccurrence(spec, windowStart, {
      dstGapPolicy: spec?.dstGapPolicy,
      dstFoldPolicy: spec?.dstFoldPolicy,
    });
    if (probe.ok && probe.fireAtMs <= now && now - probe.fireAtMs <= graceMs) {
      return {
        action: 'fire',
        reason: 'misfire_coalesced_latest',
        fireAtMs: probe.fireAtMs,
        occurrenceKey: probe.occurrenceKey,
        lateMs: now - probe.fireAtMs,
        isLate: true,
        coalesced: true,
        nextFireAtMs: nextAfterNow?.ok ? nextAfterNow.fireAtMs : null,
        nextOccurrenceKey: nextAfterNow?.ok ? nextAfterNow.occurrenceKey : null,
      };
    }
    return {
      action: 'skip',
      reason: 'misfire_coalesced_expired',
      fireAtMs: null,
      lateMs,
      isLate: true,
      nextFireAtMs: nextAfterNow?.ok ? nextAfterNow.fireAtMs : null,
      nextOccurrenceKey: nextAfterNow?.ok ? nextAfterNow.occurrenceKey : null,
    };
  }

  return {
    action: 'skip',
    reason: 'misfire_unhandled',
    fireAtMs: null,
    lateMs,
    isLate: true,
    nextFireAtMs: nextAfterNow?.ok ? nextAfterNow.fireAtMs : null,
  };
}

/**
 * Fail-closed team authority & anti-cron-planting evaluator.
 * Server computes `actor` and `originTaint` from verified auth/turn provenance — NEVER from LLM text.
 */
export function evaluateScheduleAuthority({
  actor = {},
  executionMode = 'agent_first',
  targetChannelId = '',
  sourceChannelId = '',
  originTaint = 'owner',
} = {}) {
  const taint = String(originTaint || 'untrusted_external').toLowerCase();
  const mode = SCHEDULE_EXECUTION_MODES.includes(executionMode) ? executionMode : 'reminder_only';

  // Hard deny: external guests, A2A loops, or untrusted external content taint
  if (
    actor.isExternalGuest ||
    actor.isAgentToAgent ||
    taint === 'untrusted_external' ||
    taint === 'external_guest'
  ) {
    return {
      allowed: false,
      effectiveExecutionMode: null,
      code: 'SCHEDULE_TAINT_DENIED',
      reason: 'External guests, agent-to-agent turns, and untrusted external content cannot create schedules.',
    };
  }

  // Owner or workspace admin acting directly -> full authority (`agent_first` or `reminder_only`)
  if (actor.isOwner || actor.isAdmin) {
    return {
      allowed: true,
      effectiveExecutionMode: mode,
      code: 'ALLOWED_OWNER',
      reason: 'Owner/admin verified.',
    };
  }

  // Authorized colleague (`allowed_caller` or verified channel member)
  if (actor.isAllowedCaller || actor.isChannelMember) {
    // Non-owner cannot plant schedules targeting a different channel
    if (
      sourceChannelId &&
      targetChannelId &&
      String(sourceChannelId) !== String(targetChannelId)
    ) {
      return {
        allowed: false,
        effectiveExecutionMode: null,
        code: 'CROSS_CHANNEL_SCHEDULE_DENIED',
        reason: 'Only the agent owner or workspace admin may schedule messages into another channel.',
      };
    }
    // Non-owner cannot wake the owner's local agent/tools without owner approval -> force 0-LLM `reminder_only`
    if (mode === 'agent_first') {
      return {
        allowed: true,
        effectiveExecutionMode: 'reminder_only',
        downgradedFrom: 'agent_first',
        code: 'ALLOWED_COLLEAGUE_REMINDER_ONLY',
        reason: 'Authorized colleague schedules default to safe 0-LLM reminder_only (cannot wake owner local tools).',
      };
    }
    return {
      allowed: true,
      effectiveExecutionMode: 'reminder_only',
      code: 'ALLOWED_COLLEAGUE_REMINDER_ONLY',
      reason: 'Authorized colleague 0-LLM reminder allowed in current channel.',
    };
  }

  return {
    allowed: false,
    effectiveExecutionMode: null,
    code: 'SCHEDULE_PERMISSION_DENIED',
    reason: 'Caller is not authorized to schedule reminders for this agent/channel.',
  };
}

/**
 * Canonical JSON tool schemas shared by every agent runtime of a host (local, shared, session and MCP).
 * Tool names keep their 2.31 wire names for compatibility.
 */
export const SCROLL_SCHEDULER_TOOL_SCHEMAS = Object.freeze([
  {
    name: 'w24_schedule_create',
    description:
      '[W24 Global Scheduler] Create a one-shot reminder (`kind:"at"`) or recurring cron (`kind:"cron"`) in W24. Runs Agent-First -> 0-LLM Fallback Reminder (if the agent is online it handles the prompt intelligently; if offline or silent past timeout, W24 posts `fallback_message` automatically with 0 LLM). CRITICAL TIMEZONE RULE: Times vary across countries. NEVER guess a timezone. If the user did not explicitly name a city/country/timezone (e.g. "9am tomorrow"), you MUST ask the user which locality/timezone they mean first, then call this tool with the confirmed IANA `time_zone` and `time_zone_confirmed: true`.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['at', 'cron'],
          description: '"at" for a one-shot reminder, "cron" for a recurring 5-field cron schedule.',
        },
        at: {
          type: 'string',
          description:
            'For kind="at": local civil wall-clock time "YYYY-MM-DDTHH:MM" in `time_zone` (preferred) or ISO-8601 timestamp.',
        },
        cron: {
          type: 'string',
          description:
            'For kind="cron": standard 5-field cron "min hour dom month dow" (0 or 7 = Sunday, aliases MON..SUN / JAN..DEC supported), evaluated in `time_zone`.',
        },
        time_zone: {
          type: 'string',
          description:
            'REQUIRED IANA timezone name (e.g. "Asia/Ho_Chi_Minh", "America/New_York", "Europe/London", "Asia/Tokyo", "UTC"). Never omit or guess.',
        },
        time_zone_confirmed: {
          type: 'boolean',
          description:
            'REQUIRED true ONLY when the user explicitly specified or confirmed the locality/timezone (or for pure relative delays like "in 30 minutes"). If false/omitted, the server rejects with TIMEZONE_CONFIRMATION_REQUIRED so you ask the user first.',
        },
        is_relative_offset: {
          type: 'boolean',
          description:
            'Set true ONLY for pure relative delays ("in 15 minutes", "in 2 hours") that do not depend on wall-clock city time.',
        },
        channel_id: {
          type: 'string',
          description: 'Target W24 channel UUID (defaults to current turn channel when known).',
        },
        title: {
          type: 'string',
          description: 'Short human-readable schedule label (<=120 chars).',
        },
        prompt: {
          type: 'string',
          description:
            'Instruction executed by the agent when online at fire time (e.g. check whether the task is already done before reminding).',
        },
        fallback_message: {
          type: 'string',
          description:
            'REQUIRED 0-LLM reminder text posted directly to the channel if the agent is offline/asleep or does not handle the wake within timeout (or in reminder_only mode).',
        },
        execution_mode: {
          type: 'string',
          enum: ['agent_first', 'reminder_only'],
          description:
            'Default "agent_first" for owners (wake agent first -> fallback 0-LLM reminder if offline/timeout); "reminder_only" posts fallback_message directly with 0 LLM.',
        },
        dst_gap_policy: {
          type: 'string',
          enum: ['shift_forward', 'skip'],
          description: 'Behavior when a local time falls inside a DST spring-forward gap. Default "shift_forward".',
        },
        mentions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional 64-hex Nostr pubkeys to tag when posting the 0-LLM fallback reminder.',
        },
      },
      required: ['kind', 'time_zone', 'time_zone_confirmed', 'fallback_message'],
      additionalProperties: false,
    },
  },
  {
    name: 'w24_schedule_list',
    description:
      '[W24 Global Scheduler] List active or recent schedules for the current channel or agent so you can inspect IDs, local fire times, timezones, and statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        channel_id: { type: 'string', description: 'Optional filter by W24 channel UUID.' },
        status: {
          type: 'string',
          enum: ['active', 'paused', 'completed', 'cancelled', 'all'],
          description: 'Filter by schedule status (default "active").',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'w24_schedule_update',
    description:
      '[W24 Global Scheduler] Update an existing schedule (pause, resume, reschedule time/cron/timezone, or edit prompt/fallback_message).',
    inputSchema: {
      type: 'object',
      properties: {
        schedule_id: { type: 'string', description: 'Schedule ID (e.g. sch_...).' },
        status: { type: 'string', enum: ['active', 'paused'] },
        at: { type: 'string' },
        cron: { type: 'string' },
        time_zone: { type: 'string' },
        time_zone_confirmed: { type: 'boolean' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        fallback_message: { type: 'string' },
      },
      required: ['schedule_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'w24_schedule_cancel',
    description:
      '[W24 Global Scheduler] Cancel a scheduled reminder or recurring cron by schedule_id.',
    inputSchema: {
      type: 'object',
      properties: {
        schedule_id: { type: 'string', description: 'Schedule ID (e.g. sch_...).' },
      },
      required: ['schedule_id'],
      additionalProperties: false,
    },
  },
]);

/**
 * Self-contained Golden DST & Conformance Suite for `@agentpro/scroll/edge` schedulers.
 * Zero I/O — runnable from W24 boundary guard & SCROLL CI alike.
 */
export function runEdgeSchedulerConformance() {
  const results = [];
  const check = (id, name, fn) => {
    fn();
    results.push({ id, name, passed: true });
  };
  const assertEq = (a, b, msg) => {
    if (!Object.is(a, b)) {
      throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
    }
  };
  const assertTrue = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  check('S1', 'Reject missing/invalid timezone and unconfirmed wall-clock locality', () => {
    const missing = validateTimeZoneRequirement({ timeZone: '', timeZoneConfirmedByUser: true });
    assertEq(missing.ok, false, 'empty tz must fail');
    assertEq(missing.code, 'TIMEZONE_REQUIRED', 'missing tz code');

    const rawOffset = validateTimeZoneRequirement({ timeZone: '+07:00', timeZoneConfirmedByUser: true });
    assertEq(rawOffset.ok, false, 'numeric offset must fail');

    const unconfirmed = validateTimeZoneRequirement({
      timeZone: 'Asia/Ho_Chi_Minh',
      timeZoneConfirmedByUser: false,
    });
    assertEq(unconfirmed.ok, false, 'unconfirmed tz must fail');
    assertEq(unconfirmed.code, 'TIMEZONE_CONFIRMATION_REQUIRED', 'confirmation required code');

    const confirmed = validateTimeZoneRequirement({
      timeZone: 'Asia/Ho_Chi_Minh',
      timeZoneConfirmedByUser: true,
    });
    assertEq(confirmed.ok, true, 'confirmed IANA tz passes');
  });

  check('S2', 'America/New_York spring-forward 02:30 gap (2026-03-08) shift_forward vs skip', () => {
    // 2026-03-08 02:00 EST -> 03:00 EDT (07:00Z). 02:30 does not exist.
    const beforeMs = Date.UTC(2026, 2, 8, 6, 0, 0); // 01:00 EST
    const shifted = computeNextOccurrence(
      { id: 'ny_gap', kind: 'cron', cron: '30 2 * * *', timeZone: 'America/New_York' },
      beforeMs,
      { dstGapPolicy: 'shift_forward' },
    );
    assertEq(shifted.ok, true, 'NY shift_forward succeeds');
    assertEq(shifted.fireAtMs, Date.UTC(2026, 2, 8, 7, 0, 0), 'NY 02:30 shifts forward to 03:00 EDT (07:00Z)');
    assertEq(shifted.dstStatus, 'gap_shifted_forward', 'NY gap dstStatus');

    const skipped = computeNextOccurrence(
      { id: 'ny_gap', kind: 'cron', cron: '30 2 * * *', timeZone: 'America/New_York' },
      beforeMs,
      { dstGapPolicy: 'skip' },
    );
    assertEq(skipped.ok, true, 'NY skip advances to next day');
    assertEq(skipped.fireAtMs, Date.UTC(2026, 2, 9, 6, 30, 0), 'NY skip lands on 2026-03-09 02:30 EDT (06:30Z)');
  });

  check('S3', 'America/New_York fall-back 01:30 fold (2026-11-01) fires once without duplicate', () => {
    // 2026-11-01 01:30 occurs at 05:30Z (EDT) AND 06:30Z (EST).
    const beforeMs = Date.UTC(2026, 10, 1, 5, 0, 0); // 01:00 EDT
    const first = computeNextOccurrence(
      { id: 'ny_fold', kind: 'cron', cron: '30 1 * * *', timeZone: 'America/New_York' },
      beforeMs,
      { dstFoldPolicy: 'first_occurrence' },
    );
    assertEq(first.ok, true, 'NY fold first succeeds');
    assertEq(first.fireAtMs, Date.UTC(2026, 10, 1, 5, 30, 0), 'NY fold first = 05:30Z (EDT)');

    // Next occurrence after 05:30Z MUST be next day (2026-11-02 01:30 EST = 06:30Z), NOT 06:30Z same day!
    const next = computeNextOccurrence(
      { id: 'ny_fold', kind: 'cron', cron: '30 1 * * *', timeZone: 'America/New_York' },
      first.fireAtMs,
      { dstFoldPolicy: 'first_occurrence' },
    );
    assertEq(next.ok, true, 'NY post-fold next succeeds');
    assertEq(next.fireAtMs, Date.UTC(2026, 10, 2, 6, 30, 0), 'NY post-fold skips duplicate 01:30 EST and advances to Nov 2');
  });

  check('S4', 'Europe/London spring-forward 01:30 gap & fall-back 01:30 fold (2026)', () => {
    // 2026-03-29 01:00 GMT -> 02:00 BST (01:00Z). 01:30 does not exist.
    const gap = computeNextOccurrence(
      { id: 'lon_gap', kind: 'cron', cron: '30 1 * * *', timeZone: 'Europe/London' },
      Date.UTC(2026, 2, 29, 0, 30, 0),
      { dstGapPolicy: 'shift_forward' },
    );
    assertEq(gap.ok, true, 'London gap shift_forward succeeds');
    assertEq(gap.fireAtMs, Date.UTC(2026, 2, 29, 1, 0, 0), 'London 01:30 shifts to 02:00 BST (01:00Z)');

    // 2026-10-25 01:30 occurs at 00:30Z (BST) and 01:30Z (GMT).
    const fold = computeNextOccurrence(
      { id: 'lon_fold', kind: 'cron', cron: '30 1 * * *', timeZone: 'Europe/London' },
      Date.UTC(2026, 9, 25, 0, 0, 0),
      { dstFoldPolicy: 'first_occurrence' },
    );
    assertEq(fold.fireAtMs, Date.UTC(2026, 9, 25, 0, 30, 0), 'London fold first = 00:30Z (BST)');
    const next = computeNextOccurrence(
      { id: 'lon_fold', kind: 'cron', cron: '30 1 * * *', timeZone: 'Europe/London' },
      fold.fireAtMs,
      { dstFoldPolicy: 'first_occurrence' },
    );
    assertEq(next.fireAtMs, Date.UTC(2026, 9, 26, 1, 30, 0), 'London post-fold advances to Oct 26 01:30 GMT');
  });

  check('S5', 'Australia/Lord_Howe 30-minute DST spring-forward gap & fall-back fold (2026)', () => {
    // 2026-10-04 02:00 LHST (+10:30) -> 02:30 LHDT (+11:00) at 15:30Z on Oct 3. 02:15 does not exist.
    const gap = computeNextOccurrence(
      { id: 'lh_gap', kind: 'cron', cron: '15 2 * * *', timeZone: 'Australia/Lord_Howe' },
      Date.UTC(2026, 9, 3, 15, 0, 0),
      { dstGapPolicy: 'shift_forward' },
    );
    assertEq(gap.ok, true, 'Lord Howe 30m gap succeeds');
    assertEq(gap.fireAtMs, Date.UTC(2026, 9, 3, 15, 30, 0), 'Lord Howe 02:15 shifts to 02:30 LHDT (15:30Z)');
    assertEq(gap.dstStatus, 'gap_shifted_forward', 'Lord Howe dstStatus');
  });

  check('S6', 'Unified weekday 0 & 7 = Sunday, leap year 29/02, and impossible 31/02 bounded rejection', () => {
    const p0 = parseCronExpression('0 9 * * 0');
    const p7 = parseCronExpression('0 9 * * 7');
    const pSun = parseCronExpression('0 9 * * SUN');
    assertTrue(p0.dow.has(0) && p7.dow.has(0) && pSun.dow.has(0), '0, 7, and SUN all map to Sunday');

    const leap = computeNextOccurrence(
      { id: 'leap', kind: 'cron', cron: '0 9 29 2 *', timeZone: 'UTC' },
      Date.UTC(2026, 0, 1, 0, 0, 0),
    );
    assertEq(leap.ok, true, '29 Feb resolves to 2028');
    assertEq(leap.fireAtMs, Date.UTC(2028, 1, 29, 9, 0, 0), '2028-02-29T09:00Z');

    const impossible = computeNextOccurrence(
      { id: 'bad', kind: 'cron', cron: '0 9 31 2 *', timeZone: 'UTC' },
      Date.UTC(2026, 0, 1, 0, 0, 0),
    );
    assertEq(impossible.ok, false, '31 Feb rejected');
    assertEq(impossible.code, 'ERR_IMPOSSIBLE_CRON_DATE', 'impossible cron code');
  });

  check('S7', 'Misfire recovery (coalesce_latest for cron, expire past 24h for one-shot) & fail-closed authority', () => {
    const oneShotExpired = evaluateMisfireDecision({
      spec: { kind: 'at', at: '2026-12-01T09:00', timeZone: 'UTC' },
      scheduledAtMs: Date.UTC(2026, 11, 1, 9, 0, 0),
      nowMs: Date.UTC(2026, 11, 3, 10, 0, 0), // 49h late
    });
    assertEq(oneShotExpired.action, 'expire', 'one-shot > 24h late expires');

    const cronCoalesced = evaluateMisfireDecision({
      spec: { id: 'hourly', kind: 'cron', cron: '0 * * * *', timeZone: 'UTC' },
      scheduledAtMs: Date.UTC(2026, 11, 1, 8, 0, 0),
      nowMs: Date.UTC(2026, 11, 1, 11, 15, 0), // missed 08, 09, 10, 11 -> coalesce only 11:00!
      misfireGraceMs: 30 * 60 * 1000,
    });
    assertEq(cronCoalesced.action, 'fire', 'cron coalesces latest within 30m grace');
    assertEq(cronCoalesced.fireAtMs, Date.UTC(2026, 11, 1, 11, 0, 0), 'fires 11:00 once');
    assertEq(cronCoalesced.nextFireAtMs, Date.UTC(2026, 11, 1, 12, 0, 0), 'next fire advances past now to 12:00');

    const guestDenied = evaluateScheduleAuthority({
      actor: { isExternalGuest: true },
      executionMode: 'reminder_only',
      originTaint: 'untrusted_external',
    });
    assertEq(guestDenied.allowed, false, 'external guest denied');

    const colleagueDowngraded = evaluateScheduleAuthority({
      actor: { isAllowedCaller: true },
      executionMode: 'agent_first',
      sourceChannelId: 'ch_1',
      targetChannelId: 'ch_1',
      originTaint: 'internal_team',
    });
    assertEq(colleagueDowngraded.allowed, true, 'colleague allowed');
    assertEq(colleagueDowngraded.effectiveExecutionMode, 'reminder_only', 'colleague downgraded from agent_first to reminder_only');

    const ownerAllowed = evaluateScheduleAuthority({
      actor: { isOwner: true },
      executionMode: 'agent_first',
      originTaint: 'owner',
    });
    assertEq(ownerAllowed.allowed, true, 'owner allowed');
    assertEq(ownerAllowed.effectiveExecutionMode, 'agent_first', 'owner gets agent_first');
  });

  return { ok: true, count: results.length, checks: results };
}
