// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` Reference Async SQLite WAL Store.
// Zero external dependencies (Node >= 22.13 `node:sqlite`).
//
// Enforces:
// - `PRAGMA journal_mode = WAL`, `PRAGMA secure_delete = ON`, `PRAGMA foreign_keys = ON`.
// - `PRAGMA wal_checkpoint(TRUNCATE)` after `hard_forget` to scrub freed WAL pages.
// - Normalized B-tree `wkg_node_scopes` + `wkg_claim_scopes` with `scope_count` Intersection ACL
//   (`HAVING COUNT(cs.scope_id) = c.scope_count`) matching PostgreSQL 18 non-superuser FORCE RLS semantics 1:1.
// - ScopeKey-partitioned alias resolution (`wkg_node_keys`) — zero cross-room alias leak!
// - Materialized `wkg_claim_root_events` for synchronous Quarantine-before-Rederive.
// - Compact `wkg_support_rollups` for high-frequency statistical evidence (avoids row explosion).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { foldUnicodeText } from '../job-i18n.js';
import { canReadScopedRecord, scopeKeyForResolution } from './acl.js';

const WKG_SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS wkg_nodes (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  scope_count INTEGER NOT NULL,
  canonical_name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  external_keys_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, node_id)
);

CREATE TABLE IF NOT EXISTS wkg_node_scopes (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, node_id, scope_id)
);

CREATE TABLE IF NOT EXISTS wkg_node_keys (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  alias_norm TEXT NOT NULL,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, scope_key, alias_norm, node_id)
);

CREATE TABLE IF NOT EXISTS wkg_claims (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  subject_node_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object_node_id TEXT,
  statement TEXT NOT NULL,
  value_canonical TEXT NOT NULL,
  slot_hmac TEXT,
  plane TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence_tier TEXT NOT NULL,
  confidence REAL NOT NULL,
  trust_tier TEXT NOT NULL,
  clock_tier TEXT NOT NULL,
  speech_act TEXT NOT NULL,
  quantifier_scope TEXT NOT NULL,
  norm_class TEXT NOT NULL,
  origin_gen INTEGER NOT NULL DEFAULT 0,
  lineage_depth INTEGER NOT NULL DEFAULT 0,
  issuer_kind TEXT NOT NULL,
  issuer_id TEXT NOT NULL,
  valid_from_ms INTEGER NOT NULL,
  valid_to_ms INTEGER,
  known_from_ms INTEGER NOT NULL,
  known_to_ms INTEGER,
  foresight_until_ms INTEGER,
  scope_count INTEGER NOT NULL,
  root_event_ids_json TEXT NOT NULL DEFAULT '[]',
  independence_keys_json TEXT NOT NULL DEFAULT '[]',
  taint_root_count INTEGER NOT NULL DEFAULT 0,
  q_utility REAL NOT NULL DEFAULT 0.5,
  is_live INTEGER NOT NULL DEFAULT 1,
  shareable_template INTEGER NOT NULL DEFAULT 0,
  superseded_by TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, workspace_id, claim_id)
);

CREATE TABLE IF NOT EXISTS wkg_claim_scopes (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, claim_id, scope_id)
);

CREATE TABLE IF NOT EXISTS wkg_claim_root_events (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  root_event_id TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, workspace_id, claim_id, root_event_id)
);

CREATE TABLE IF NOT EXISTS wkg_taint_roots (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  root_event_id TEXT NOT NULL,
  taint_reason TEXT NOT NULL DEFAULT 'quarantined',
  quarantined_at_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, root_event_id)
);

CREATE TABLE IF NOT EXISTS wkg_blind_tokens (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_kind TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  is_live INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, workspace_id, token_hash, claim_id)
);

CREATE TABLE IF NOT EXISTS wkg_claim_mutes (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  muted_at_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, claim_id, scope_id)
);

CREATE TABLE IF NOT EXISTS wkg_tombstones (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  digest TEXT NOT NULL,
  subject_node_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_id, workspace_id, tier, digest)
);

CREATE TABLE IF NOT EXISTS wkg_support_rollups (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  bucket_key TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  distinct_actor_count INTEGER NOT NULL DEFAULT 0,
  positive_count INTEGER NOT NULL DEFAULT 0,
  negative_count INTEGER NOT NULL DEFAULT 0,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, claim_id, bucket_key)
);

CREATE TABLE IF NOT EXISTS wkg_room_acl_epoch (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  acl_epoch INTEGER NOT NULL DEFAULT 1,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, room_id)
);

