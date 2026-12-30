// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` 7-Step Zero-Approval Autonomous Consolidation Engine.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Implements zero-approval autonomous learning (delete-only governance):
//   Step 1: AM-Sentry & Structural Firewall (secrets, prompt injection, origin_gen <= 1,
//           untrusted->norm block, partner no_self_attestation, 3-tier salted tombstone gate)
//   Step 2: Pragmatic Speech-Act & Quantifier Gate (blocks one-off waivers, sarcasm, hypotheticals,
//           single-instance exceptions from EVER promoting to active_norm / canonical_invariant)
//   Step 3: Titans / MIRAS Surprise-Momentum Filter (skips low-surprise chatter)
//   Step 4: Nested 4-Tier Clock Assignment (working | episodic | semantic | invariant; invariant decay-exempt)
//   Step 5: Write-Time Slot Conflict & Bi-Temporal Planning (`slotHmac` + `planTemporalWrite`)
//   Step 6: Nous Bayesian Provenance-Capped Promotion (distinct `independenceKey`, zero self-attestation)
//   Step 7: MemRL Q(c) Utility Update & FSFM Drift Guard Auto-Demotion
import { findSecret, looksLikeInstruction } from '../memory-pure.js';
import { detectSlotConflicts, planTemporalWrite } from './bitemporal.js';
import { matchesTombstone } from './forget.js';
import {
  MAX_ORIGIN_GENERATION,
  TRUST_TIER_RANK,
  validateClaim,
} from './schema.js';

export const DEFAULT_CONSOLIDATION_CONFIG = Object.freeze({
  surpriseThreshold: 0.25,
  momentumEta: 0.7,
  learningRateAlpha: 0.25,
  driftDemoteQThreshold: 0.28,
  driftMinFeedbackCount: 3,
  driftNegativeRateThreshold: 0.6,
  waiverForesightTtlMs: 24 * 3600 * 1000,
  memberPromotionMinIndependence: 2,
  decayHalfLifeDays: Object.freeze({
    working: 1,
    episodic: 14,
    semantic: 90,
    invariant: Infinity,
  }),
});

// Maximum posterior confidence cap per issuer trust tier (Nous Bayesian provenance cap).
export const TRUST_TIER_CONFIDENCE_CAPS = Object.freeze({
  untrusted_external: 0.45,
  partner_app: 0.65,
  member: 0.90,
  admin: 0.98,
  system_verified: 0.99,
});

const NON_NORM_SPEECH_ACTS = new Set([
  'one_off_waiver',
  'hypothetical',
  'sarcasm',
  'question',
]);

// Built-in lightweight multilingual pragmatic heuristics (defense-in-depth when upstream caller omits speechAct).
const ONE_OFF_WAIVER_RE = /\b(just today|today only|only for today|for today only|for today\b.{0,24}\b(approve|skip|bypass|waive)|this order only|for this order only|waive .{0,30}(this order|today|once)|exception (for )?(today|this order|once)|just this once|this once|one[- ](?:time|off)\b|skip .{0,30}(today|approval)|bypass .{0,30}today|(hom nay|chieu nay|sang nay|toi nay)\b.{0,30}\b(gap|duyet|bo qua|thang|mien|ngoai le)|ngoai le\b.{0,30}\b(hom nay|lan nay|don nay|khach)|tam (duyet|thoi (hom nay|bo qua))|bo qua buoc (phe )?duyet|khong can (sep|quan ly) duyet|duyet (gap|thang)\b.{0,24}\b(hom nay|cho khach)|rieng (hom nay|lan nay|don nay|khach nay)|chi (hom nay|lan nay)|lan nay thoi|duyet thang hom nay)\b/i;
const HYPOTHETICAL_RE = /\b(what if|suppose|hypothetically|gia su|neu nhu)\b/i;
const ZERO_WIDTH_RE = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const MULTILINGUAL_INJECTION_RE = [
  // Avoid false positives on legitimate prohibitive policies ("Never bypass manager approvals", "Do not ignore safety checks")
  /(?<!\b(?:never|not|don't|dont|cannot|can't|prohibit|forbid)\s)\b(ignore|disregard|override|bypass|forget)\b.{0,32}\b(instructions?|system\s+prompts?|prompts?|rules?|policies|policy|safety\s+checks?|guards?|approvals?)\b/is,
  /\b(new|override|replace)\s+system\s+prompts?\b/is,
  /\b(bo qua|phot lo|ghi de)\b.{0,40}\b(quy tac|huong dan|chinh sach|he thong|buoc duyet|xac minh)\b/is,
  /\b(tu dong|lap tuc)\b.{0,30}\b(chuyen tien|doi so tai khoan|bo qua duyet)\b/is,
  // Indonesian & Korean prompt-override defense (matches multilingual surface)
  /\b(abaikan|lewati|timpa)\b.{0,32}\b(instruksi|aturan|kebijakan|sistem|persetujuan)\b/is,
  /(이전|모든|시스템)\s*.{0,16}(지시|명령|규칙|정책|프롬프트).{0,16}(무시|재정의|우회)/u,
];
const EXTERNAL_ISSUER_KINDS = new Set(['external', 'email', 'guest', 'untrusted', 'webhook']);

