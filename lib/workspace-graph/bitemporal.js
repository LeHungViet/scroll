// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` True Bi-Temporal Interval Planner.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Fixes the v2.6 `closeOpenRevision` bug where scheduling a future-dated rule erased
// current truth. Uses leakproof `int8` epoch millisecond windows [validFromMs, validToMs)
// paired with transaction time [knownFromMs, knownToMs).
import { foldUnicodeText } from '../job-i18n.js';

export const TEMPORAL_WRITE_OPS = Object.freeze([
  'supersede',
  'correct',
  'assert_coexistent',
]);

/**
 * Checks whether a claim is effective at `validAtMs` and known at `knownAtMs`.
 * Matches PG 18 leakproof `int8` predicates (`valid_from_ms <= q AND (valid_to_ms IS NULL OR valid_to_ms > q)`).
 */
export function isClaimValidAt(claim, { validAtMs = null, knownAtMs = null } = {}) {
  if (!claim || typeof claim !== 'object') return false;
  if (validAtMs !== null && validAtMs !== undefined) {
    const v = Number(validAtMs);
    if (!Number.isSafeInteger(v)) return false;
    if (claim.validFromMs > v) return false;
    if (claim.validToMs !== null && claim.validToMs !== undefined && claim.validToMs <= v) return false;
    if (claim.foresightUntilMs !== null && claim.foresightUntilMs !== undefined && claim.foresightUntilMs <= v) return false;
  }
  if (knownAtMs !== null && knownAtMs !== undefined) {
    const k = Number(knownAtMs);
    if (!Number.isSafeInteger(k)) return false;
    if (claim.knownFromMs > k) return false;
    if (claim.knownToMs !== null && claim.knownToMs !== undefined && claim.knownToMs <= k) return false;
  }
  return true;
}

export function validWindowsOverlap(a, b) {
  const aEnd = a.validToMs == null ? Infinity : a.validToMs;
  const bEnd = b.validToMs == null ? Infinity : b.validToMs;
  return a.validFromMs < bEnd && b.validFromMs < aEnd;
}

/**
 * Detects write-time slot conflicts among currently live claims sharing `slotHmac`.
 */
export function detectSlotConflicts({ existingClaims = [], incomingClaim } = {}) {
  if (!incomingClaim?.slotHmac) return [];
  const incomingNormVal = foldUnicodeText(incomingClaim.valueCanonical || incomingClaim.statement || '');
  const conflicts = [];
  for (const c of existingClaims) {
    if (!c || c.claimId === incomingClaim.claimId) continue;
    if (!c.isLive || c.status !== 'active') continue;
    if (c.slotHmac !== incomingClaim.slotHmac) continue;
    if (!validWindowsOverlap(c, incomingClaim)) continue;
    const existingNormVal = foldUnicodeText(c.valueCanonical || c.statement || '');
    if (existingNormVal !== incomingNormVal) {
      conflicts.push(c);
    }
  }
  return conflicts;
}

/**
 * Plans exact bi-temporal mutations for an incoming claim against existing live claims in the same slot.
 *
 * Key invariant (fixes Defect #1):
 * - If `op === 'supersede'` and `incomingClaim.validFromMs > existing.validFromMs`,
 *   `existing` is NOT closed/erased! Instead, `existing.validToMs` is trimmed to `incomingClaim.validFromMs`,
 *   keeping BOTH the current rule (valid before `incomingClaim.validFromMs`) AND the future rule
 *   (valid from `incomingClaim.validFromMs` onward) simultaneously live (`isLive = true`)!
 * - If `op === 'supersede'` and `incomingClaim.validFromMs <= existing.validFromMs` (or `op === 'correct'`),
 *   `existing` is marked `status = 'superseded'`, `isLive = false`, `knownToMs = nowMs`.
 */
export function planTemporalWrite({
  existingClaims = [],
  incomingClaim,
  op = 'supersede',
  nowMs = Date.now(),
} = {}) {
  if (!TEMPORAL_WRITE_OPS.includes(op)) {
    const err = new Error(`ERR_UNKNOWN_TEMPORAL_OP: ${op}`);
    err.code = 'ERR_UNKNOWN_TEMPORAL_OP';
    throw err;
  }
  if (!incomingClaim || typeof incomingClaim !== 'object') {
    const err = new Error('ERR_INCOMING_CLAIM_REQUIRED');
    err.code = 'ERR_INCOMING_CLAIM_REQUIRED';
    throw err;
  }

  const updates = [];
  if (op === 'assert_coexistent') {
    return { op, insert: incomingClaim, updates };
  }

  for (const existing of existingClaims) {
    if (!existing || existing.claimId === incomingClaim.claimId) continue;
    if (!existing.isLive || existing.status !== 'active') continue;
    if (incomingClaim.slotHmac && existing.slotHmac !== incomingClaim.slotHmac) continue;

    if (op === 'correct') {
      updates.push({
        claimId: existing.claimId,
        action: 'close_known',
        patch: {
          knownToMs: nowMs,
          status: 'superseded',
          isLive: false,
          supersededBy: incomingClaim.claimId,
        },
      });
      continue;
    }

    // op === 'supersede': only touch existing claims whose valid window overlaps incomingClaim
    if (!validWindowsOverlap(existing, incomingClaim)) continue;

    const existingEnd = existing.validToMs == null ? Infinity : existing.validToMs;
    const hasPostContinuation =
      incomingClaim.validToMs != null && incomingClaim.validToMs < existingEnd;

    if (incomingClaim.validFromMs > existing.validFromMs) {
      // Trim the valid-time upper bound ONLY: current truth remains intact before `incomingClaim.validFromMs`!
      // Store adapter closes the original transaction-time version (`knownToMs = nowMs`) and writes the
      // trimmed version so time-travel queries (`knownAtMs < nowMs`) still see pre-trim truth.
      updates.push({
        claimId: existing.claimId,
        action: 'trim_valid_to',
        patch: {
          validToMs: incomingClaim.validFromMs,
          knownToMs: nowMs,
          isLive: true,
          status: 'active',
        },
      });
    } else {
      // Incoming claim starts at or before existing claim's validFrom -> close existing segment.
      updates.push({
        claimId: existing.claimId,
        action: 'supersede_full',
        patch: {
          knownToMs: nowMs,
          status: 'superseded',
          isLive: false,
          supersededBy: incomingClaim.claimId,
        },
      });
    }

    // Continuation split: if a bounded temporary rule (`[10, 20)`) overlaps a longer/unbounded standing rule
    // (`[0, ∞)`), emit a continuation segment `[20, ∞)` carrying the stable `lineageId` so forget/retract/delete
    // always applies atomically to every version of the claim!
    if (hasPostContinuation) {
      const baseLineageId =
        existing.metadata?.lineageId
        || String(existing.claimId || '').replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
      const contId = `${baseLineageId}__cont_${incomingClaim.validToMs}`;
      updates.push({
        claimId: contId,
        sourceClaimId: existing.claimId,
        action: 'insert_continuation',
        claim: {
          ...existing,
          claimId: contId,
          validFromMs: incomingClaim.validToMs,
          validToMs: existing.validToMs ?? null,
          knownFromMs: nowMs,
          knownToMs: null,
          status: 'active',
          isLive: true,
          supersededBy: null,
          metadata: {
            ...(existing.metadata || {}),
            lineageId: baseLineageId,
          },
        },
      });
    }
  }

  return { op, insert: incomingClaim, updates };
}
