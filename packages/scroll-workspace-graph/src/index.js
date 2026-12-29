// Public facade for `@agentpro/scroll-workspace-graph`.
// Resolves cleanly BOTH as a standalone npm package (peer `@agentpro/scroll/workspace-graph`)
// AND inside the SCROLL monorepo (`../../../lib/workspace-graph/index.js`).
async function loadWorkspaceGraph() {
  try {
    const mod = await import('@agentpro/scroll/workspace-graph');
    return { mod, source: 'peer' };
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' && err?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw err;
    const mod = await import(new URL('../../../lib/workspace-graph/index.js', import.meta.url).href);
    return { mod, source: 'monorepo' };
  }
}

const loaded = await loadWorkspaceGraph();
export const WORKSPACE_GRAPH_SOURCE = loaded.source;

export const {
  BLIND_INDEX_VERSION_V2,
  TOMBSTONE_HMAC_VERSION_V2,
  BLIND_TOKEN_KINDS,
  tokenizeForBlindIndexV2,
  computeBlindIndexTokensV2,
  computeSaltedTombstoneHmac,
  WKG_SCHEMA_VERSION,
  STRUCTURAL_NODE_KINDS,
  EPISTEMIC_KINETIC_NODE_KINDS,
  CANONICAL_NODE_KINDS,
  EPISTEMIC_PLANES,
  CLAIM_STATUSES,
  CLAIM_CONFIDENCE_TIERS,
  TRUST_TIERS,
  TRUST_TIER_RANK,
  CLOCK_TIERS,
  SPEECH_ACTS,
  QUANTIFIER_SCOPES,
  NORM_CLASSES,
  SCOPE_PREFIXES,
  FORGET_VERBS,
  TOMBSTONE_TIERS,
  EXPORT_PROFILES,
  ACTION_RISK_MODES,
  MAX_ORIGIN_GENERATION,
  MAX_LINEAGE_DAG_DEPTH,
  validateScopeId,
  normalizeScopeList,
  validateNode,
  validateClaim,
  validateActionSchema,
  computeSlotHmac,
  scopeKeyForResolution,
  resolveEffectiveMemberScopes,
  canReadScopedRecord,
  joinLabels,
  checkActionExecutionPolicy,
  TEMPORAL_WRITE_OPS,
  isClaimValidAt,
  validWindowsOverlap,
  detectSlotConflicts,
  planTemporalWrite,
  authorizeForgetVerb,
  buildSaltedTombstones,
  matchesTombstone,
  planQuarantineBeforeRederive,
  DEFAULT_CONSOLIDATION_CONFIG,
  TRUST_TIER_CONFIDENCE_CAPS,
  computeSurpriseMomentum,
  computeProvenanceCappedConfidence,
  applyOutcomeFeedback,
  computeDecayedRetention,
  consolidateCandidate,
  CAPSULE_SCHEMA_VERSION,
  compileFrozenCapsule,
  SCROLLPACK_SCHEMA,
  buildScrollPack,
  verifyScrollPack,
  GRAPH_STORE_REQUIRED_METHODS,
  assertGraphStorePort,
  createWorkspaceGraphEngine,
  createSqliteWorkspaceGraphStore,
} = loaded.mod;
