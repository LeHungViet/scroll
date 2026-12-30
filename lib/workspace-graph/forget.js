// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` 3-Verb Forgetting, Quarantine-before-Rederive & Salted Tombstones.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Delete-only UX (zero manual approval queues):
//   1. `mute`:        Reversible self or room suppression; NEVER destroys shared workspace norm for others.
//   2. `retract`:     Reversible author/domain/admin invalidation ("outdated"); keeps audit trail, stops retrieval.
//   3. `hard_forget`: Irreversible purge (self private claim OR workspace Admin/GDPR) emitting 3-tier salted HMAC tombstones:
//                     - Tier 1 `event_id` (source event purge)
//                     - Tier 2 `slot_value_hmac` (exact slot+value suppression)
//                     - Tier 3 `suppression_rule` (normalized subject+concept tokens blocking paraphrase resurrection)
import { computeSaltedTombstoneHmac, tokenizeForBlindIndexV2 } from '../blind-index.js';
import { foldUnicodeText } from '../job-i18n.js';
import { FORGET_VERBS, MAX_LINEAGE_DAG_DEPTH, validateScopeId } from './schema.js';

function forgetError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Authorizes a user forget verb (`mute` | `retract` | `hard_forget`).
 * Enforces delete-only safety: a disagreeing peer CANNOT hard-forget or destroy another
 * colleague's or admin's shared workspace norm — they can only `mute` it for themselves!
 */
export function authorizeForgetVerb({
  verb,
  actor = {},
  claim,
  targetScope = null,
} = {}) {
  const v = String(verb || '').trim();
  if (!FORGET_VERBS.includes(v)) {
    throw forgetError('ERR_UNKNOWN_FORGET_VERB', `Unknown forget verb "${v}"`);
  }
  if (!claim || typeof claim !== 'object') {
    throw forgetError('ERR_CLAIM_REQUIRED', 'claim is required');
  }
  const actorId = String(actor.actorId || '').trim();
  if (!actorId) {
    throw forgetError('ERR_ACTOR_ID_REQUIRED', 'actor.actorId is required');
  }
  const isAdmin = Boolean(actor.isAdmin || actor.role === 'admin' || actor.role === 'owner');
  const isRoomAdmin = Boolean(actor.isRoomAdmin);
  const isAuthor = claim.issuerId === actorId;
  const principalScope = `principal:${actorId}`;
  const isPersonalOnly = Array.isArray(claim.scopes)
    && claim.scopes.length > 0
    && (
      claim.scopes.every((s) => s === principalScope || s.startsWith('dm:'))
      || (
        claim.scopes.includes(principalScope)
        && claim.scopes.every((s) => s === principalScope || s.startsWith('ws:') || s.startsWith('dm:'))
      )
    );

  if (v === 'mute') {
    const scope = targetScope ? validateScopeId(targetScope).raw : `principal:${actorId}`;
    if (scope === `principal:${actorId}`) {
      return { allowed: true, verb: 'mute', scope, reversible: true, reason: 'self_mute_allowed' };
    }
    if (scope.startsWith('room:') && (isAdmin || isRoomAdmin)) {
      return { allowed: true, verb: 'mute', scope, reversible: true, reason: 'room_admin_mute_allowed' };
    }
    return { allowed: false, verb: 'mute', scope, code: 'ERR_MUTE_SCOPE_FORBIDDEN' };
  }

  if (v === 'retract') {
    if (isAdmin || isAuthor || isRoomAdmin) {
      return { allowed: true, verb: 'retract', reversible: true, reason: isAdmin ? 'admin' : (isAuthor ? 'author' : 'room_admin') };
    }
    return { allowed: false, verb: 'retract', code: 'ERR_RETRACT_FORBIDDEN_USE_MUTE' };
  }

  // hard_forget
  if (isAdmin || (isAuthor && isPersonalOnly)) {
    return {
      allowed: true,
      verb: 'hard_forget',
      reversible: false,
      reason: isAdmin ? 'admin_hard_forget' : 'author_personal_hard_forget',
    };
  }
  return { allowed: false, verb: 'hard_forget', code: 'ERR_HARD_FORGET_REQUIRES_ADMIN_OR_SELF_PRIVATE' };
}

