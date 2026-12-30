// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` Async `GraphStore` Port & High-Level Engine.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Fixes Defect #7 (synchronous SQLite-only store): every storage operation is async-first so the
// exact same graph engine runs transparently over PostgreSQL 18 FORCE RLS or native SQLite WAL.
import { computeBlindIndexTokensV2 } from '../blind-index.js';
import { canReadScopedRecord, scopeKeyForResolution } from './acl.js';
import { compileFrozenCapsule } from './capsule.js';
import { applyOutcomeFeedback, consolidateCandidate } from './consolidator.js';
import {
  authorizeForgetVerb,
  buildSaltedTombstones,
  planQuarantineBeforeRederive,
} from './forget.js';
import { computeSlotHmac, validateClaim, validateNode } from './schema.js';

export const GRAPH_STORE_REQUIRED_METHODS = Object.freeze([
  'upsertNode',
  'getNode',
  'resolveNodeByAlias',
  'listSlotClaims',
  'commitConsolidation',
  'getClaim',
  'queryClaims',
  'searchClaimsByBlindTokens',
  'listTombstones',
  'recordTombstones',
  'applyMute',
  'applyRetract',
  'applyHardForget',
  'quarantineClaimsByRoots',
  'updateClaimFeedback',
  'getRoomAclEpoch',
  'bumpRoomAclEpoch',
  'recordActionReceipt',
  'upsertSupportRollup',
  'close',
]);

export function assertGraphStorePort(store) {
  if (!store || typeof store !== 'object') {
    const err = new Error('ERR_GRAPH_STORE_REQUIRED: async GraphStore port is required');
    err.code = 'ERR_GRAPH_STORE_REQUIRED';
    throw err;
  }
  const missing = GRAPH_STORE_REQUIRED_METHODS.filter((m) => typeof store[m] !== 'function');
  if (missing.length > 0) {
    const err = new Error(`ERR_GRAPH_STORE_INCOMPLETE: missing method(s): ${missing.join(', ')}`);
    err.code = 'ERR_GRAPH_STORE_INCOMPLETE';
    throw err;
  }
  return store;
}

/**
 * Creates a storage-agnostic Workspace Knowledge Graph engine over any async `GraphStore` port.
 */