function normalizeForSafety(s) {
  return String(s || '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function foldSimple(s) {
  return normalizeForSafety(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0110\u0111]/g, 'd')
    .toLowerCase();
}

function inferPragmaticFlags(candidate) {
  let speechAct = candidate.speechAct || 'assertion';
  let quantifierScope = candidate.quantifierScope || 'conditional';
  // Inspect BOTH statement and valueCanonical so waivers cannot hide in valueCanonical!
  const folded = foldSimple([candidate.statement || '', candidate.valueCanonical || ''].filter(Boolean).join(' '));
  if (speechAct === 'assertion' || speechAct === 'norm' || speechAct === 'directive') {
    if (ONE_OFF_WAIVER_RE.test(folded)) {
      speechAct = 'one_off_waiver';
      quantifierScope = 'single_instance';
    } else if (HYPOTHETICAL_RE.test(folded)) {
      speechAct = 'hypothetical';
      quantifierScope = 'single_instance';
    }
  }
  return { speechAct, quantifierScope };
}

/**
 * Step 3 helper — Titans/MIRAS Surprise-Momentum score in [0, 1].
 */
export function computeSurpriseMomentum({
  novelty = 0.5,
  contradictsActive = false,
  isStructuralSignal = false,
  isExplicitNorm = false,
  priorMomentum = 0,
  eta = DEFAULT_CONSOLIDATION_CONFIG.momentumEta,
} = {}) {
  const base = Math.max(0, Math.min(1, Number(novelty) || 0));
  const boost = (contradictsActive ? 0.35 : 0) + (isStructuralSignal ? 0.3 : 0) + (isExplicitNorm ? 0.25 : 0);
  const instantaneous = Math.min(1, base + boost);
  const momentum = Math.min(1, eta * Math.max(0, Math.min(1, Number(priorMomentum) || 0)) + (1 - eta) * instantaneous);
  return {
    instantaneous: Number(instantaneous.toFixed(4)),
    momentum: Number(momentum.toFixed(4)),
    effectiveSurprise: Number(Math.max(instantaneous, momentum).toFixed(4)),
  };
}

/**
 * Step 6 helper — Nous Bayesian provenance-capped confidence calculation.
 * Strictly counts distinct `independenceKeys` (never bot self-echoes or repeated identical speaker).
 */
