#!/usr/bin/env node
// Generates `vectors/scroll-approval-proof-v1.json` deterministically (Ed25519 signatures are
// deterministic, every timestamp is fixed). Run with `--write` to refresh the committed file;
// without it, prints the JSON so tests can assert the committed file has not drifted.
//
// The seeds below are PUBLIC TEST KEYS. They exist only so every host can reproduce the vectors.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVAL_PROOF_SCHEMA,
  approvalProofSigningInput,
  exportApprovalPublicKeyX,
  importApprovalPrivateKey,
  signApprovalProof,
} from '../../lib/approval-proof.js';
import { canonicalizeJcs, computeJcsHash } from '../../lib/canonical-json.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const VECTORS_PATH = path.join(HERE, '..', '..', 'vectors', 'scroll-approval-proof-v1.json');

function testSeed(label) {
  return crypto.createHash('sha256').update(`scroll-approval-proof/v1 public test key: ${label}`).digest().toString('base64url');
}

export function buildApprovalProofVectors() {
  const seeds = { issuer: testSeed('issuer'), rogue: testSeed('rogue') };
  const keys = Object.entries(seeds).map(([name, seed]) => ({
    name,
    seed,
    publicKeyX: exportApprovalPublicKeyX(importApprovalPrivateKey({ seed })),
  }));
  const sign = (fields, keyName = 'issuer') => signApprovalProof(fields, { privateKey: { seed: seeds[keyName] } });

  const NOW = 1_780_000_000_000;
  const HOUR = 60 * 60 * 1000;
  const ticketContent = { ticketId: 'TK-1001', action: 'publish_price_list', payload: { list: 'spring', items: 42 } };
  const command = { tool: 'update_record', args: { recordId: 'rec-77', field: 'status', value: 'published' } };
  const contentHash = computeJcsHash(ticketContent);
  const commandHash = computeJcsHash(command);

  const fields = {
    kid: 'key-2026-01',
    issuer: 'approvals.example',
    proofId: 'apf-0001',
    tenantId: 'tenant-a',
    action: 'publish_price_list',
    operationId: 'op-5501',
    recordVersion: '7',
    policyVersion: 'policy-3',
    contentHash,
    commandHash,
    levels: [
      { level: 1, role: 'manager', approverId: 'person-m1', decidedAtMs: NOW - 2 * HOUR },
      { level: 2, role: 'owner', approverId: 'person-o1', decidedAtMs: NOW - HOUR },
    ],
    audience: ['ops.example', 'relay.example'],
    issuedAtMs: NOW - HOUR,
    expiresAtMs: NOW + 23 * HOUR,
  };

  const valid = sign(fields);
  const cases = [];
  const add = (name, description, proof, expected, context = undefined) => {
    cases.push({ name, description, proof, ...(context ? { context } : {}), expected });
  };

  add('valid_two_levels', 'Authentic, in scope, in time, bound to the ticket.', valid, { ok: true, code: 'PROOF_VALID' });
  add('expired', 'Signed correctly but the relying party clock is past expiresAtMs.',
    sign({ ...fields, proofId: 'apf-0002', issuedAtMs: NOW - 30 * HOUR, expiresAtMs: NOW - 6 * HOUR }),
    { ok: false, code: 'ERR_PROOF_EXPIRED' });
  add('swapped_payload', 'contentHash replaced after signing; the signature no longer matches.',
    { ...valid, contentHash: computeJcsHash({ ...ticketContent, payload: { list: 'spring', items: 1 } }) },
    { ok: false, code: 'ERR_PROOF_SIGNATURE_INVALID' });
  add('swapped_payload_resigned', 'A genuine proof for different content presented for this ticket.',
    sign({ ...fields, proofId: 'apf-0003', contentHash: computeJcsHash({ ...ticketContent, ticketId: 'TK-9999' }) }),
    { ok: false, code: 'ERR_PROOF_CONTENT_HASH_MISMATCH' });
  add('swapped_command', 'A genuine proof whose command differs from the command about to run.',
    sign({ ...fields, proofId: 'apf-0004', commandHash: computeJcsHash({ ...command, args: { ...command.args, value: 'deleted' } }) }),
    { ok: false, code: 'ERR_PROOF_COMMAND_HASH_MISMATCH' });
  add('replay', 'The relying party already consumed this proofId.', valid,
    { ok: false, code: 'ERR_PROOF_REPLAYED' }, { seenProofIds: ['apf-0001'] });
  add('l3_locked', 'The action is hard-locked at the relying party; no external proof can satisfy it.', valid,
    { ok: false, code: 'ERR_PROOF_L3_LOCKED' }, { policy: { hardLockedActions: ['publish_price_list'] } });
  add('untrusted_signer_same_kid', 'Signed by a different key that claims the trusted kid.',
    sign({ ...fields, proofId: 'apf-0005' }, 'rogue'),
    { ok: false, code: 'ERR_PROOF_SIGNATURE_INVALID' });
  add('unknown_kid', 'No trusted key for this kid.', sign({ ...fields, proofId: 'apf-0006', kid: 'key-unknown' }),
    { ok: false, code: 'ERR_PROOF_KEY_UNTRUSTED' });
  add('wrong_audience', 'The relying party is not in the audience list.', valid,
    { ok: false, code: 'ERR_PROOF_AUDIENCE_MISMATCH' }, { policy: { audience: 'other.example' } });
  add('wrong_tenant', 'Proof issued for another tenant.', sign({ ...fields, proofId: 'apf-0007', tenantId: 'tenant-b' }),
    { ok: false, code: 'ERR_PROOF_TENANT_MISMATCH' });
  add('not_yet_valid', 'issuedAtMs is beyond the allowed clock skew.',
    sign({ ...fields, proofId: 'apf-0008', issuedAtMs: NOW + HOUR, expiresAtMs: NOW + 2 * HOUR }),
    { ok: false, code: 'ERR_PROOF_NOT_YET_VALID' });
  add('insufficient_levels', 'Policy requires two approval levels; the proof has one.',
    sign({ ...fields, proofId: 'apf-0009', levels: [fields.levels[0]] }),
    { ok: false, code: 'ERR_PROOF_INSUFFICIENT_LEVELS' });
  add('policy_version_rejected', 'Decided under a policy version the relying party no longer accepts.',
    sign({ ...fields, proofId: 'apf-0010', policyVersion: 'policy-1' }),
    { ok: false, code: 'ERR_PROOF_POLICY_VERSION_REJECTED' });
  add('record_changed', 'The record version moved since the decision.', valid,
    { ok: false, code: 'ERR_PROOF_RECORD_VERSION_MISMATCH' }, { expect: { recordVersion: '8' } });
  add('unknown_field', 'Carries a field the verifier does not understand.', { ...valid, executeNow: true },
    { ok: false, code: 'ERR_PROOF_UNKNOWN_FIELD' });
  add('alg_none', 'Algorithm substitution is refused.', { ...valid, alg: 'none' },
    { ok: false, code: 'ERR_PROOF_ALG_UNSUPPORTED' });

  const jcsInputs = [
    ['key_order_utf16', { b: 1, a: 2, '\u03a9': 3, A: 4, '\ud83d\ude00': 5, '\u20ac': 6 }],
    ['numbers', { int: 1, neg: -0, small: 0.000001, tiny: 1e-7, big: 1e21, frac: 0.1, exp: 123e-20 }],
    ['escapes', { s: 'line\nbreak "quote" \\ tab\t \u0001 \u2028' }],
    ['nested', { z: [3, { y: true, x: null }], a: { c: 'C', b: [] } }],
  ];
  const jcs = jcsInputs.map(([name, input]) => ({ name, input, canonical: canonicalizeJcs(input), hash: computeJcsHash(input) }));

  return {
    schema: `${APPROVAL_PROOF_SCHEMA}+vectors`,
    note: 'Public TEST keys only. Every SCROLL host must reproduce each expected code exactly.',
    hashRule: 'sha256: + lowercase hex of SHA-256 over the RFC 8785 canonical UTF-8 bytes',
    signingRule: 'Ed25519 over UTF-8 bytes of the signingPrefix followed by RFC 8785 JSON of the proof without "sig"; sig is base64url without padding',
    signingPrefix: `${APPROVAL_PROOF_SCHEMA}\n`,
    keys,
    defaults: {
      nowMs: NOW,
      trustedKeys: [{ kid: 'key-2026-01', issuer: 'approvals.example', key: 'issuer' }],
      seenProofIds: [],
      policy: { audience: 'ops.example', minLevels: 2, acceptedPolicyVersions: ['policy-2', 'policy-3'], clockSkewMs: 60000 },
      expect: { tenantId: 'tenant-a', action: 'publish_price_list', contentHash, commandHash, operationId: 'op-5501', recordVersion: '7' },
    },
    reference: {
      ticketContent,
      command,
      validSigningInput: approvalProofSigningInput(valid).toString('utf8'),
    },
    jcs,
    cases,
  };
}

export function renderApprovalProofVectors() {
  return `${JSON.stringify(buildApprovalProofVectors(), null, 2)}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = renderApprovalProofVectors();
  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.dirname(VECTORS_PATH), { recursive: true });
    fs.writeFileSync(VECTORS_PATH, text);
    console.log(`wrote ${path.relative(process.cwd(), VECTORS_PATH)}`);
  } else {
    process.stdout.write(text);
  }
}