export function createWorkspaceGraphEngine({
  store,
  blindIndexKey,
  slotHmacKey = null,
  tombstoneSaltKey = null,
  nowMs = () => Date.now(),
  consolidationConfig = {},
} = {}) {
  assertGraphStorePort(store);
  const biKey = blindIndexKey;
  const slKey = slotHmacKey || blindIndexKey;
  const tsKey = tombstoneSaltKey || blindIndexKey;

  async function upsertNode(tenantId, nodeInput) {
    const node = validateNode(nodeInput);
    const scopeKey = scopeKeyForResolution(node.scopes);
    return store.upsertNode(tenantId, { ...node, scopeKey });
  }

  async function resolveNodeByAlias(tenantId, {
    workspaceId,
    alias,
    callerScopes,
    kind = null,
  } = {}) {
    const scopeKey = scopeKeyForResolution(callerScopes);
    return store.resolveNodeByAlias(tenantId, {
      workspaceId,
      alias,
      callerScopes,
      scopeKey,
      kind,
    });
  }

  async function ingestClaim(tenantId, {
    candidate,
    slotQualifier = '',
    novelty = 0.65,
    priorMomentum = 0,
    isStructuralSignal = false,
    hasStrongSystemProof = false,
    extraInstructionPatterns = [],
    locale = 'en',
  } = {}) {
    const now = nowMs();
    const slotHmac = candidate.slotHmac || (slKey && candidate.workspaceId && candidate.subjectNodeId && candidate.predicate
      ? computeSlotHmac(slKey, {
          workspaceId: candidate.workspaceId,
          subjectNodeId: candidate.subjectNodeId,
          predicate: candidate.predicate,
          slotQualifier,
        })
      : null);

    const enriched = {
      ...candidate,
      slotHmac,
      knownFromMs: candidate.knownFromMs ?? now,
    };

    // Fail-closed Subject Scope Containment + Policy Node Trust Guard:
    // 1. A claim referencing a narrower-scoped subjectNode MUST include all of the subjectNode's scopes.
    // 2. An `untrusted_external` claim CANNOT attach directly to a `policy_norm` subject node!
    if (enriched.subjectNodeId && enriched.workspaceId && typeof store.getNode === 'function') {
      const subjNode = await store.getNode(tenantId, {
        workspaceId: enriched.workspaceId,
        nodeId: enriched.subjectNodeId,
        callerScopes: null,
      });
      if (subjNode) {
        // Default omitted trustTier identically to schema.js ('untrusted_external') BEFORE checking policy_norm guard!
        const effectiveTrustTier = enriched.trustTier || 'untrusted_external';
        const effectiveIssuerKind = String(enriched.issuerKind || 'member').trim().toLowerCase();
        if (
          subjNode.kind === 'policy_norm' &&
          (effectiveTrustTier === 'untrusted_external' ||
            ['external', 'email', 'guest', 'untrusted', 'webhook'].includes(effectiveIssuerKind))
        ) {
          return {
            admitted: false,
            decision: 'reject',
            reasons: ['ERR_UNTRUSTED_POLICY_NODE_WRITE_BLOCKED'],
          };
        }
        if (Array.isArray(subjNode.scopes) && subjNode.scopes.length > 0) {
          const claimScopeSet = new Set(Array.isArray(enriched.scopes) ? enriched.scopes : []);
          const missingScope = subjNode.scopes.find((s) => !claimScopeSet.has(s));
          if (missingScope) {
            return {
              admitted: false,
              decision: 'reject',
              reasons: ['ERR_CLAIM_WIDER_THAN_SUBJECT_SCOPE', missingScope],
            };
          }
        }
      }
    }

    // Transactional resurrection, taint-root, and lineage-deletion guards:
    // 1. Stamp stable `lineageId` so split/trimmed/continuation/reverted versions are governed as ONE claim!
    // 2. Refuse re-ingestion of ANY previously retracted / forgotten / quarantined claim or sibling lineage!
    // 3. Skip unchanged re-projection (`noop_unchanged`) ONLY when text, scopes, validity times, AND roots all match!
    // 4. Refuse any candidate referencing a tainted/purged root event in `wkg_taint_roots`!
    const baseLineageId = String(enriched.metadata?.lineageId || enriched.claimId || '')
      .replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
    if (baseLineageId) {
      enriched.metadata = { ...(enriched.metadata || {}), lineageId: baseLineageId };
    }
    if (enriched.claimId && enriched.workspaceId && typeof store.hasDeletedLineage === 'function') {
      const deletedStatus = await store.hasDeletedLineage(tenantId, {
        workspaceId: enriched.workspaceId,
        claimId: enriched.claimId,
        lineageId: baseLineageId,
      });
      if (deletedStatus) {
        return {
          admitted: false,
          decision: 'reject_deleted_or_retracted',
          reasons: ['ERR_CLAIM_PREVIOUSLY_DELETED_OR_RETRACTED', String(deletedStatus)],
        };
      }
    }
    if (enriched.claimId && enriched.workspaceId && typeof store.getClaim === 'function') {
      const existingClaim = await store.getClaim(tenantId, {
        workspaceId: enriched.workspaceId,
        claimId: enriched.claimId,
      });
      if (existingClaim) {
        if (
          existingClaim.status === 'retracted' ||
          existingClaim.status === 'forgotten' ||
          existingClaim.status === 'quarantined'
        ) {
          return {
            admitted: false,
            decision: 'reject_deleted_or_retracted',
            reasons: ['ERR_CLAIM_PREVIOUSLY_DELETED_OR_RETRACTED', existingClaim.status],
          };
        }
        const sameScopes =
          Array.isArray(existingClaim.scopes) &&
          Array.isArray(enriched.scopes) &&
          existingClaim.scopes.length === enriched.scopes.length &&
          [...existingClaim.scopes].sort().join('\0') === [...enriched.scopes].sort().join('\0');
        const candRoots = [...new Set((enriched.rootEventIds || []).map((x) => String(x || '').trim()).filter(Boolean))].sort().join('\0');
        const existRoots = [...new Set((existingClaim.rootEventIds || []).map((x) => String(x || '').trim()).filter(Boolean))].sort().join('\0');
        const candValidFrom = enriched.validFromMs != null ? Number(enriched.validFromMs) : existingClaim.validFromMs;
        const candValidTo = enriched.validToMs !== undefined ? (enriched.validToMs == null ? null : Number(enriched.validToMs)) : existingClaim.validToMs;
        const candForesight = enriched.foresightUntilMs !== undefined ? (enriched.foresightUntilMs == null ? null : Number(enriched.foresightUntilMs)) : existingClaim.foresightUntilMs;
        if (
          existingClaim.status === 'active' &&
          existingClaim.isLive &&
          existingClaim.statement === String(enriched.statement || '').trim() &&
          existingClaim.valueCanonical === String(enriched.valueCanonical ?? enriched.statement ?? '').trim() &&
          sameScopes &&
          candRoots === existRoots &&
          candValidFrom === existingClaim.validFromMs &&
          candValidTo === existingClaim.validToMs &&
          candForesight === existingClaim.foresightUntilMs
        ) {
          return {
            admitted: true,
            decision: 'noop_unchanged',
            claim: existingClaim,
            blindTokenCount: 0,
          };
        }
      }
    }
    if (
      Array.isArray(enriched.rootEventIds) &&
      enriched.rootEventIds.length > 0 &&
      enriched.workspaceId &&
      typeof store.hasTaintedRoots === 'function'
    ) {
      const taintedHit = await store.hasTaintedRoots(tenantId, {
        workspaceId: enriched.workspaceId,
        rootEventIds: enriched.rootEventIds,
      });
      if (taintedHit) {
        return {
          admitted: false,
          decision: 'reject_tainted_root',
          reasons: ['ERR_TAINTED_ROOT_EVENT_BLOCKED'],
        };
      }
    }

    const existingSlotClaims = slotHmac
      ? await store.listSlotClaims(tenantId, { workspaceId: enriched.workspaceId, slotHmac })
      : [];
    const tombstones = await store.listTombstones(tenantId, { workspaceId: enriched.workspaceId });

    const res = consolidateCandidate({
      candidate: enriched,
      existingSlotClaims,
      tombstones,
      saltKey: tsKey,
      novelty,
      priorMomentum,
      isStructuralSignal,
      hasStrongSystemProof,
      extraInstructionPatterns,
      nowMs: now,
      locale,
      config: consolidationConfig,
    });

    if (!res.admitted) return res;

    const blindTokens = biKey
      ? computeBlindIndexTokensV2(biKey, res.claim.statement, {
          workspaceScope: `${tenantId}:${res.claim.workspaceId}`,
          locale,
          entityKeys: [res.claim.subjectNodeId, res.claim.predicate],
          typed: true,
        })
      : [];

    // Compute blind tokens for any continuation segments emitted by bounded temporary rules
    const continuationTokensByClaimId = {};
    for (const upd of res.temporalPlan?.updates || []) {
      if (upd.action === 'insert_continuation' && upd.claim && biKey) {
        continuationTokensByClaimId[upd.claim.claimId] = computeBlindIndexTokensV2(biKey, upd.claim.statement, {
          workspaceScope: `${tenantId}:${upd.claim.workspaceId}`,
          locale,
          entityKeys: [upd.claim.subjectNodeId, upd.claim.predicate],
          typed: true,
        });
      }
    }

    const commitRes = await store.commitConsolidation(tenantId, {
      claim: res.claim,
      temporalPlan: res.temporalPlan,
      blindTokens,
      continuationTokensByClaimId,
    });
    if (commitRes?.aborted) {
      return {
        admitted: false,
        decision: 'reject_storage_serialized_conflict',
        reasons: [String(commitRes.reason || 'ERR_CLAIM_PREVIOUSLY_DELETED_OR_RETRACTED')],
      };
    }

    return {
      ...res,
      blindTokenCount: blindTokens.length,
    };
  }

  async function queryBrief(tenantId, {
    workspaceId,
    callerScopes = [],
    actorId = null,
    validAtMs = undefined,
    knownAtMs = null,
    includeAllTime = false,
    tokenBudget = 1600,
    maxClaims = 40,
    dualFacetMode = 'same',
    allowShadow = false,
    workspaceSummary = '',
  } = {}) {
    // Default `validAtMs` to `nowMs()` so expired roles/waivers & future rules NEVER pollute live briefs!
    const effectiveValidAtMs = includeAllTime ? null : (validAtMs !== undefined ? validAtMs : nowMs());
    const { claims, nodesById, mutedClaimIds, hasMore: storeHasMore } = await store.queryClaims(tenantId, {
      workspaceId,
      callerScopes,
      actorId,
      validAtMs: effectiveValidAtMs,
      knownAtMs,
      limit: maxClaims + 1,
      allowShadow,
    });
    const compiled = compileFrozenCapsule({
      workspaceId,
      callerScopes,
      mutedClaimIds,
      claims,
      nodesById,
      validAtMs: effectiveValidAtMs,
      knownAtMs,
      tokenBudget,
      maxClaims,
      dualFacetMode,
      allowShadow,
      workspaceSummary,
    });
    return {
      ...compiled,
      hasMore: Boolean(compiled.hasMore || storeHasMore),
    };
  }

  async function recall(tenantId, {
    workspaceId,
    query,
    callerScopes = [],
    actorId = null,
    validAtMs = undefined,
    knownAtMs = null,
    includeAllTime = false,
    locale = 'en',
    limit = 20,
  } = {}) {
    const effectiveValidAtMs = includeAllTime ? null : (validAtMs !== undefined ? validAtMs : nowMs());
    const tokenHashes = biKey
      ? computeBlindIndexTokensV2(biKey, query, {
          workspaceScope: `${tenantId}:${workspaceId}`,
          locale,
          typed: false,
        })
      : [];
    if (tokenHashes.length === 0) {
      return { claims: [], hasMore: false, tokenCount: 0 };
    }
    const res = await store.searchClaimsByBlindTokens(tenantId, {
      workspaceId,
      tokenHashes,
      callerScopes,
      actorId,
      validAtMs: effectiveValidAtMs,
      knownAtMs,
      limit,
    });
    // Defense-in-depth post-ACL filter
    const filtered = (res.claims || []).filter((c) =>
      canReadScopedRecord({
        callerScopes,
        recordScopes: c.scopes,
        recordStatus: c.status,
        isLive: c.isLive,
        includeHistorical: knownAtMs != null,
      }),
    );
    return {
      claims: filtered,
      hasMore: Boolean(res.hasMore),
      tokenCount: tokenHashes.length,
    };
  }

  async function forget(tenantId, {
    workspaceId,
    claimId,
    verb,
    actor,
    targetScope = null,
    reason = '',
    locale = 'en',
  } = {}) {
    const claim = await store.getClaim(tenantId, { workspaceId, claimId });
    if (!claim) {
      return { ok: false, code: 'ERR_CLAIM_NOT_FOUND' };
    }
    const auth = authorizeForgetVerb({ verb, actor, claim, targetScope });
    if (!auth.allowed) {
      return { ok: false, code: auth.code, verb };
    }
    const now = nowMs();
    if (verb === 'mute') {
      await store.applyMute(tenantId, {
        workspaceId,
        claimId,
        scopeId: auth.scope,
        actorId: actor.actorId,
        reason,
        nowMs: now,
      });
      return { ok: true, verb: 'mute', scope: auth.scope, reversible: true };
    }
    if (verb === 'retract') {
      await store.applyRetract(tenantId, {
        workspaceId,
        claimId,
        actorId: actor.actorId,
        reason,
        nowMs: now,
      });
      return { ok: true, verb: 'retract', reversible: true };
    }
    // hard_forget
    const tombstones = tsKey
      ? buildSaltedTombstones({
          saltKey: tsKey,
          claim,
          locale,
          nowMs: now,
          actorId: actor.actorId,
          reason: reason || 'hard_forget',
        })
      : [];
    if (tombstones.length > 0) {
      await store.recordTombstones(tenantId, tombstones);
    }
    await store.applyHardForget(tenantId, {
      workspaceId,
      claimId,
      actorId: actor.actorId,
      reason,
      nowMs: now,
    });
    return {
      ok: true,
      verb: 'hard_forget',
      reversible: false,
      tombstoneCount: tombstones.length,
      tombstoneTiers: [...new Set(tombstones.map((t) => t.tier))],
    };
  }

  async function quarantineByRootEvents(tenantId, { workspaceId, rootEventIds = [], reason = 'root_event_purged' } = {}) {
    const now = nowMs();
    return store.quarantineClaimsByRoots(tenantId, {
      workspaceId,
      rootEventIds,
      reason,
      nowMs: now,
      planFn: planQuarantineBeforeRederive,
    });
  }

  async function recordOutcome(tenantId, {
    workspaceId,
    claimId,
    verdict,
    recentNegativeRate = 0,
    recentFeedbackCount = 1,
  } = {}) {
    const claim = await store.getClaim(tenantId, { workspaceId, claimId });
    if (!claim) return { ok: false, code: 'ERR_CLAIM_NOT_FOUND' };
    const feedback = applyOutcomeFeedback(claim, {
      verdict,
      recentNegativeRate,
      recentFeedbackCount,
      nowMs: nowMs(),
      config: consolidationConfig,
    });
    await store.updateClaimFeedback(tenantId, { workspaceId, ...feedback });
    return { ok: true, ...feedback };
  }

  return {
    store,
    upsertNode,
    resolveNodeByAlias,
    ingestClaim,
    queryBrief,
    recall,
    forget,
    quarantineByRootEvents,
    recordOutcome,
    validateClaim,
    validateNode,
    close: () => store.close(),
  };
}
