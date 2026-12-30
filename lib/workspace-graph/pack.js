// SCROLL 2.34 -- `@agentpro/scroll-workspace-graph` Portable `.scrollpack/1.1` Merkle-DAG Exporter & Verifier.
// Zero runtime dependencies, ZERO filesystem/OS/network I/O.
//
// Supports 3 strict export profiles:
//   - `full_sovereign_backup`: complete workspace backup with deterministic Merkle root
//   - `intra_group_policy`:    shared group policies/procedures; strips personal/DM scopes & secrets
//   - `public_template`:       strict ALLOWLIST-ONLY (`shareableTemplate === true`, kinds policy_norm/procedure/concept)
//                              + fail-closed PII, secret, and commercial pricing/inventory threshold scanner!
import crypto from 'node:crypto';
import { canonicalizeJcs } from '../canonical-json.js';
import { foldUnicodeText } from '../job-i18n.js';
import { findSecret } from '../memory-pure.js';
import { EXPORT_PROFILES } from './schema.js';

export const SCROLLPACK_SCHEMA = 'scrollpack/1.1';

const PUBLIC_TEMPLATE_ALLOWED_KINDS = new Set(['policy_norm', 'procedure', 'concept']);

// Fail-closed leak detectors for `public_template` (PII + commercial pricing/inventory/margin thresholds).
const PUBLIC_LEAK_DETECTORS = Object.freeze([
  { id: 'email', re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { id: 'phone', re: /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,3}\d{3,4}\b/ },
  { id: 'currency_price', re: /(?:\$|€|£|¥|₫)\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:USD|VND|EUR|KRW|JPY|IDR|SGD|tr|trieu|ty)\b/i },
  { id: 'commercial_margin_inventory', re: /\b(?:cost\s*price|unit\s*cost|gross\s*margin|cogs|wholesale\s*price|sku[-_ ]?\d+|warehouse\s*stock|gia\s*von|ton\s*kho|bien\s*loi\s*nhuan)\b/i },
  { id: 'local_host_path', re: /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/ },
]);

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function computeMerkleRoot(hashes) {
  if (!hashes.length) return sha256Hex('scrollpack/1.1:empty');
  let level = [...hashes].sort();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      next.push(sha256Hex(`${left}:${right}`));
    }
    level = next;
  }
  return level[0];
}

function scanTextForProfileLeaks(text, profile) {
  const violations = [];
  const raw = String(text ?? '');
  if (!raw) return violations;

  const secret = findSecret(raw);
  if (secret && profile !== 'full_sovereign_backup') {
    violations.push({ kind: 'secret', detail: secret });
  }
  if (profile === 'public_template') {
    // Check BOTH raw text and diacritic-folded text so multilingual finance/inventory terms never bypass!
    const folded = foldUnicodeText(raw);
    for (const det of PUBLIC_LEAK_DETECTORS) {
      if (det.re.test(raw) || det.re.test(folded)) {
        violations.push({ kind: det.id, detail: `matched ${det.id} in public_template export` });
      }
    }
  }
  return violations;
}

/**
 * Builds a deterministic `.scrollpack/1.1` Merkle-DAG bundle for the requested export profile.
 * Fail-closed: returns `{ ok: false, violations }` if any disallowed record or leak is detected.
 */
