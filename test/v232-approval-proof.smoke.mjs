// SCROLL 2.32 -- SC1 `scroll-approval-proof/v1`: RFC 8785 hashing, pure verifier, shared vectors,
// Ops ledger "satisfied by external proof" on the same receipt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as edge from '../lib/edge/index.js';
import * as root from '../index.js';
import {
  canonicalizeJcs,
  computeJcsHash,
  CanonicalJsonError,
} from '../lib/canonical-json.js';
import {
  APPROVAL_PROOF_CODES,
  signApprovalProof,
  verifyApprovalProof,
  runApprovalProofVectors,
  importApprovalPrivateKey,
  exportApprovalPublicKeyX,
} from '../lib/approval-proof.js';
import {
  buildOpsReceipt,
  evaluateOpsPreflight,
  normalizeOpsCartridge,
  satisfyOpsApprovalWithProof,
  OPS_APPROVAL_SATISFIED_BY_PROOF,
} from '../lib/ops-agent.js';
import { renderApprovalProofVectors, VECTORS_PATH } from './vectors/gen-approval-proof-v1.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const VECTORS = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));
const ISSUER_SEED = VECTORS.keys.find((k) => k.name === 'issuer').seed;
const ISSUER_X = VECTORS.keys.find((k) => k.name === 'issuer').publicKeyX;

test('v2.32 SC1: shared vectors pass on Node and the committed file matches the deterministic generator', () => {
  const report = runApprovalProofVectors(VECTORS, { hash: computeJcsHash });
  const bad = report.results.filter((r) => !r.ok);
  assert.deepEqual(bad, [], `vector failures: ${JSON.stringify(bad)}`);
  assert.ok(report.passed >= 21, 'expected >= 21 shared vectors');
  for (const name of ['expired', 'swapped_payload', 'replay', 'l3_locked']) {
    assert.ok(VECTORS.cases.some((c) => c.name === name), `required vector "${name}" missing`);
  }
  assert.equal(fs.readFileSync(VECTORS_PATH, 'utf8'), renderApprovalProofVectors(), 'vectors file drifted from generator');
  assert.ok(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).files.includes('vectors'), 'vectors must ship in the package');
});