CREATE TABLE IF NOT EXISTS wkg_action_receipts (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  action_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_wkg_claims_slot ON wkg_claims(tenant_id, workspace_id, slot_hmac, is_live);
CREATE INDEX IF NOT EXISTS idx_wkg_claims_object ON wkg_claims(tenant_id, workspace_id, object_node_id) WHERE object_node_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wkg_claims_live_time ON wkg_claims(tenant_id, workspace_id, is_live, valid_from_ms, valid_to_ms);
CREATE INDEX IF NOT EXISTS idx_wkg_claim_scopes_lookup ON wkg_claim_scopes(tenant_id, workspace_id, scope_id, claim_id);
CREATE INDEX IF NOT EXISTS idx_wkg_claim_roots_lookup ON wkg_claim_root_events(tenant_id, workspace_id, root_event_id);
CREATE INDEX IF NOT EXISTS idx_wkg_blind_lookup ON wkg_blind_tokens(tenant_id, workspace_id, token_hash, is_live, claim_id);
`;

function parseJson(s, fb) {
  try { return JSON.parse(s || ''); } catch { return fb; }
}

export function createSqliteWorkspaceGraphStore({
  dbPath = ':memory:',
  busyTimeoutMs = 5000,
  nowMs = () => Date.now(),
} = {}) {
  const isMemory = !dbPath || dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(isMemory ? ':memory:' : dbPath);
  if (!isMemory) db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA secure_delete = ON;');
  db.exec(`PRAGMA busy_timeout = ${Math.max(500, Number(busyTimeoutMs) || 5000)};`);
  db.exec(WKG_SQLITE_SCHEMA);

  let closed = false;
  function ensureOpen() {
    if (closed) throw new Error('ERR_WKG_SQLITE_CLOSED');
  }

  function runTx(fn) {
    ensureOpen();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const res = fn();
      db.exec('COMMIT;');
      return res;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  function hydrateClaim(row) {
    if (!row) return null;
    const scopes = db
      .prepare('SELECT scope_id FROM wkg_claim_scopes WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ? ORDER BY scope_id ASC')
      .all(row.tenant_id, row.workspace_id, row.claim_id)
      .map((r) => r.scope_id);
    return {
      claimId: row.claim_id,
      workspaceId: row.workspace_id,
      subjectNodeId: row.subject_node_id,
      predicate: row.predicate,
      objectNodeId: row.object_node_id || null,
      statement: row.statement,
      valueCanonical: row.value_canonical,
      slotHmac: row.slot_hmac || null,
      plane: row.plane,
      status: row.status,
      confidenceTier: row.confidence_tier,
      confidence: Number(row.confidence),
      trustTier: row.trust_tier,
      clockTier: row.clock_tier,
      speechAct: row.speech_act,
      quantifierScope: row.quantifier_scope,
      normClass: row.norm_class,
      originGen: Number(row.origin_gen),
      lineageDepth: Number(row.lineage_depth),
      issuerKind: row.issuer_kind,
      issuerId: row.issuer_id,
      validFromMs: Number(row.valid_from_ms),
      validToMs: row.valid_to_ms != null ? Number(row.valid_to_ms) : null,
      knownFromMs: Number(row.known_from_ms),
      knownToMs: row.known_to_ms != null ? Number(row.known_to_ms) : null,
      foresightUntilMs: row.foresight_until_ms != null ? Number(row.foresight_until_ms) : null,
      scopes,
      rootEventIds: parseJson(row.root_event_ids_json, []),
      independenceKeys: parseJson(row.independence_keys_json, []),
      taintRootCount: Number(row.taint_root_count || 0),
      qUtility: Number(row.q_utility),
      isLive: Boolean(row.is_live),
      shareableTemplate: Boolean(row.shareable_template),
      supersededBy: row.superseded_by || null,
      metadata: parseJson(row.metadata_json, {}),
    };
  }

  function hydrateNode(row) {
    if (!row) return null;
    const scopes = db
      .prepare('SELECT scope_id FROM wkg_node_scopes WHERE tenant_id = ? AND workspace_id = ? AND node_id = ? ORDER BY scope_id ASC')
      .all(row.tenant_id, row.workspace_id, row.node_id)
      .map((r) => r.scope_id);
    return {
      nodeId: row.node_id,
      workspaceId: row.workspace_id,
      kind: row.kind,
      scopeKey: row.scope_key,
      canonicalName: row.canonical_name,
      aliases: parseJson(row.aliases_json, []),
      externalKeys: parseJson(row.external_keys_json, []),
      scopes,
      metadata: parseJson(row.metadata_json, {}),
    };
  }

  return {
    kind: 'sqlite',
    raw: db,

    async upsertNode(tenantId, node) {
      return runTx(() => {
        const sk = node.scopeKey || scopeKeyForResolution(node.scopes);
        db.prepare(`
          INSERT OR REPLACE INTO wkg_nodes (
            tenant_id, workspace_id, node_id, kind, scope_key, scope_count,
            canonical_name, aliases_json, external_keys_json, metadata_json, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          tenantId,
          node.workspaceId,
          node.nodeId,
          node.kind,
          sk,
          node.scopes.length,
          node.canonicalName,
          JSON.stringify(node.aliases || []),
          JSON.stringify(node.externalKeys || []),
          JSON.stringify(node.metadata || {}),
          nowMs(),
        );
        db.prepare('DELETE FROM wkg_node_scopes WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
          .run(tenantId, node.workspaceId, node.nodeId);
        const insScope = db.prepare('INSERT INTO wkg_node_scopes (tenant_id, workspace_id, node_id, scope_id) VALUES (?, ?, ?, ?)');
        for (const s of node.scopes) insScope.run(tenantId, node.workspaceId, node.nodeId, s);

        db.prepare('DELETE FROM wkg_node_keys WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
          .run(tenantId, node.workspaceId, node.nodeId);
        const insKey = db.prepare(
          'INSERT OR REPLACE INTO wkg_node_keys (tenant_id, workspace_id, scope_key, alias_norm, node_id, kind) VALUES (?, ?, ?, ?, ?, ?)',
        );
        const aliasSet = new Set([node.canonicalName, ...(node.aliases || []), ...(node.externalKeys || [])]);
        for (const a of aliasSet) {
          const norm = foldUnicodeText(a);
          if (norm) insKey.run(tenantId, node.workspaceId, sk, norm, node.nodeId, node.kind);
        }
        return { ...node, scopeKey: sk };
      });
    },

    async getNode(tenantId, { workspaceId, nodeId, callerScopes = null }) {
      ensureOpen();
      const row = db
        .prepare('SELECT * FROM wkg_nodes WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
        .get(tenantId, workspaceId, nodeId);
      const hydrated = hydrateNode(row);
      if (!hydrated) return null;
      if (callerScopes) {
        const ok = canReadScopedRecord({ callerScopes, recordScopes: hydrated.scopes, recordStatus: 'active', isLive: true });
        if (!ok) return null;
      }
      return hydrated;
    },

    async resolveNodeByAlias(tenantId, { workspaceId, alias, callerScopes = [], kind = null }) {
      ensureOpen();
      const norm = foldUnicodeText(alias);
      if (!norm || !Array.isArray(callerScopes) || callerScopes.length === 0) return [];
      const placeholders = callerScopes.map(() => '?').join(',');
      // Strictly checks wkg_node_scopes COUNT=scope_count (Intersection ACL) — NEVER leaks hidden room aliases!
      const sql = `
        SELECT n.*
        FROM wkg_node_keys k
        JOIN wkg_nodes n
          ON n.tenant_id = k.tenant_id AND n.workspace_id = k.workspace_id AND n.node_id = k.node_id
        JOIN wkg_node_scopes ns
          ON ns.tenant_id = n.tenant_id AND ns.workspace_id = n.workspace_id AND ns.node_id = n.node_id
        WHERE k.tenant_id = ?
          AND k.workspace_id = ?
          AND k.alias_norm = ?
          ${kind ? 'AND n.kind = ?' : ''}
          AND ns.scope_id IN (${placeholders})
        GROUP BY n.tenant_id, n.workspace_id, n.node_id
        HAVING COUNT(DISTINCT ns.scope_id) = n.scope_count
        ORDER BY n.node_id ASC
      `;
      const params = [tenantId, workspaceId, norm, ...(kind ? [kind] : []), ...callerScopes];
      return db.prepare(sql).all(...params).map(hydrateNode);
    },

    async listSlotClaims(tenantId, { workspaceId, slotHmac }) {
      ensureOpen();
      const rows = db
        .prepare('SELECT * FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND slot_hmac = ? AND is_live = 1')
        .all(tenantId, workspaceId, slotHmac);
      return rows.map(hydrateClaim);
    },

    async hasTaintedRoots(tenantId, { workspaceId, rootEventIds = [] }) {
      ensureOpen();
      const ids = [...new Set((rootEventIds || []).map((x) => String(x || '').trim()).filter(Boolean))];
      if (!ids.length) return false;
      const ph = ids.map(() => '?').join(',');
      const row = db
        .prepare(`SELECT 1 AS ok FROM wkg_taint_roots WHERE tenant_id = ? AND workspace_id = ? AND root_event_id IN (${ph}) LIMIT 1`)
        .get(tenantId, workspaceId, ...ids);
      return Boolean(row?.ok);
    },

    async hasDeletedLineage(tenantId, { workspaceId, claimId, lineageId = '' }) {
      ensureOpen();
      const baseId = String(lineageId || claimId || '').replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
      if (!baseId) return null;
      const row = db
        .prepare(
          `SELECT status FROM wkg_claims
           WHERE tenant_id = ? AND workspace_id = ?
             AND (claim_id = ? OR substr(claim_id, 1, length(?) + 2) = ? || '__')
             AND status IN ('retracted', 'forgotten', 'quarantined')
           LIMIT 1`,
        )
        .get(tenantId, workspaceId, baseId, baseId, baseId);
      return row?.status || null;
    },

    async commitConsolidation(tenantId, { claim, temporalPlan, blindTokens = [], continuationTokensByClaimId = {} }) {
      const insertClaimRow = (c, toks = null, copyTokensFromClaimId = null) => {
        db.prepare(`
          INSERT OR REPLACE INTO wkg_claims (
            tenant_id, workspace_id, claim_id, subject_node_id, predicate, object_node_id,
            statement, value_canonical, slot_hmac, plane, status, confidence_tier, confidence,
            trust_tier, clock_tier, speech_act, quantifier_scope, norm_class,
            origin_gen, lineage_depth, issuer_kind, issuer_id,
            valid_from_ms, valid_to_ms, known_from_ms, known_to_ms, foresight_until_ms,
            scope_count, root_event_ids_json, independence_keys_json, taint_root_count,
            q_utility, is_live, shareable_template, superseded_by, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          tenantId,
          c.workspaceId,
          c.claimId,
          c.subjectNodeId,
          c.predicate,
          c.objectNodeId,
          c.statement,
          c.valueCanonical,
          c.slotHmac,
          c.plane,
          c.status,
          c.confidenceTier,
          c.confidence,
          c.trustTier,
          c.clockTier,
          c.speechAct,
          c.quantifierScope,
          c.normClass,
          c.originGen,
          c.lineageDepth,
          c.issuerKind,
          c.issuerId,
          c.validFromMs,
          c.validToMs,
          c.knownFromMs,
          c.knownToMs,
          c.foresightUntilMs,
          c.scopes.length,
          JSON.stringify(c.rootEventIds || []),
          JSON.stringify(c.independenceKeys || []),
          c.taintRootCount || 0,
          c.qUtility,
          c.isLive ? 1 : 0,
          c.shareableTemplate ? 1 : 0,
          c.supersededBy || null,
          JSON.stringify(c.metadata || {}),
        );

        db.prepare('DELETE FROM wkg_claim_scopes WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .run(tenantId, c.workspaceId, c.claimId);
        const insScope = db.prepare('INSERT INTO wkg_claim_scopes (tenant_id, workspace_id, claim_id, scope_id) VALUES (?, ?, ?, ?)');
        for (const s of c.scopes) insScope.run(tenantId, c.workspaceId, c.claimId, s);

        db.prepare('DELETE FROM wkg_claim_root_events WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .run(tenantId, c.workspaceId, c.claimId);
        const insRoot = db.prepare('INSERT INTO wkg_claim_root_events (tenant_id, workspace_id, claim_id, root_event_id, depth) VALUES (?, ?, ?, ?, ?)');
        for (const eid of c.rootEventIds || []) {
          insRoot.run(tenantId, c.workspaceId, c.claimId, eid, c.lineageDepth || 0);
        }

        db.prepare('DELETE FROM wkg_blind_tokens WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .run(tenantId, c.workspaceId, c.claimId);
        const insTok = db.prepare(
          'INSERT OR REPLACE INTO wkg_blind_tokens (tenant_id, workspace_id, token_hash, token_kind, claim_id, is_live) VALUES (?, ?, ?, ?, ?, ?)',
        );
        if (Array.isArray(toks) && toks.length > 0) {
          for (const bt of toks) {
            insTok.run(tenantId, c.workspaceId, bt.tokenHash, bt.kind || 'fold', c.claimId, c.isLive ? 1 : 0);
          }
        } else if (copyTokensFromClaimId) {
          const prevToks = db
            .prepare('SELECT token_hash, token_kind FROM wkg_blind_tokens WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
            .all(tenantId, c.workspaceId, copyTokensFromClaimId);
          for (const bt of prevToks) {
            insTok.run(tenantId, c.workspaceId, bt.token_hash, bt.token_kind || 'fold', c.claimId, c.isLive ? 1 : 0);
          }
        }
      };

      return runTx(() => {
        // Atomic storage-boundary guard across BOTH incoming claim AND
        // every source lineage/root referenced by `temporalPlan.updates` (prevents stale trim/continuation resurrection!).
        const stripSuffix = (id) => String(id || '').replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
        const baseLineageId = stripSuffix(claim.metadata?.lineageId || claim.claimId || '');
        const allLineages = new Set([baseLineageId].filter(Boolean));
        const allRootIds = new Set(
          (claim.rootEventIds || []).map((x) => String(x || '').trim()).filter(Boolean),
        );
        for (const upd of temporalPlan?.updates || []) {
          if (upd?.claimId) allLineages.add(stripSuffix(upd.claimId));
          if (upd?.sourceClaimId) allLineages.add(stripSuffix(upd.sourceClaimId));
          if (upd?.claim?.metadata?.lineageId) allLineages.add(stripSuffix(upd.claim.metadata.lineageId));
          for (const rid of upd?.claim?.rootEventIds || []) {
            const clean = String(rid || '').trim();
            if (clean) allRootIds.add(clean);
          }
          for (const cidRef of [upd?.claimId, upd?.sourceClaimId].filter(Boolean)) {
            const srcRoots = db
              .prepare('SELECT root_event_id FROM wkg_claim_root_events WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
              .all(tenantId, claim.workspaceId, cidRef);
            for (const r of srcRoots) {
              if (r?.root_event_id) allRootIds.add(String(r.root_event_id));
            }
          }
        }
        for (const lin of allLineages) {
          const deletedSibling = db
            .prepare(
              `SELECT status FROM wkg_claims
               WHERE tenant_id = ? AND workspace_id = ?
                 AND (claim_id = ? OR substr(claim_id, 1, length(?) + 2) = ? || '__')
                 AND status IN ('retracted', 'forgotten', 'quarantined')
               LIMIT 1`,
            )
            .get(tenantId, claim.workspaceId, lin, lin, lin);
          if (deletedSibling?.status) {
            return {
              aborted: true,
              reason: lin === baseLineageId
                ? 'ERR_CLAIM_PREVIOUSLY_DELETED_OR_RETRACTED'
                : 'ERR_CONCURRENT_SOURCE_LINEAGE_DELETED',
            };
          }
        }
        const rootIds = [...allRootIds];
        if (rootIds.length > 0) {
          const ph = rootIds.map(() => '?').join(',');
          const tainted = db
            .prepare(`SELECT 1 AS ok FROM wkg_taint_roots WHERE tenant_id = ? AND workspace_id = ? AND root_event_id IN (${ph}) LIMIT 1`)
            .get(tenantId, claim.workspaceId, ...rootIds);
          if (tainted?.ok) {
            return { aborted: true, reason: 'ERR_TAINTED_ROOT_EVENT_BLOCKED' };
          }
        }

        // Archive BOTH superseded AND in-place edited active rows under `${baseLineageId}__hist_${knownFromMs}`
        // so neither reverts (member -> admin -> member) nor in-place validToMs extensions ever erase earlier as-of history!
        const existingAtId = db
          .prepare('SELECT * FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .get(tenantId, claim.workspaceId, claim.claimId);
        if (existingAtId && (existingAtId.status === 'superseded' || existingAtId.status === 'active')) {
          const oldClaim = hydrateClaim(existingAtId);
          const histId = `${baseLineageId}__hist_${oldClaim.knownFromMs}`;
          const histMeta = { ...(oldClaim.metadata || {}), lineageId: baseLineageId };
          insertClaimRow(
            {
              ...oldClaim,
              claimId: histId,
              status: 'superseded',
              isLive: false,
              knownToMs: oldClaim.knownToMs ?? claim.knownFromMs,
              supersededBy: oldClaim.supersededBy || claim.claimId,
              metadata: histMeta,
            },
            null,
            claim.claimId,
          );
        }

        for (const upd of temporalPlan?.updates || []) {
          if (upd.action === 'trim_valid_to') {
            // True bi-temporal transaction-time preservation with stable lineageId:
            const origRow = db
              .prepare('SELECT * FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
              .get(tenantId, claim.workspaceId, upd.claimId);
            if (origRow) {
              const orig = hydrateClaim(origRow);
              const origLineage = String(orig.metadata?.lineageId || upd.claimId)
                .replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
              const trimTs = upd.patch.knownToMs || nowMs();
              const trimmedId = `${origLineage}__trim_${trimTs}`;
              db.prepare(
                "UPDATE wkg_claims SET known_to_ms = ?, status = 'superseded', is_live = 0, superseded_by = ? WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?",
              ).run(trimTs, trimmedId, tenantId, claim.workspaceId, upd.claimId);
              db.prepare('UPDATE wkg_blind_tokens SET is_live = 0 WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
                .run(tenantId, claim.workspaceId, upd.claimId);
              insertClaimRow(
                {
                  ...orig,
                  claimId: trimmedId,
                  validToMs: upd.patch.validToMs,
                  knownFromMs: trimTs,
                  knownToMs: null,
                  status: 'active',
                  isLive: true,
                  supersededBy: null,
                  metadata: { ...(orig.metadata || {}), lineageId: origLineage },
                },
                null,
                upd.claimId,
              );
            }
          } else if (upd.action === 'insert_continuation' && upd.claim) {
            // Restore standing rule after bounded temporary rule's validToMs:
            insertClaimRow(
              upd.claim,
              continuationTokensByClaimId[upd.claim.claimId] || null,
              upd.sourceClaimId || null,
            );
          } else {
            db.prepare(
              'UPDATE wkg_claims SET known_to_ms = ?, status = ?, is_live = 0, superseded_by = ? WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?',
            ).run(upd.patch.knownToMs, upd.patch.status, upd.patch.supersededBy || null, tenantId, claim.workspaceId, upd.claimId);
            db.prepare('UPDATE wkg_blind_tokens SET is_live = 0 WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
              .run(tenantId, claim.workspaceId, upd.claimId);
          }
        }

        const stampedClaim = {
          ...claim,
          metadata: { ...(claim.metadata || {}), lineageId: baseLineageId },
        };
        insertClaimRow(stampedClaim, blindTokens, null);
        return stampedClaim;
      });
    },

    async getClaim(tenantId, { workspaceId, claimId }) {
      ensureOpen();
      const row = db
        .prepare('SELECT * FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
        .get(tenantId, workspaceId, claimId);
      return hydrateClaim(row);
    },

    async queryClaims(tenantId, {
      workspaceId,
      callerScopes = [],
      actorId = null,
      validAtMs = null,
      knownAtMs = null,
      limit = 50,
      allowShadow = false,
    } = {}) {
      ensureOpen();
      if (!Array.isArray(callerScopes) || callerScopes.length === 0) {
        return { claims: [], nodesById: {}, mutedClaimIds: [], hasMore: false };
      }
      const placeholders = callerScopes.map(() => '?').join(',');
      // Historical `knownAtMs` time-travel queries MUST see superseded versions:
      const liveFilter =
        knownAtMs != null
          ? "c.status NOT IN ('forgotten', 'quarantined', 'retracted')"
          : allowShadow
            ? "(c.is_live = 1 OR c.status = 'shadow')"
            : 'c.is_live = 1';
      const where = [
        'c.tenant_id = ?',
        'c.workspace_id = ?',
        liveFilter,
      ];
      const params = [tenantId, workspaceId];
      if (validAtMs != null) {
        where.push('c.valid_from_ms <= ? AND (c.valid_to_ms IS NULL OR c.valid_to_ms > ?) AND (c.foresight_until_ms IS NULL OR c.foresight_until_ms > ?)');
        params.push(validAtMs, validAtMs, validAtMs);
      }
      if (knownAtMs != null) {
        where.push('c.known_from_ms <= ? AND (c.known_to_ms IS NULL OR c.known_to_ms > ?)');
        params.push(knownAtMs, knownAtMs);
      }
      const sql = `
        SELECT c.*
        FROM wkg_claims c
        JOIN wkg_claim_scopes cs
          ON cs.tenant_id = c.tenant_id AND cs.workspace_id = c.workspace_id AND cs.claim_id = c.claim_id
        WHERE ${where.join(' AND ')}
          AND cs.scope_id IN (${placeholders})
        GROUP BY c.tenant_id, c.workspace_id, c.claim_id
        HAVING COUNT(DISTINCT cs.scope_id) = c.scope_count
        ORDER BY c.q_utility DESC, c.claim_id ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params, ...callerScopes, limit + 1);
      const hasMore = rows.length > limit;
      const sliced = rows.slice(0, limit).map(hydrateClaim);

      const muteScopes = [...callerScopes, ...(actorId ? [`principal:${actorId}`] : [])];
      const mutePh = muteScopes.map(() => '?').join(',');
      const mutedRows = muteScopes.length
        ? db.prepare(`SELECT DISTINCT claim_id FROM wkg_claim_mutes WHERE tenant_id = ? AND workspace_id = ? AND scope_id IN (${mutePh})`)
            .all(tenantId, workspaceId, ...muteScopes)
        : [];
      const mutedClaimIds = mutedRows.map((r) => r.claim_id);

      const nodesById = {};
      const nodeIds = [...new Set(sliced.map((c) => c.subjectNodeId))];
      for (const nid of nodeIds) {
        const nRow = db.prepare('SELECT * FROM wkg_nodes WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
          .get(tenantId, workspaceId, nid);
        if (nRow) {
          const hydrated = hydrateNode(nRow);
          if (
            canReadScopedRecord({
              callerScopes,
              recordScopes: hydrated.scopes,
              recordStatus: 'active',
              isLive: true,
            })
          ) {
            nodesById[nid] = hydrated;
          }
        }
      }

      return { claims: sliced, nodesById, mutedClaimIds, hasMore };
    },

    async searchClaimsByBlindTokens(tenantId, {
      workspaceId,
      tokenHashes = [],
      callerScopes = [],
      actorId = null,
      validAtMs = null,
      knownAtMs = null,
      limit = 20,
    } = {}) {
      ensureOpen();
      if (!tokenHashes.length || !callerScopes.length) return { claims: [], hasMore: false };
      const tokPh = tokenHashes.map(() => '?').join(',');
      const scopePh = callerScopes.map(() => '?').join(',');
      const where = [
        'bt.tenant_id = ?',
        'bt.workspace_id = ?',
        `bt.token_hash IN (${tokPh})`,
        ...(knownAtMs != null
          ? ["c.status NOT IN ('forgotten', 'quarantined', 'retracted')"]
          : ['bt.is_live = 1', 'c.is_live = 1']),
      ];
      const params = [tenantId, workspaceId, ...tokenHashes];
      if (validAtMs != null) {
        where.push('c.valid_from_ms <= ? AND (c.valid_to_ms IS NULL OR c.valid_to_ms > ?) AND (c.foresight_until_ms IS NULL OR c.foresight_until_ms > ?)');
        params.push(validAtMs, validAtMs, validAtMs);
      }
      if (knownAtMs != null) {
        where.push('c.known_from_ms <= ? AND (c.known_to_ms IS NULL OR c.known_to_ms > ?)');
        params.push(knownAtMs, knownAtMs);
      }
      const sql = `
        SELECT c.*, COUNT(DISTINCT bt.token_hash) AS hit_count
        FROM wkg_blind_tokens bt
        JOIN wkg_claims c
          ON c.tenant_id = bt.tenant_id AND c.workspace_id = bt.workspace_id AND c.claim_id = bt.claim_id
        JOIN wkg_claim_scopes cs
          ON cs.tenant_id = c.tenant_id AND cs.workspace_id = c.workspace_id AND cs.claim_id = c.claim_id
        WHERE ${where.join(' AND ')}
          AND cs.scope_id IN (${scopePh})
        GROUP BY c.tenant_id, c.workspace_id, c.claim_id
        HAVING COUNT(DISTINCT cs.scope_id) = c.scope_count
        ORDER BY hit_count DESC, c.q_utility DESC, c.claim_id ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params, ...callerScopes, limit + 1);
      const muteScopes = [...callerScopes, ...(actorId ? [`principal:${actorId}`] : [])];
      const mutePh = muteScopes.map(() => '?').join(',');
      const mutedSet = new Set(
        muteScopes.length
          ? db.prepare(`SELECT claim_id FROM wkg_claim_mutes WHERE tenant_id = ? AND workspace_id = ? AND scope_id IN (${mutePh})`)
              .all(tenantId, workspaceId, ...muteScopes)
              .map((r) => r.claim_id)
          : [],
      );
      const liveRows = rows.filter((r) => !mutedSet.has(r.claim_id));
      const hasMore = liveRows.length > limit;
      return {
        claims: liveRows.slice(0, limit).map(hydrateClaim),
        hasMore,
      };
    },

    async listTombstones(tenantId, { workspaceId }) {
      ensureOpen();
      return db
        .prepare('SELECT * FROM wkg_tombstones WHERE tenant_id = ? AND workspace_id = ?')
        .all(tenantId, workspaceId)
        .map((r) => {
          const payload = parseJson(r.payload_json, {});
          return {
            tier: r.tier,
            digest: r.digest,
            workspaceId: r.workspace_id,
            subjectNodeId: r.subject_node_id || null,
            ...payload,
            createdAtMs: Number(r.created_at_ms),
            createdBy: r.created_by,
            reason: r.reason,
          };
        });
    },

    async recordTombstones(tenantId, tombstones = []) {
      return runTx(() => {
        const stmt = db.prepare(`
          INSERT OR REPLACE INTO wkg_tombstones (
            tenant_id, workspace_id, tier, digest, subject_node_id, payload_json, created_at_ms, created_by, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const t of tombstones) {
          const payload = t.tokenDigests
            ? {
                tokenDigests: t.tokenDigests,
                valueTokenDigests: t.valueTokenDigests || [],
                conceptDigests: t.conceptDigests || [],
                domainConceptDigests: t.domainConceptDigests || [],
                distinctiveTokenDigests: t.distinctiveTokenDigests || [],
                sourceSubjectNodeId: t.sourceSubjectNodeId || null,
                scopes: t.scopes || [],
                minOverlapRatio: t.minOverlapRatio,
                minOverlapCount: t.minOverlapCount,
              }
            : {};
          stmt.run(
            tenantId,
            t.workspaceId,
            t.tier,
            t.digest,
            t.subjectNodeId || null,
            JSON.stringify(payload),
            t.createdAtMs || nowMs(),
            t.createdBy || 'system',
            t.reason || '',
          );
        }
      });
    },

    async applyMute(tenantId, { workspaceId, claimId, scopeId, actorId, reason, nowMs: ts }) {
      return runTx(() => {
        db.prepare(`
          INSERT OR REPLACE INTO wkg_claim_mutes (tenant_id, workspace_id, claim_id, scope_id, actor_id, reason, muted_at_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(tenantId, workspaceId, claimId, scopeId, actorId, reason || '', ts || nowMs());
      });
    },

    async applyRetract(tenantId, { workspaceId, claimId, nowMs: ts }) {
      return runTx(() => {
        // Retract the ENTIRE claim lineage (X, X__trim_T, X__cont_T, X__hist_T):
        const targetRow = db
          .prepare('SELECT claim_id, metadata_json FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .get(tenantId, workspaceId, claimId);
        const targetMeta = parseJson(targetRow?.metadata_json, {});
        const baseId = String(targetMeta?.lineageId || claimId || '').replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
        const siblings = db
          .prepare(
            `SELECT claim_id FROM wkg_claims
             WHERE tenant_id = ? AND workspace_id = ?
               AND (claim_id = ? OR substr(claim_id, 1, length(?) + 2) = ? || '__')`,
          )
          .all(tenantId, workspaceId, baseId, baseId, baseId)
          .map((r) => r.claim_id);
        const ids = [...new Set([claimId, ...siblings])];
        const stamp = ts || nowMs();
        for (const cid of ids) {
          db.prepare(
            "UPDATE wkg_claims SET status = 'retracted', is_live = 0, known_to_ms = COALESCE(known_to_ms, ?) WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?",
          ).run(stamp, tenantId, workspaceId, cid);
          db.prepare('UPDATE wkg_blind_tokens SET is_live = 0 WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
            .run(tenantId, workspaceId, cid);
        }
      });
    },

    async applyHardForget(tenantId, { workspaceId, claimId, nowMs: ts }) {
      runTx(() => {
        // Hard-forget & redact the ENTIRE claim lineage AND any identical-value historical rows in the same slot:
        const targetRow = db
          .prepare('SELECT claim_id, slot_hmac, statement, value_canonical, metadata_json FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
          .get(tenantId, workspaceId, claimId);
        const targetMeta = parseJson(targetRow?.metadata_json, {});
        const baseId = String(targetMeta?.lineageId || claimId || '').replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
        const lineageRows = db
          .prepare(
            `SELECT claim_id FROM wkg_claims
             WHERE tenant_id = ? AND workspace_id = ?
               AND (claim_id = ? OR substr(claim_id, 1, length(?) + 2) = ? || '__')`,
          )
          .all(tenantId, workspaceId, baseId, baseId, baseId);
        const sameSlotRows = targetRow?.slot_hmac
          ? db
              .prepare(
                `SELECT claim_id FROM wkg_claims
                 WHERE tenant_id = ? AND workspace_id = ? AND slot_hmac = ?
                   AND (statement = ? OR value_canonical = ?)`,
              )
              .all(tenantId, workspaceId, targetRow.slot_hmac, targetRow.statement, targetRow.value_canonical)
          : [];
        const ids = [...new Set([claimId, ...lineageRows.map((r) => r.claim_id), ...sameSlotRows.map((r) => r.claim_id)])];
        const stamp = ts || nowMs();
        for (const cid of ids) {
          db.prepare(
            "UPDATE wkg_claims SET status = 'forgotten', is_live = 0, known_to_ms = COALESCE(known_to_ms, ?), statement = '[FORGOTTEN]', value_canonical = '[FORGOTTEN]' WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?",
          ).run(stamp, tenantId, workspaceId, cid);
          db.prepare('DELETE FROM wkg_blind_tokens WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
            .run(tenantId, workspaceId, cid);
        }
      });
      if (!isMemory) {
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
      }
    },

    async quarantineClaimsByRoots(tenantId, { workspaceId, rootEventIds = [], nowMs: ts, planFn }) {
      return runTx(() => {
        // Include historical (`superseded`) rows so an as-of read NEVER returns deleted event text:
        const claims = db
          .prepare("SELECT * FROM wkg_claims WHERE tenant_id = ? AND workspace_id = ? AND status NOT IN ('forgotten')")
          .all(tenantId, workspaceId)
          .map(hydrateClaim);
        const rootRows = db
          .prepare('SELECT claim_id, root_event_id, depth FROM wkg_claim_root_events WHERE tenant_id = ? AND workspace_id = ?')
          .all(tenantId, workspaceId)
          .map((r) => ({ claimId: r.claim_id, rootEventId: r.root_event_id, depth: Number(r.depth) }));
        const plan = planFn({ rootEventIds, claims, claimRootEvents: rootRows });
        const stamp = ts || nowMs();
        for (const rid of [...new Set((rootEventIds || []).map((x) => String(x || '').trim()).filter(Boolean))]) {
          db.prepare(
            `INSERT OR REPLACE INTO wkg_taint_roots (tenant_id, workspace_id, root_event_id, taint_reason, quarantined_at_ms)
             VALUES (?, ?, ?, 'quarantined', ?)`,
          ).run(tenantId, workspaceId, rid, stamp);
        }

        // Expand every impacted claim to its entire lineage so split/trimmed/continuation copies cannot survive!
        const byId = new Map(claims.map((c) => [c.claimId, c]));
        const expandedForgotten = new Set(plan.forgottenClaimIds);
        const expandedQuarantined = new Set(plan.quarantinedClaimIds);
        for (const cid of [...plan.quarantinedClaimIds]) {
          const c = byId.get(cid);
          const baseId = String(c?.metadata?.lineageId || cid).replace(/(?:__(?:trim|cont|hist|rev)_\d+)+$/, '');
          const sibs = db
            .prepare(
              `SELECT claim_id FROM wkg_claims
               WHERE tenant_id = ? AND workspace_id = ?
                 AND (claim_id = ? OR substr(claim_id, 1, length(?) + 2) = ? || '__')`,
            )
            .all(tenantId, workspaceId, baseId, baseId, baseId);
          for (const s of sibs) {
            expandedQuarantined.add(s.claim_id);
            if (plan.forgottenClaimIds.includes(cid)) expandedForgotten.add(s.claim_id);
          }
        }

        for (const cid of expandedQuarantined) {
          const isForgotten = expandedForgotten.has(cid);
          if (isForgotten) {
            db.prepare(
              "UPDATE wkg_claims SET status = 'forgotten', is_live = 0, known_to_ms = COALESCE(known_to_ms, ?), statement = '[FORGOTTEN]', value_canonical = '[FORGOTTEN]' WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?",
            ).run(stamp, tenantId, workspaceId, cid);
            db.prepare('DELETE FROM wkg_blind_tokens WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
              .run(tenantId, workspaceId, cid);
          } else {
            db.prepare(
              "UPDATE wkg_claims SET status = 'quarantined', is_live = 0, known_to_ms = COALESCE(known_to_ms, ?) WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?",
            ).run(stamp, tenantId, workspaceId, cid);
            db.prepare('UPDATE wkg_blind_tokens SET is_live = 0 WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
              .run(tenantId, workspaceId, cid);
          }
        }
        return {
          ...plan,
          quarantinedClaimIds: [...expandedQuarantined],
          forgottenClaimIds: [...expandedForgotten],
        };
      });
    },

    async updateClaimFeedback(tenantId, { workspaceId, claimId, qUtility, confidenceTier, status, isLive }) {
      return runTx(() => {
        db.prepare(
          'UPDATE wkg_claims SET q_utility = ?, confidence_tier = ?, status = ?, is_live = ? WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?',
        ).run(qUtility, confidenceTier, status, isLive ? 1 : 0, tenantId, workspaceId, claimId);
        if (!isLive) {
          db.prepare('UPDATE wkg_blind_tokens SET is_live = 0 WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ?')
            .run(tenantId, workspaceId, claimId);
        }
      });
    },

    async getRoomAclEpoch(tenantId, { workspaceId, roomId }) {
      ensureOpen();
      const row = db
        .prepare('SELECT acl_epoch FROM wkg_room_acl_epoch WHERE tenant_id = ? AND workspace_id = ? AND room_id = ?')
        .get(tenantId, workspaceId, roomId);
      return row ? Number(row.acl_epoch) : 1;
    },

    async bumpRoomAclEpoch(tenantId, { workspaceId, roomId }) {
      return runTx(() => {
        const cur = db
          .prepare('SELECT acl_epoch FROM wkg_room_acl_epoch WHERE tenant_id = ? AND workspace_id = ? AND room_id = ?')
          .get(tenantId, workspaceId, roomId);
        const next = cur ? Number(cur.acl_epoch) + 1 : 2;
        db.prepare(`
          INSERT OR REPLACE INTO wkg_room_acl_epoch (tenant_id, workspace_id, room_id, acl_epoch, updated_at_ms)
          VALUES (?, ?, ?, ?, ?)
        `).run(tenantId, workspaceId, roomId, next, nowMs());
        return next;
      });
    },

    async recordActionReceipt(tenantId, { workspaceId, idempotencyKey, actionId, actorId, status, payload = {} }) {
      return runTx(() => {
        const existing = db
          .prepare('SELECT * FROM wkg_action_receipts WHERE tenant_id = ? AND workspace_id = ? AND idempotency_key = ?')
          .get(tenantId, workspaceId, idempotencyKey);
        if (existing) {
          return { duplicate: true, receipt: { ...existing, payload: parseJson(existing.payload_json, {}) } };
        }
        const createdAtMs = nowMs();
        db.prepare(`
          INSERT INTO wkg_action_receipts (tenant_id, workspace_id, idempotency_key, action_id, actor_id, status, payload_json, created_at_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(tenantId, workspaceId, idempotencyKey, actionId, actorId, status, JSON.stringify(payload), createdAtMs);
        return { duplicate: false, receipt: { tenantId, workspaceId, idempotencyKey, actionId, actorId, status, payload, createdAtMs } };
      });
    },

    async upsertSupportRollup(tenantId, {
      workspaceId,
      claimId,
      bucketKey,
      eventDelta = 1,
      distinctActorCount = 1,
      positiveDelta = 0,
      negativeDelta = 0,
      seenAtMs = null,
    }) {
      return runTx(() => {
        const ts = seenAtMs || nowMs();
        const cur = db
          .prepare('SELECT * FROM wkg_support_rollups WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ? AND bucket_key = ?')
          .get(tenantId, workspaceId, claimId, bucketKey);
        if (!cur) {
          db.prepare(`
            INSERT INTO wkg_support_rollups (
              tenant_id, workspace_id, claim_id, bucket_key, event_count, distinct_actor_count,
              positive_count, negative_count, first_seen_ms, last_seen_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(tenantId, workspaceId, claimId, bucketKey, eventDelta, distinctActorCount, positiveDelta, negativeDelta, ts, ts);
          return { eventCount: eventDelta, distinctActorCount, positiveCount: positiveDelta, negativeCount: negativeDelta };
        }
        const nextCount = Number(cur.event_count) + eventDelta;
        const nextActors = Math.max(Number(cur.distinct_actor_count), distinctActorCount);
        const nextPos = Number(cur.positive_count) + positiveDelta;
        const nextNeg = Number(cur.negative_count) + negativeDelta;
        db.prepare(`
          UPDATE wkg_support_rollups
          SET event_count = ?, distinct_actor_count = ?, positive_count = ?, negative_count = ?, last_seen_ms = ?
          WHERE tenant_id = ? AND workspace_id = ? AND claim_id = ? AND bucket_key = ?
        `).run(nextCount, nextActors, nextPos, nextNeg, Math.max(Number(cur.last_seen_ms), ts), tenantId, workspaceId, claimId, bucketKey);
        return { eventCount: nextCount, distinctActorCount: nextActors, positiveCount: nextPos, negativeCount: nextNeg };
      });
    },

    async close() {
      if (closed) return;
      closed = true;
      try { db.close(); } catch { /* ignore */ }
    },
  };
}