export function buildScrollPack({
  profile = 'public_template',
  workspaceId = 'ws',
  nodes = [],
  claims = [],
  exportedAtIso = '1970-01-01T00:00:00.000Z',
  metadata = {},
} = {}) {
  if (!EXPORT_PROFILES.includes(profile)) {
    return { ok: false, code: 'ERR_UNKNOWN_EXPORT_PROFILE', violations: [{ kind: 'profile', detail: String(profile) }] };
  }

  const violations = [];
  const selectedNodes = [];
  const selectedClaims = [];

  for (const n of nodes || []) {
    if (!n) continue;
    if (profile === 'intra_group_policy') {
      if ((n.scopes || []).some((s) => s.startsWith('principal:') || s.startsWith('dm:'))) continue;
    } else if (profile === 'public_template') {
      if (!PUBLIC_TEMPLATE_ALLOWED_KINDS.has(n.kind)) continue;
      if (n.metadata?.shareableTemplate !== true) continue;
    }
    const textCheck = [n.canonicalName, ...(n.aliases || [])].join(' ');
    for (const v of scanTextForProfileLeaks(textCheck, profile)) {
      violations.push({ ...v, target: `node:${n.nodeId}` });
    }
    selectedNodes.push({
      nodeId: n.nodeId,
      kind: n.kind,
      canonicalName: n.canonicalName,
      aliases: [...(n.aliases || [])].sort(),
      scopes: profile === 'public_template' ? ['ws:template'] : [...(n.scopes || [])].sort(),
    });
  }

  const allowedNodeIds = new Set(selectedNodes.map((n) => n.nodeId));

  for (const c of claims || []) {
    if (!c || !c.isLive || c.status !== 'active') continue;
    if (profile === 'intra_group_policy') {
      if ((c.scopes || []).some((s) => s.startsWith('principal:') || s.startsWith('dm:'))) continue;
    } else if (profile === 'public_template') {
      if (!c.shareableTemplate) continue;
      if (!c.subjectNodeId || !allowedNodeIds.has(c.subjectNodeId)) continue;
    }
    const textCheck = `${c.statement || ''} ${c.valueCanonical || ''}`;
    for (const v of scanTextForProfileLeaks(textCheck, profile)) {
      violations.push({ ...v, target: `claim:${c.claimId}` });
    }
    selectedClaims.push({
      claimId: c.claimId,
      subjectNodeId: c.subjectNodeId,
      predicate: c.predicate,
      objectNodeId: c.objectNodeId || null,
      statement: c.statement,
      plane: c.plane,
      confidenceTier: c.confidenceTier,
      normClass: c.normClass,
      validFromMs: c.validFromMs,
      validToMs: c.validToMs ?? null,
      scopes: profile === 'public_template' ? ['ws:template'] : [...(c.scopes || [])].sort(),
    });
  }

  if (violations.length > 0) {
    return {
      ok: false,
      code: 'ERR_SCROLLPACK_LEAK_BLOCKED',
      profile,
      violations,
    };
  }

  selectedNodes.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  selectedClaims.sort((a, b) => a.claimId.localeCompare(b.claimId));

  const leafHashes = [
    ...selectedNodes.map((n) => sha256Hex(`node:${canonicalizeJcs(n)}`)),
    ...selectedClaims.map((c) => sha256Hex(`claim:${canonicalizeJcs(c)}`)),
  ];
  const merkleRoot = computeMerkleRoot(leafHashes);

  return {
    ok: true,
    pack: {
      schema: SCROLLPACK_SCHEMA,
      profile,
      workspaceId: profile === 'public_template' ? 'template' : String(workspaceId),
      exportedAtIso: String(exportedAtIso),
      merkleRoot,
      counts: {
        nodes: selectedNodes.length,
        claims: selectedClaims.length,
      },
      metadata: profile === 'public_template' ? {} : { ...metadata },
      nodes: selectedNodes,
      claims: selectedClaims,
    },
  };
}

/**
 * Verifies a `.scrollpack/1.1` bundle: schema version, Merkle root integrity, and profile leak-freeness.
 */
export function verifyScrollPack(pack) {
  if (!pack || typeof pack !== 'object') {
    return { ok: false, code: 'ERR_INVALID_PACK' };
  }
  if (pack.schema !== SCROLLPACK_SCHEMA) {
    return { ok: false, code: 'ERR_UNSUPPORTED_SCROLLPACK_SCHEMA' };
  }
  if (!EXPORT_PROFILES.includes(pack.profile)) {
    return { ok: false, code: 'ERR_UNKNOWN_EXPORT_PROFILE' };
  }
  const nodes = Array.isArray(pack.nodes) ? pack.nodes : [];
  const claims = Array.isArray(pack.claims) ? pack.claims : [];

  const leafHashes = [
    ...nodes.map((n) => sha256Hex(`node:${canonicalizeJcs(n)}`)),
    ...claims.map((c) => sha256Hex(`claim:${canonicalizeJcs(c)}`)),
  ];
  const expectedRoot = computeMerkleRoot(leafHashes);
  if (expectedRoot !== pack.merkleRoot) {
    return {
      ok: false,
      code: 'ERR_MERKLE_ROOT_MISMATCH',
      expectedRoot,
      actualRoot: pack.merkleRoot,
    };
  }

  const violations = [];
  for (const n of nodes) {
    if (pack.profile === 'public_template' && !PUBLIC_TEMPLATE_ALLOWED_KINDS.has(n.kind)) {
      violations.push({ kind: 'disallowed_kind', target: `node:${n.nodeId}`, detail: n.kind });
    }
    for (const v of scanTextForProfileLeaks([n.canonicalName, ...(n.aliases || [])].join(' '), pack.profile)) {
      violations.push({ ...v, target: `node:${n.nodeId}` });
    }
  }
  for (const c of claims) {
    for (const v of scanTextForProfileLeaks(c.statement, pack.profile)) {
      violations.push({ ...v, target: `claim:${c.claimId}` });
    }
  }
  if (violations.length > 0) {
    return { ok: false, code: 'ERR_SCROLLPACK_LEAK_BLOCKED', violations };
  }
  return { ok: true, merkleRoot: expectedRoot, counts: { nodes: nodes.length, claims: claims.length } };
}