const SUPPRESSION_STOPWORDS = new Set([
  // English filler/function words
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'been', 'will', 'would', 'should',
  'could', 'about', 'into', 'over', 'after', 'before', 'always', 'never', 'please', 'remember',
  'ensure', 'make', 'sure', 'must', 'team', 'all', 'our', 'your', 'their', 'are', 'was', 'were',
  'within', 'under', 'also', 'very', 'just', 'only', 'every', 'each', 'any', 'some', 'more', 'most',
  'to', 'of', 'in', 'on', 'at', 'by', 'as', 'is', 'be', 'it', 'we', 'or', 'an', 'no', 'if',
  // Vietnamese folded filler/function words
  'cua', 'cho', 'trong', 'nhung', 'cac', 'duoc', 'hay', 'vui', 'long', 'luon', 'phai', 'can',
  'nho', 'voi', 'tai', 'khi', 'neu', 'thi', 'van', 'dang', 'moi', 'tat', 'ca', 'mot', 'nhieu',
  'la', 'va', 'de', 'co', 'tu', 'se', 'da', 'khong', 'nay', 'do', 've', 'ra', 'vao', 'len',
]);

// Cross-lingual / synonym concept folding for high-risk policy & financial concepts so natural
// multilingual paraphrases (e.g. "hoan tien" / "tra lai tien" / "refund", "chuyen khoan" / "wire") never dodge Tier 3!
// Generic unit concepts that MUST NOT by themselves trigger cross-lingual suppression alongside a number
// (prevents forgetting "Refund within 30 days" from blocking unrelated "Rotate passwords every 30 days"!).
const GENERIC_UNIT_CONCEPTS = new Set(['concept:days']);

// Generic unit, temporal, and structural template words that MUST NOT by themselves
// act as a distinctive domain gate when `domainConceptDigests` is empty.
const UNIT_AND_TEMPLATE_STOPWORDS = new Set([
  'day', 'days', 'ngay', 'hour', 'hours', 'gio', 'minute', 'minutes', 'min', 'mins', 'phut',
  'week', 'weeks', 'tuan', 'month', 'months', 'thang', 'year', 'years', 'nam',
  'every', 'within', 'per', 'each', 'all', 'any', 'kept', 'keep', 'due', 'held', 'holds', 'hold',
  'workspace', 'role', 'roles', 'member', 'members', 'admin', 'admins', 'owner', 'owners', 'guest', 'guests',
  'user', 'users', 'account', 'accounts', 'channel', 'channels', 'room', 'rooms', 'team', 'teams',
  'policy', 'policies', 'rule', 'rules', 'standard', 'default', 'active', 'status', 'current',
  'window', 'period', 'time', 'limit', 'always', 'never', 'must', 'should', 'need', 'needs',
]);

const CONCEPT_GROUPS = [
  ['concept:refund', ['refund', 'refunds', 'reimburse', 'reimbursement', 'payout', 'hoan tien', 'tra tien', 'tra lai tien', 'boi hoan', 'hoan tra']],
  ['concept:bank', ['bank', 'account', 'iban', 'swift', 'stk', 'tai khoan', 'ngan hang', 'so tai khoan']],
  ['concept:wire', ['wire', 'transfer', 'remit', 'settlement', 'chuyen khoan', 'chuyen tien', 'thanh toan']],
  ['concept:approval', ['approve', 'approval', 'manager', 'authorize', 'phe duyet', 'duyet', 'xac nhan']],
  ['concept:days', ['day', 'days', 'ngay']],
];