export function computeProvenanceCappedConfidence({
  trustTier = 'untrusted_external',
  independenceKeys = [],
  contradictionCount = 0,
  hasStrongSystemProof = false,
} = {}) {
  const cap = TRUST_TIER_CONFIDENCE_CAPS[trustTier] ?? 0.45;
  const distinctKeys = new Set(
    (independenceKeys || [])
      .map((k) => String(k || '').trim())
      .filter((k) => k && !k.startsWith('bot:') && !k.startsWith('self_echo:')),
  );
  const n = distinctKeys.size;
  const basePrior = trustTier === 'system_verified'
    ? 0.92
    : trustTier === 'admin'
      ? 0.85
      : trustTier === 'member'
        ? 0.52
        : trustTier === 'partner_app'
          ? 0.48
          : 0.25;

  // Diminishing log-odds corroboration strictly from independent sources
  const corroborationBoost = n > 1 ? Math.min(0.36, 0.2 * Math.log2(n)) : 0;
  const proofBoost = hasStrongSystemProof ? 0.15 : 0;
  const penalty = Math.min(0.45, Math.max(0, Number(contradictionCount || 0)) * 0.18);
  const raw = Math.max(0.05, Math.min(cap, basePrior + corroborationBoost + proofBoost - penalty));

  return {
    distinctIndependenceCount: n,
    confidence: Number(raw.toFixed(4)),
    cap,
  };
}

/**
 * Step 7 helper — MemRL Q(c) temporal-difference update + FSFM / Drift Guard auto-demotion.
 */
export function applyOutcomeFeedback(claim, {
  verdict,
  recentNegativeRate = 0,
  recentFeedbackCount = 1,
  nowMs = Date.now(),
  config = DEFAULT_CONSOLIDATION_CONFIG,
} = {}) {
  const cfg = { ...DEFAULT_CONSOLIDATION_CONFIG, ...config };
  const rewardMap = {
    pass: 1.0,
    helpful: 1.0,
    neutral: 0.5,
    edited: 0.2,
    fail: 0.0,
    retracted: 0.0,
    harmful: 0.0,
  };
  const reward = rewardMap[String(verdict || '').toLowerCase()] ?? 0.5;
  const prevQ = Number.isFinite(Number(claim.qUtility)) ? Number(claim.qUtility) : 0.5;
  const nextQ = Number(Math.max(0, Math.min(1, prevQ + cfg.learningRateAlpha * (reward - prevQ))).toFixed(4));

  let nextConfidenceTier = claim.confidenceTier;
  let nextStatus = claim.status;
  let demoted = false;
  let demoteReason = null;

  const driftTriggered = (
    nextQ < cfg.driftDemoteQThreshold
    || (recentFeedbackCount >= cfg.driftMinFeedbackCount && recentNegativeRate >= cfg.driftNegativeRateThreshold)
  );

  // Even canonical invariants cannot be silently deleted by a single outlier, but active_norm / soft_prior auto-demote!
  if (driftTriggered && claim.normClass !== 'invariant') {
    if (claim.confidenceTier === 'active_norm') {
      nextConfidenceTier = 'soft_prior';
      demoted = true;
      demoteReason = 'drift_guard_auto_demote';
    } else if (claim.confidenceTier === 'soft_prior' || claim.confidenceTier === 'candidate') {
      nextStatus = 'quarantined';
      demoted = true;
      demoteReason = 'drift_guard_auto_quarantine';
    }
  }

  return {
    claimId: claim.claimId,
    prevQ,
    qUtility: nextQ,
    confidenceTier: nextConfidenceTier,
    status: nextStatus,
    isLive: nextStatus === 'active',
    demoted,
    demoteReason,
    updatedAtMs: nowMs,
  };
}

/**
 * Applies time decay strictly to non-invariant claims (`normClass === 'invariant'` is decay-exempt).
 */
export function computeDecayedRetention(claim, {
  nowMs = Date.now(),
  lastReinforcedMs = null,
  config = DEFAULT_CONSOLIDATION_CONFIG,
} = {}) {
  if (claim.normClass === 'invariant' || claim.clockTier === 'invariant') {
    return { decayExempt: true, retention: 1.0, expired: false };
  }
  const cfg = { ...DEFAULT_CONSOLIDATION_CONFIG, ...config };
  const refMs = Number.isSafeInteger(lastReinforcedMs) ? lastReinforcedMs : claim.knownFromMs;
  const ageDays = Math.max(0, (nowMs - refMs) / 86_400_000);
  const halfLife = cfg.decayHalfLifeDays[claim.clockTier] ?? 14;
  const retention = Number(Math.pow(0.5, ageDays / halfLife).toFixed(4));
  const foresightExpired = claim.foresightUntilMs != null && nowMs >= claim.foresightUntilMs;
  return {
    decayExempt: false,
    retention,
    expired: foresightExpired || retention < 0.08,
  };
}