test('v2.32 SC1: RFC 8785 canonicalization is strict and order-independent', () => {
  assert.equal(canonicalizeJcs({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(computeJcsHash({ a: 1, b: 2 }), computeJcsHash({ b: 2, a: 1 }));
  assert.match(computeJcsHash({}), /^sha256:[0-9a-f]{64}$/);
  // UTF-16 code-unit ordering (U+20AC sorts before a surrogate pair).
  assert.equal(canonicalizeJcs({ '\ud83d\ude00': 1, '\u20ac': 2 }), '{"\u20ac":2,"\ud83d\ude00":1}');
  for (const bad of [{ x: NaN }, { x: Infinity }, { x: undefined }, { x: 1n }, { x: new Date(0) }, { x: '\ud800' }, [1, , 3]]) {
    assert.throws(() => canonicalizeJcs(bad), CanonicalJsonError, `must reject ${String(bad?.x ?? bad)}`);
  }
  const cyc = {};
  cyc.self = cyc;
  assert.throws(() => canonicalizeJcs(cyc), (e) => e.code === 'ERR_JCS_CYCLE');
});

function ctx(overrides = {}) {
  const d = VECTORS.defaults;
  return {
    trustedKeys: [{ kid: 'key-2026-01', issuer: 'approvals.example', publicKey: ISSUER_X }],
    nowMs: d.nowMs,
    policy: { ...d.policy },
    expect: { ...d.expect },
    replay: { seenProofIds: [] },
    ...overrides,
  };
}

test('v2.32 SC1: verifier is fail-closed on missing caller context and never returns an execution key', () => {
  const valid = VECTORS.cases.find((c) => c.name === 'valid_two_levels').proof;
  const ok = verifyApprovalProof(valid, ctx());
  assert.equal(ok.ok, true);
  assert.equal(ok.satisfiesApproval, true);
  assert.equal(ok.isExecutionKey, false);
  assert.deepEqual([...ok.approvers], ['person-m1', 'person-o1']);

  for (const [label, patch] of [
    ['no clock', { nowMs: undefined }],
    ['no audience', { policy: { minLevels: 1 } }],
    ['no replay guard', { replay: undefined }],
    ['no trust keys', { trustedKeys: [] }],
    ['no command hash', { expect: { ...VECTORS.defaults.expect, commandHash: undefined } }],
  ]) {
    const r = verifyApprovalProof(valid, ctx(patch));
    assert.equal(r.ok, false, label);
    assert.equal(r.code, APPROVAL_PROOF_CODES.VERIFIER_MISCONFIGURED, label);
  }
  assert.equal(verifyApprovalProof(valid, ctx({ nowMs: valid.expiresAtMs })).code, APPROVAL_PROOF_CODES.EXPIRED, 'expiry boundary is exclusive');
  assert.equal(verifyApprovalProof(valid, ctx({ nowMs: valid.expiresAtMs - 1 })).ok, true);
  const isReplay = verifyApprovalProof(valid, ctx({ replay: { isReplay: (id) => id === 'apf-0001' } }));
  assert.equal(isReplay.code, APPROVAL_PROOF_CODES.REPLAYED);
  const tenantPinned = verifyApprovalProof(valid, ctx({
    trustedKeys: [{ kid: 'key-2026-01', issuer: 'approvals.example', publicKey: ISSUER_X, tenants: ['tenant-z'] }],
  }));
  assert.equal(tenantPinned.code, APPROVAL_PROOF_CODES.KEY_UNTRUSTED);
  const ttl = verifyApprovalProof(valid, ctx({ policy: { ...VECTORS.defaults.policy, maxTtlMs: 60 * 60 * 1000 } }));
  assert.equal(ttl.code, APPROVAL_PROOF_CODES.TTL_TOO_LONG);
  const roles = verifyApprovalProof(valid, ctx({ policy: { ...VECTORS.defaults.policy, requiredRoles: ['finance'] } }));
  assert.equal(roles.code, APPROVAL_PROOF_CODES.REQUIRED_ROLE_MISSING);
  const locked = verifyApprovalProof(valid, ctx({ policy: { ...VECTORS.defaults.policy, hardLocked: true } }));
  assert.equal(locked.code, APPROVAL_PROOF_CODES.L3_LOCKED);
});

test('v2.32 SC1: signing is deterministic Ed25519 and rejects malformed fields', () => {
  const fieldsOf = (p) => { const { v, alg, sig, ...rest } = p; return rest; };
  const valid = VECTORS.cases.find((c) => c.name === 'valid_two_levels').proof;
  const again = signApprovalProof(fieldsOf(valid), { privateKey: { seed: ISSUER_SEED } });
  assert.equal(again.sig, valid.sig, 'Ed25519 must be deterministic across hosts');
  assert.equal(exportApprovalPublicKeyX(importApprovalPrivateKey({ seed: ISSUER_SEED })), ISSUER_X);
  assert.throws(() => signApprovalProof({ ...fieldsOf(valid), contentHash: 'md5:abc' }, { privateKey: { seed: ISSUER_SEED } }), /ERR_PROOF_MALFORMED/);
  assert.throws(() => signApprovalProof({ ...fieldsOf(valid), extra: 1 }, { privateKey: { seed: ISSUER_SEED } }), /ERR_PROOF_UNKNOWN_FIELD/);
  const dupApprover = { ...fieldsOf(valid), levels: [valid.levels[0], { ...valid.levels[1], approverId: valid.levels[0].approverId }] };
  assert.throws(() => signApprovalProof(dupApprover, { privateKey: { seed: ISSUER_SEED } }), /ERR_PROOF_MALFORMED/);
});

function pendingOpsReceipt() {
  const cartridge = normalizeOpsCartridge({
    appId: 'catalog',
    appName: 'Catalog',
    baseUrl: 'https://catalog.example.com',
    safety: { l2Actions: ['publish_price_list'], requiredGroundFields: ['workspace_id'] },
  });
  const payload = { workspace_id: 'ws-1', list: 'spring', items: 42 };
  const preflight = evaluateOpsPreflight({
    cartridge,
    action: 'publish_price_list',
    riskLevel: 'L2_commit',
    payload,
    context: { tenantId: 'tenant-a' },
  });
  assert.equal(preflight.approvalRequired, true);
  const receipt = buildOpsReceipt({ opId: 'op-5501', cartridge, preflight, executionTier: 'mcp', now: new Date(VECTORS.defaults.nowMs) });
  assert.equal(receipt.approval.status, 'pending');
  return { receipt, payload };
}

function proofForReceipt(receipt, overrides = {}) {
  const v = VECTORS.cases.find((c) => c.name === 'valid_two_levels').proof;
  const { v: _v, alg: _a, sig: _s, ...fields } = v;
  return signApprovalProof({
    ...fields,
    proofId: 'apf-ops-1',
    tenantId: 'tenant-a',
    action: receipt.action,
    operationId: receipt.opId,
    contentHash: receipt.bundleHash,
    commandHash: VECTORS.defaults.expect.commandHash,
    ...overrides,
  }, { privateKey: { seed: ISSUER_SEED } });
}

test('v2.32 SC1: Ops ledger records "satisfied by external proof" on the same receipt (no second ticket)', () => {
  const { receipt } = pendingOpsReceipt();
  const proof = proofForReceipt(receipt);
  const common = {
    commandHash: VECTORS.defaults.expect.commandHash,
    trustedKeys: [{ kid: 'key-2026-01', issuer: 'approvals.example', publicKey: ISSUER_X }],
    nowMs: VECTORS.defaults.nowMs,
    policy: { audience: 'ops.example', minLevels: 2 },
    replay: { seenProofIds: [] },
  };
  const res = satisfyOpsApprovalWithProof({ receipt, proof, ...common });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.code, 'APPROVAL_SATISFIED_BY_EXTERNAL_PROOF');
  assert.equal(res.receipt.opId, receipt.opId, 'same receipt, not a second ticket');
  assert.equal(res.receipt.bundleHash, receipt.bundleHash);
  assert.equal(res.receipt.approval.status, OPS_APPROVAL_SATISFIED_BY_PROOF);
  assert.equal(res.receipt.approval.externalProof.proofId, 'apf-ops-1');
  assert.equal(res.receipt.approval.approvedBy, 'person-m1,person-o1');
  assert.equal(receipt.approval.status, 'pending', 'input receipt is not mutated');

  const again = satisfyOpsApprovalWithProof({ receipt: res.receipt, proof, ...common });
  assert.equal(again.ok, true);
  assert.equal(again.idempotent, true);
  const other = satisfyOpsApprovalWithProof({ receipt: res.receipt, proof: proofForReceipt(receipt, { proofId: 'apf-ops-2' }), ...common });
  assert.equal(other.code, 'ERR_OPS_APPROVAL_ALREADY_SATISFIED');

  const swapped = satisfyOpsApprovalWithProof({ receipt, proof: proofForReceipt(receipt, { contentHash: computeJcsHash({ other: true }) }), ...common });
  assert.equal(swapped.ok, false);
  assert.equal(swapped.code, APPROVAL_PROOF_CODES.CONTENT_HASH_MISMATCH);
  assert.equal(swapped.receipt.approval.status, 'pending');

  const wrongCmd = satisfyOpsApprovalWithProof({ receipt, proof, ...common, commandHash: computeJcsHash({ tool: 'delete' }) });
  assert.equal(wrongCmd.code, APPROVAL_PROOF_CODES.COMMAND_HASH_MISMATCH);

  const otherOp = satisfyOpsApprovalWithProof({ receipt, proof: proofForReceipt(receipt, { operationId: 'op-9999' }), ...common });
  assert.equal(otherOp.code, APPROVAL_PROOF_CODES.OPERATION_MISMATCH);

  const replayed = satisfyOpsApprovalWithProof({ receipt, proof, ...common, replay: { seenProofIds: ['apf-ops-1'] } });
  assert.equal(replayed.code, APPROVAL_PROOF_CODES.REPLAYED);
});

test('v2.32 SC1: L3 hard-locked Ops receipts are never satisfied by an external proof', () => {
  const cartridge = normalizeOpsCartridge({
    appId: 'catalog', appName: 'Catalog', baseUrl: 'https://catalog.example.com',
    safety: { hardLockedL3Actions: ['delete_workspace'] },
  });
  const preflight = evaluateOpsPreflight({ cartridge, action: 'delete_workspace', payload: { workspace_id: 'ws-1' }, context: { tenantId: 'tenant-a' } });
  const receipt = buildOpsReceipt({ opId: 'op-l3', cartridge, preflight });
  assert.equal(receipt.approval.status, 'hard_locked');
  const res = satisfyOpsApprovalWithProof({
    receipt,
    proof: proofForReceipt(receipt),
    commandHash: VECTORS.defaults.expect.commandHash,
    trustedKeys: [{ kid: 'key-2026-01', issuer: 'approvals.example', publicKey: ISSUER_X }],
    nowMs: VECTORS.defaults.nowMs,
    policy: { audience: 'ops.example' },
    replay: { seenProofIds: [] },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, APPROVAL_PROOF_CODES.L3_LOCKED);
  assert.equal(res.receipt.approval.status, 'hard_locked');
});

test('v2.32 SC1: edge and root re-export the approval-proof kernel', () => {
  for (const name of ['canonicalizeJcs', 'computeJcsHash', 'verifyApprovalProof', 'signApprovalProof', 'runApprovalProofVectors', 'APPROVAL_PROOF_SCHEMA']) {
    assert.ok(name in edge, `edge missing ${name}`);
    assert.ok(name in root, `root missing ${name}`);
  }
  assert.equal(typeof root.satisfyOpsApprovalWithProof, 'function');
  const src = fs.readFileSync(path.join(REPO, 'lib', 'approval-proof.js'), 'utf8');
  assert.ok(!/from ['"]node:(fs|net|http|https|dns|child_process)['"]/.test(src), 'verifier must stay I/O-free');
  assert.ok(!/Date\.now\(\)/.test(src), 'verifier must not read the clock; the caller supplies nowMs');
});