function extractSalientTokensFromText(text, locale = 'en', maxOut = 256) {
  const str = String(text || '').trim();
  if (!str) return [];
  const rawTokens = tokenizeForBlindIndexV2(str, {
    locale,
    maxTokens: 1024,
    minLen: 2,
    includeExact: false,
    includeBigrams: false,
  });
  const out = [];
  const seen = new Set();
  for (const t of rawTokens) {
    const tok = String(t.token || '').trim();
    if (!tok || SUPPRESSION_STOPWORDS.has(tok) || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= maxOut) break;
  }
  // Preserve single-digit / short numeric policy values (e.g. '7', '3', '30') that minLen=2 would otherwise drop!
  const nums = str.match(/\b\d+\b/g) || [];
  for (const n of nums) {
    const k = `num:${n}`;
    if (!seen.has(k) && out.length < maxOut + 32) {
      seen.add(k);
      out.push(k);
    }
  }
  // Emit language-neutral concept tags for multi-word & synonym paraphrases (VI <-> EN)
  const folded = foldUnicodeText(str);
  for (const [conceptTag, phrases] of CONCEPT_GROUPS) {
    if (seen.has(conceptTag)) continue;
    if (phrases.some((p) => {
      const re = new RegExp(`(^|[^a-z0-9])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'i');
      return re.test(folded);
    })) {
      seen.add(conceptTag);
      out.push(conceptTag);
    }
  }
  return out;
}

function extractSalientSuppressionTokens(claim, locale = 'en') {
  // Tokenize valueCanonical FIRST (core forgotten value never truncated on long statements!)
  // then full statement with generous cap (256 tokens) so >100-word wrappers NEVER push tail values out!
  const valueTokens = extractSalientTokensFromText(claim.valueCanonical || '', locale, 64);
  const stmtTokens = extractSalientTokensFromText(claim.statement || '', locale, 256);
  const out = [];
  const seen = new Set();
  for (const tok of [...valueTokens, ...stmtTokens]) {
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= 256) break;
  }
  return out;
}

/**
 * Generates salted 3-tier tombstones for a hard-forgotten claim:
 * - Tier 1: `event_id` for each originating root event (when requested).
 * - Tier 2: `slot_value_hmac` over BOTH valueCanonical AND statement (prevents valueCanonical short-circuit!).
 * - Tier 3: `suppression_rule` over workspace-scoped salient non-stopword content tokens
 *           (blocks English/Vietnamese paraphrases AND synonymous-predicate/subject re-ingestion!).
 */
export function buildSaltedTombstones({
  saltKey,
  claim,
  includeRootEvents = true,
  locale = 'en',
  nowMs = Date.now(),
  actorId = 'system',
  reason = 'hard_forget',
} = {}) {
  if (!claim || typeof claim !== 'object') {
    throw forgetError('ERR_CLAIM_REQUIRED', 'claim is required');
  }
  const tombstones = [];

  if (includeRootEvents && Array.isArray(claim.rootEventIds)) {
    for (const eid of claim.rootEventIds) {
      const clean = String(eid || '').trim();
      if (!clean) continue;
      tombstones.push({
        tier: 'event_id',
        digest: computeSaltedTombstoneHmac(saltKey, 'event_id', `${claim.workspaceId}:${clean}`),
        workspaceId: claim.workspaceId,
        subjectNodeId: claim.subjectNodeId,
        createdAtMs: nowMs,
        createdBy: actorId,
        reason,
      });
    }
  }

  const slotPart = claim.slotHmac || `${claim.subjectNodeId}:${claim.predicate}`;
  const slotValues = [...new Set([
    foldUnicodeText(claim.valueCanonical || ''),
    foldUnicodeText(claim.statement || ''),
  ].filter(Boolean))];
  for (const valCanonical of slotValues) {
    tombstones.push({
      tier: 'slot_value_hmac',
      digest: computeSaltedTombstoneHmac(saltKey, 'slot_value_hmac', `${claim.workspaceId}:${slotPart}:${valCanonical}`),
      workspaceId: claim.workspaceId,
      subjectNodeId: claim.subjectNodeId,
      createdAtMs: nowMs,
      createdBy: actorId,
      reason,
    });
  }

  // Structural `system_verified` claims (e.g. role/membership syncs) rely strictly on
  // Tiers 1 (`event_id`) and 2 (`slot_value_hmac`) so forgetting one user's role can NEVER suppress
  // unrelated users' workspace role claims via Tier 3 lexical overlap!
  if (String(claim.trustTier || '').trim().toLowerCase() === 'system_verified') {
    return tombstones;
  }

  // Tier 3: workspace-scoped salient content tokens (predicates/synonyms cannot dodge suppression!)
  // Tracks FOUR orthogonal digest sets:
  //   1. `valueTokenDigests`: core `valueCanonical` surface tokens (blocks long-wrapper ratio dilution)
  //   2. `conceptDigests`: language-neutral `concept:*` + `num:*` tags from `valueCanonical` (blocks cross-lingual VI<->EN paraphrases!)
  //   3. `domainConceptDigests` / `distinctiveTokenDigests`: non-unit domain gate preventing generic "30 days" / template over-blocking
  //   4. `tokenDigests`: full statement + value bag (blocks partial paraphrases)
  const salient = extractSalientSuppressionTokens(claim, locale);
  const valueSalient = extractSalientTokensFromText(claim.valueCanonical || '', locale, 64);
  const hasDomainConcept = valueSalient.some(
    (t) => t.startsWith('concept:') && !GENERIC_UNIT_CONCEPTS.has(t),
  );
  // Only build cross-lingual `conceptDigests` when at least ONE non-unit domain concept is present
  // (prevents generic `num:30` + `concept:days` from suppressing unrelated 30-day policies!).
  const conceptSalient = hasDomainConcept
    ? valueSalient.filter((t) => t.startsWith('concept:') || t.startsWith('num:'))
    : [];
  const isDistinctiveSurfaceToken = (tok) => {
    if (!tok || tok.startsWith('concept:') || tok.startsWith('num:')) return false;
    if (tok.includes(' ')) return false;
    if (/^\d+[a-z]?$/.test(tok)) return false;
    if (tok.length < 3) return false;
    if (UNIT_AND_TEMPLATE_STOPWORDS.has(tok)) return false;
    return true;
  };
  const distinctiveSalient = salient.filter(isDistinctiveSurfaceToken);
  const toDigest = (tok) =>
    computeSaltedTombstoneHmac(
      saltKey,
      'suppression_rule',
      `${claim.workspaceId}:${tok}`,
      { hexBytes: 16 },
    );
  const tokenDigests = [...new Set(salient.map(toDigest))].sort();
  const valueTokenDigests = [...new Set(valueSalient.map(toDigest))].sort();
  const conceptDigests = [...new Set(conceptSalient.map(toDigest))].sort();
  const domainConceptDigests = [...new Set(
    valueSalient
      .filter((t) => t.startsWith('concept:') && !GENERIC_UNIT_CONCEPTS.has(t))
      .map(toDigest),
  )].sort();
  const distinctiveTokenDigests = [...new Set(distinctiveSalient.map(toDigest))].sort();
  const scopes = Array.isArray(claim.scopes)
    ? [...new Set(claim.scopes.map((s) => String(s || '').trim()).filter(Boolean))].sort()
    : [];

  if (tokenDigests.length > 0) {
    tombstones.push({
      tier: 'suppression_rule',
      digest: computeSaltedTombstoneHmac(
        saltKey,
        'suppression_rule',
        `${claim.workspaceId}:${tokenDigests.join(',')}`,
      ),
      tokenDigests,
      valueTokenDigests,
      conceptDigests,
      domainConceptDigests,
      distinctiveTokenDigests,
      sourceSubjectNodeId: claim.subjectNodeId || null,
      scopes,
      minOverlapRatio: 0.3,
      minOverlapCount: Math.min(2, tokenDigests.length),
      workspaceId: claim.workspaceId,
      subjectNodeId: null,
      createdAtMs: nowMs,
      createdBy: actorId,
      reason,
    });
  }

  return tombstones;
}

/**
 * Checks whether a candidate claim matches ANY active 3-tier salted tombstone.
 * Must run BEFORE admitting any candidate claim (blocks exact, swapped-valueCanonical,
 * synonymous-predicate, and multilingual paraphrase resurrection!).
 */
export function matchesTombstone({
  saltKey,
  candidateClaim,
  tombstones = [],
  locale = 'en',
} = {}) {
  if (!candidateClaim || !Array.isArray(tombstones) || tombstones.length === 0) {
    return { blocked: false, matchedTier: null, matchedDigest: null };
  }
  const ws = candidateClaim.workspaceId;
  const eventDigests = new Set(
    tombstones.filter((t) => t.tier === 'event_id' && t.workspaceId === ws).map((t) => t.digest),
  );
  for (const eid of candidateClaim.rootEventIds || []) {
    const clean = String(eid || '').trim();
    if (!clean) continue;
    const d = computeSaltedTombstoneHmac(saltKey, 'event_id', `${ws}:${clean}`);
    if (eventDigests.has(d)) {
      return { blocked: true, matchedTier: 'event_id', matchedDigest: d };
    }
  }

  const slotDigests = new Set(
    tombstones.filter((t) => t.tier === 'slot_value_hmac' && t.workspaceId === ws).map((t) => t.digest),
  );
  const slotPart = candidateClaim.slotHmac || `${candidateClaim.subjectNodeId}:${candidateClaim.predicate}`;
  const candSlotValues = [...new Set([
    foldUnicodeText(candidateClaim.valueCanonical || ''),
    foldUnicodeText(candidateClaim.statement || ''),
  ].filter(Boolean))];
  for (const valCanonical of candSlotValues) {
    const d = computeSaltedTombstoneHmac(saltKey, 'slot_value_hmac', `${ws}:${slotPart}:${valCanonical}`);
    if (slotDigests.has(d)) {
      return { blocked: true, matchedTier: 'slot_value_hmac', matchedDigest: d };
    }
  }

  const suppressionRules = tombstones.filter(
    (t) =>
      t.tier === 'suppression_rule'
      && t.workspaceId === ws
      && (!t.subjectNodeId || t.subjectNodeId === candidateClaim.subjectNodeId)
      && Array.isArray(t.tokenDigests)
      && t.tokenDigests.length > 0,
  );
  if (suppressionRules.length > 0) {
    const candSalient = extractSalientSuppressionTokens(candidateClaim, locale);
    const candDigests = new Set(
      candSalient.map((tok) =>
        computeSaltedTombstoneHmac(
          saltKey,
          'suppression_rule',
          `${ws}:${tok}`,
          { hexBytes: 16 },
        ),
      ),
    );
    const candScopeSet = new Set(
      Array.isArray(candidateClaim.scopes)
        ? candidateClaim.scopes.map((s) => String(s || '').trim()).filter(Boolean)
        : [],
    );
    for (const rule of suppressionRules) {
      // Scope Containment: a room-scoped or principal-private tombstone NEVER suppresses
      // claims outside its scopes (e.g., forgetting in #billing never blocks #security; peer forgetting
      // a private claim never blocks an admin's shared workspace norm!).
      if (Array.isArray(rule.scopes) && rule.scopes.length > 0 && candScopeSet.size > 0) {
        if (!rule.scopes.every((s) => candScopeSet.has(s))) {
          continue;
        }
      }
      // Domain/Distinctive Gate:
      //   - If forgotten claim had non-unit domain concepts (`domainConceptDigests`), candidate MUST hit one.
      //   - Otherwise, if it had distinctive non-numeric/non-unit/non-template tokens (`distinctiveTokenDigests`),
      //     candidate MUST hit at least ONE distinctive token (so "Rotate passwords every 30 days" NEVER blocks
      //     "Refund within 30 days" and "Backups are kept for 30 days" NEVER blocks "Invoices are due in 30 days"!).
      //   - If neither exists (purely numeric/unit/template text), require same `sourceSubjectNodeId`.
      const ctd = Array.isArray(rule.conceptDigests) ? rule.conceptDigests : [];
      const dcd = Array.isArray(rule.domainConceptDigests) ? rule.domainConceptDigests : [];
      const dtd = Array.isArray(rule.distinctiveTokenDigests) ? rule.distinctiveTokenDigests : [];
      const domainGateOk =
        dcd.length > 0
          ? dcd.some((td) => candDigests.has(td))
          : dtd.length > 0
            ? dtd.some((td) => candDigests.has(td))
            : Boolean(rule.sourceSubjectNodeId && candidateClaim.subjectNodeId === rule.sourceSubjectNodeId);

      // 1. Cross-lingual concept + numeric value check
      if (domainGateOk && ctd.length >= 2) {
        let cOverlap = 0;
        for (const td of ctd) {
          if (candDigests.has(td)) cOverlap += 1;
        }
        const cRatio = cOverlap / ctd.length;
        if (cOverlap >= 2 && cRatio >= 0.8) {
          return {
            blocked: true,
            matchedTier: 'suppression_rule',
            matchedDigest: rule.digest,
            overlap: cOverlap,
            ratio: cRatio,
            matchedMode: 'cross_lingual_concept',
          };
        }
      }
      // 2. Anti-dilution core value check: if >= 75% (min 2 tokens) of the forgotten `valueTokenDigests`
      //    appear anywhere inside the candidate claim (passing domainGateOk), block immediately!
      const vtd = Array.isArray(rule.valueTokenDigests) ? rule.valueTokenDigests : [];
      if (domainGateOk && vtd.length >= 2) {
        let vOverlap = 0;
        for (const td of vtd) {
          if (candDigests.has(td)) vOverlap += 1;
        }
        const vRatio = vOverlap / vtd.length;
        if (vOverlap >= 2 && vRatio >= 0.75) {
          return {
            blocked: true,
            matchedTier: 'suppression_rule',
            matchedDigest: rule.digest,
            overlap: vOverlap,
            ratio: vRatio,
            matchedMode: 'core_value',
          };
        }
      }
      let overlap = 0;
      for (const td of rule.tokenDigests) {
        if (candDigests.has(td)) overlap += 1;
      }
      const denom = Math.max(1, Math.min(rule.tokenDigests.length, Math.max(candDigests.size, 1)));
      const ratio = overlap / denom;
      const minCount = rule.minOverlapCount ?? Math.min(2, rule.tokenDigests.length);
      const minRatio = rule.minOverlapRatio ?? 0.3;
      if (domainGateOk && overlap >= minCount && ratio >= minRatio) {
        return { blocked: true, matchedTier: 'suppression_rule', matchedDigest: rule.digest, overlap, ratio };
      }
    }
  }

  return { blocked: false, matchedTier: null, matchedDigest: null };
}

/**
 * Synchronous Quarantine-before-Rederive planner:
 * When one or more `rootEventIds` are deleted or retroactively tainted, EVERY claim depending on
 * them (via materialized `claimRootEvents`, bounded by DAG depth <= 8) is IMMEDIATELY quarantined
 * (`isLive = false`, `status = 'quarantined'`) before any asynchronous re-derivation runs.
 * Claims with surviving independent clean supports are flagged for async re-derivation;
 * claims with zero clean supports are finalized as `forgotten`.
 */
export function planQuarantineBeforeRederive({
  rootEventIds = [],
  claims = [],
  claimRootEvents = [],
  maxDepth = MAX_LINEAGE_DAG_DEPTH,
} = {}) {
  const purgedSet = new Set(rootEventIds.map((e) => String(e || '').trim()).filter(Boolean));
  if (purgedSet.size === 0) {
    return { quarantinedClaimIds: [], forgottenClaimIds: [], rederiveQueue: [] };
  }

  const rootsByClaim = new Map();
  for (const row of claimRootEvents) {
    if (!row?.claimId || !row?.rootEventId) continue;
    const depth = row.depth == null ? 0 : Number(row.depth);
    if (depth > maxDepth) continue;
    if (!rootsByClaim.has(row.claimId)) rootsByClaim.set(row.claimId, new Set());
    rootsByClaim.get(row.claimId).add(String(row.rootEventId));
  }
  for (const c of claims) {
    if (!c?.claimId) continue;
    if (!rootsByClaim.has(c.claimId)) rootsByClaim.set(c.claimId, new Set());
    for (const eid of c.rootEventIds || []) rootsByClaim.get(c.claimId).add(String(eid));
  }

  const quarantinedClaimIds = [];
  const forgottenClaimIds = [];
  const rederiveQueue = [];

  for (const c of claims) {
    const roots = rootsByClaim.get(c.claimId);
    if (!roots || roots.size === 0) continue;
    let affected = false;
    const survivingRoots = [];
    for (const eid of roots) {
      if (purgedSet.has(eid)) affected = true;
      else survivingRoots.push(eid);
    }
    if (!affected) continue;

    // Step 1 (synchronous): ALWAYS quarantine first (isLive = false immediately).
    quarantinedClaimIds.push(c.claimId);
    if (survivingRoots.length === 0) {
      forgottenClaimIds.push(c.claimId);
    } else {
      rederiveQueue.push({
        claimId: c.claimId,
        survivingRootEventIds: survivingRoots.sort(),
      });
    }
  }

  return {
    quarantinedClaimIds: quarantinedClaimIds.sort(),
    forgottenClaimIds: forgottenClaimIds.sort(),
    rederiveQueue,
  };
}