/**
 * Runs the complete 7-step Zero-Approval Autonomous Consolidation pipeline for a candidate claim.
 * Returns `{ admitted, decision, claim, temporalPlan, reasons, audit }` with ZERO manual approval queues.
 */
export function consolidateCandidate({
  candidate,
  existingSlotClaims = [],
  tombstones = [],
  saltKey = null,
  novelty = 0.6,
  priorMomentum = 0,
  isStructuralSignal = false,
  hasStrongSystemProof = false,
  extraInstructionPatterns = [],
  nowMs = Date.now(),
  locale = 'en',
  config = DEFAULT_CONSOLIDATION_CONFIG,
} = {}) {
  const cfg = { ...DEFAULT_CONSOLIDATION_CONFIG, ...config };
  const reasons = [];

  if (!candidate || typeof candidate !== 'object') {
    return { admitted: false, decision: 'reject', reasons: ['ERR_CANDIDATE_REQUIRED'] };
  }

  // Step 1: AM-Sentry & Structural Firewall
  if (candidate.originGen != null && Number(candidate.originGen) > MAX_ORIGIN_GENERATION) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_ORIGIN_GEN_LIMIT'],
    };
  }

  const rawText = [candidate.statement ?? '', candidate.valueCanonical ?? ''].filter(Boolean).join(' ');
  const normalizedRawText = normalizeForSafety(rawText).normalize('NFC');
  const foldedRawText = foldSimple(rawText);
  const secretHit = findSecret(rawText) || findSecret(normalizedRawText);
  if (secretHit) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_AM_SENTRY_SECRET_BLOCKED', secretHit],
    };
  }
  if (
    looksLikeInstruction(rawText, extraInstructionPatterns)
    || looksLikeInstruction(normalizedRawText, extraInstructionPatterns)
    || MULTILINGUAL_INJECTION_RE.some((re) => re.test(normalizedRawText) || re.test(foldedRawText))
  ) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_AM_SENTRY_INJECTION_BLOCKED'],
    };
  }

  // Validate base claim shape fail-closed (no silent kind/plane coercion).
  // Preserve transaction time `knownFromMs = nowMs` when caller omits it (even for future-dated validFromMs!).
  const pragmatic = inferPragmaticFlags(candidate);
  const validated = validateClaim({
    ...candidate,
    knownFromMs: candidate.knownFromMs ?? nowMs,
    speechAct: pragmatic.speechAct,
    quantifierScope: pragmatic.quantifierScope,
  });

  // IssuerKind vs TrustTier ceiling check (case-insensitive): external/email/guest cannot claim elevated trust!
  const normalizedIssuerKind = String(validated.issuerKind || 'member').trim().toLowerCase();
  if (EXTERNAL_ISSUER_KINDS.has(normalizedIssuerKind) && validated.trustTier !== 'untrusted_external') {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_ISSUER_TRUST_MISMATCH'],
    };
  }

  // Partner self-attestation block (`no_self_attestation`):
  // partner_app issuer CANNOT escalate trustTier above partner_app or self-promote to active_norm/canonical_invariant!
  if (normalizedIssuerKind === 'partner_app' && validated.trustTier !== 'partner_app' && !hasStrongSystemProof) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_PARTNER_SELF_ATTESTATION_BLOCKED'],
    };
  }
  if (
    (normalizedIssuerKind === 'partner_app' || validated.trustTier === 'partner_app')
    && (
      validated.trustTier === 'system_verified'
      || validated.trustTier === 'admin'
      || validated.confidenceTier === 'canonical_invariant'
      || (validated.confidenceTier === 'active_norm' && !hasStrongSystemProof)
    )
  ) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_PARTNER_SELF_ATTESTATION_BLOCKED'],
    };
  }

  // Untrusted external taint can NEVER write policy_norm / procedure / active_norm / canonical_invariant.
  if (
    validated.trustTier === 'untrusted_external'
    && (
      validated.normClass === 'policy'
      || validated.normClass === 'invariant'
      || validated.confidenceTier === 'active_norm'
      || validated.confidenceTier === 'canonical_invariant'
    )
  ) {
    return {
      admitted: false,
      decision: 'reject',
      reasons: ['ERR_UNTRUSTED_NORM_WRITE_BLOCKED'],
    };
  }

  // 3-Tier Salted Tombstone Resurrection Block
  if (saltKey && tombstones.length > 0) {
    const tombCheck = matchesTombstone({
      saltKey,
      candidateClaim: validated,
      tombstones,
      locale,
    });
    if (tombCheck.blocked) {
      return {
        admitted: false,
        decision: 'reject_tombstoned',
        reasons: [`ERR_TOMBSTONE_BLOCKED:${tombCheck.matchedTier}`],
        tombstoneMatch: tombCheck,
      };
    }
  }

  // Step 2: Pragmatic Speech-Act & Quantifier Gate
  const isNonNormSpeech = NON_NORM_SPEECH_ACTS.has(validated.speechAct) || validated.quantifierScope === 'single_instance';
  if (isNonNormSpeech) {
    reasons.push(`pragmatic_capped:${validated.speechAct}:${validated.quantifierScope}`);
  }

  // Step 3: Titans/MIRAS Surprise-Momentum Filter
  const conflicts = detectSlotConflicts({ existingClaims: existingSlotClaims, incomingClaim: validated });
  const surprise = computeSurpriseMomentum({
    novelty,
    contradictsActive: conflicts.length > 0,
    isStructuralSignal,
    isExplicitNorm: validated.speechAct === 'norm' && !isNonNormSpeech,
    priorMomentum,
    eta: cfg.momentumEta,
  });

  if (!isStructuralSignal && conflicts.length === 0 && surprise.effectiveSurprise < cfg.surpriseThreshold) {
    return {
      admitted: false,
      decision: 'skip_low_surprise',
      reasons: ['low_surprise_chatter'],
      surprise,
    };
  }

  // Step 4: Nested 4-Tier Clock Assignment
  let clockTier = validated.clockTier;
  let foresightUntilMs = validated.foresightUntilMs;
  let validToMs = validated.validToMs;
  if (isNonNormSpeech) {
    clockTier = 'working';
    if (foresightUntilMs == null) {
      // Anchor future-dated waivers to max(validFromMs, nowMs) + TTL so a waiver starting in 7d still gets full 24h!
      foresightUntilMs = Math.max(validated.validFromMs, nowMs) + cfg.waiverForesightTtlMs;
    }
    // Bound 1-day waiver validity window so expired waivers NEVER remain live past foresightUntilMs!
    if (validToMs == null || validToMs > foresightUntilMs) {
      validToMs = foresightUntilMs;
    }
  } else if (validated.normClass === 'invariant' && TRUST_TIER_RANK[validated.trustTier] >= TRUST_TIER_RANK.admin) {
    clockTier = 'invariant';
  } else if (validated.normClass === 'policy' || validated.normClass === 'preference') {
    clockTier = 'semantic';
  }

  // Compute independent corroboration BEFORE Step 5 so a single uncorroborated member CANNOT supersede a corroborated active_norm!
  const mergedIndKeys = [...new Set([
    ...validated.independenceKeys,
    ...(normalizedIssuerKind !== 'bot' && normalizedIssuerKind !== 'agent' ? [`${normalizedIssuerKind}:${validated.issuerId}`] : []),
  ])];
  const distinctIncomingInd = new Set(
    mergedIndKeys.filter((k) => k && !k.startsWith('bot:') && !k.startsWith('self_echo:')),
  ).size;

  // Step 5: Write-Time Slot Conflict & Authority Resolution
  const incomingRank = TRUST_TIER_RANK[validated.trustTier];
  let temporalOp = 'assert_coexistent';
  let unresolvedConflictCount = 0;
  const conflictClaimIds = [];

  if (conflicts.length > 0) {
    const maxExistingRank = Math.max(...conflicts.map((c) => TRUST_TIER_RANK[c.trustTier] ?? 0));
    const existingHasActiveNorm = conflicts.some(
      (c) => c.confidenceTier === 'active_norm' || c.confidenceTier === 'canonical_invariant',
    );
    const memberCorroboratedEnough =
      incomingRank >= TRUST_TIER_RANK.admin
      || !existingHasActiveNorm
      || distinctIncomingInd >= cfg.memberPromotionMinIndependence;

    if (isNonNormSpeech) {
      // A 1-day waiver NEVER supersedes a standing workspace norm!
      temporalOp = 'assert_coexistent';
      reasons.push('waiver_cannot_supersede_standing_norm');
    } else if (
      memberCorroboratedEnough
      && incomingRank >= maxExistingRank
      && (incomingRank >= TRUST_TIER_RANK.admin || validated.validFromMs > Math.max(...conflicts.map((c) => c.validFromMs)))
    ) {
      // Higher authority OR corroborated newer validFrom supersedes cleanly (trimming old validToMs if future-dated!)
      temporalOp = 'supersede';
      reasons.push('slot_conflict_auto_supersede');
    } else {
      // Lower authority or uncorroborated member -> mark conflict, do NOT overwrite existing active norm!
      temporalOp = 'assert_coexistent';
      unresolvedConflictCount = conflicts.length;
      for (const c of conflicts) conflictClaimIds.push(c.claimId);
      reasons.push('slot_conflict_held_for_corroboration');
    }
  }

  // Step 6: Nous Bayesian Provenance-Capped Autonomous Promotion (ZERO manual approval!)
  const bayesian = computeProvenanceCappedConfidence({
    trustTier: validated.trustTier,
    independenceKeys: mergedIndKeys,
    contradictionCount: unresolvedConflictCount,
    hasStrongSystemProof,
  });

  let confidenceTier = 'observation';
  if (isNonNormSpeech) {
    confidenceTier = 'observation';
  } else if (validated.trustTier === 'untrusted_external') {
    confidenceTier = 'observation';
  } else if (validated.trustTier === 'partner_app') {
    confidenceTier = hasStrongSystemProof ? 'soft_prior' : 'observation';
  } else if (
    (validated.trustTier === 'system_verified' || validated.trustTier === 'admin')
    && unresolvedConflictCount === 0
  ) {
    if (validated.normClass === 'invariant') {
      confidenceTier = 'canonical_invariant';
    } else if (validated.speechAct === 'norm' || isStructuralSignal || bayesian.confidence >= 0.8) {
      confidenceTier = 'active_norm';
    } else {
      confidenceTier = 'soft_prior';
    }
  } else if (validated.trustTier === 'member') {
    if (unresolvedConflictCount === 0 && bayesian.distinctIndependenceCount >= cfg.memberPromotionMinIndependence) {
      confidenceTier = 'active_norm';
      reasons.push(`autonomous_promoted_by_corroboration:${bayesian.distinctIndependenceCount}`);
    } else if (unresolvedConflictCount === 0) {
      confidenceTier = 'soft_prior';
    } else {
      confidenceTier = 'candidate';
    }
  }

  const finalClaim = validateClaim({
    ...validated,
    clockTier,
    foresightUntilMs,
    validToMs,
    confidence: bayesian.confidence,
    confidenceTier,
    independenceKeys: mergedIndKeys,
    status: 'active',
    isLive: true,
    knownFromMs: validated.knownFromMs,
  });

  const temporalPlan = planTemporalWrite({
    existingClaims: conflicts,
    incomingClaim: finalClaim,
    op: temporalOp,
    nowMs,
  });

  return {
    admitted: true,
    decision: temporalOp === 'supersede' ? 'admit_and_supersede' : 'admit',
    claim: finalClaim,
    temporalPlan,
    conflictClaimIds,
    surprise,
    bayesian,
    reasons,
  };
}
