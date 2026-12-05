// SCROLL 2.32 -- RFC 8785 canonical JSON + `scroll-approval-proof/v1` (SPEC sec 72).
import type { KeyObject } from 'node:crypto';

export const JCS_HASH_PREFIX: 'sha256:';
export const SHA256_REF_RE: RegExp;
export class CanonicalJsonError extends Error {
  code:
    | 'ERR_JCS_LONE_SURROGATE'
    | 'ERR_JCS_NON_FINITE_NUMBER'
    | 'ERR_JCS_UNSUPPORTED_TYPE'
    | 'ERR_JCS_CYCLE'
    | 'ERR_JCS_TOO_DEEP';
}
export function canonicalizeJcs(value: unknown): string;
export function computeJcsHash(value: unknown): `sha256:${string}`;
export function isSha256Ref(value: unknown): boolean;

export const APPROVAL_PROOF_SCHEMA: 'scroll-approval-proof/v1';
export const APPROVAL_PROOF_ALG: 'Ed25519';
export const APPROVAL_PROOF_SIGNING_PREFIX: string;
export const APPROVAL_PROOF_DEFAULT_MAX_TTL_MS: number;
export const APPROVAL_PROOF_DEFAULT_CLOCK_SKEW_MS: number;
export const APPROVAL_PROOF_MAX_CLOCK_SKEW_MS: number;
export const APPROVAL_PROOF_FIELDS: readonly string[];
export const APPROVAL_PROOF_LEVEL_FIELDS: readonly string[];

export type ApprovalProofCode =
  | 'PROOF_VALID'
  | 'ERR_PROOF_VERIFIER_MISCONFIGURED'
  | 'ERR_PROOF_MALFORMED'
  | 'ERR_PROOF_UNKNOWN_FIELD'
  | 'ERR_PROOF_SCHEMA_UNSUPPORTED'
  | 'ERR_PROOF_ALG_UNSUPPORTED'
  | 'ERR_PROOF_KEY_UNTRUSTED'
  | 'ERR_PROOF_SIGNATURE_INVALID'
  | 'ERR_PROOF_TENANT_MISMATCH'
  | 'ERR_PROOF_AUDIENCE_MISMATCH'
  | 'ERR_PROOF_NOT_YET_VALID'
  | 'ERR_PROOF_EXPIRED'
  | 'ERR_PROOF_TTL_TOO_LONG'
  | 'ERR_PROOF_POLICY_VERSION_REJECTED'
  | 'ERR_PROOF_INSUFFICIENT_LEVELS'
  | 'ERR_PROOF_REQUIRED_ROLE_MISSING'
  | 'ERR_PROOF_L3_LOCKED'
  | 'ERR_PROOF_ACTION_MISMATCH'
  | 'ERR_PROOF_CONTENT_HASH_MISMATCH'
  | 'ERR_PROOF_COMMAND_HASH_MISMATCH'
  | 'ERR_PROOF_OPERATION_MISMATCH'
  | 'ERR_PROOF_RECORD_VERSION_MISMATCH'
  | 'ERR_PROOF_REPLAYED';
export const APPROVAL_PROOF_CODES: Readonly<Record<string, ApprovalProofCode>>;

export interface ApprovalLevel {
  level: number;
  role: string;
  approverId: string;
  decidedAtMs: number;
}

export interface ApprovalProof {
  v: 'scroll-approval-proof/v1';
  alg: 'Ed25519';
  kid: string;
  issuer: string;
  proofId: string;
  tenantId: string;
  action: string;
  operationId: string;
  recordVersion: string;
  policyVersion: string;
  contentHash: string;
  commandHash: string;
  levels: ApprovalLevel[];
  audience: string[];
  issuedAtMs: number;
  expiresAtMs: number;
  sig: string;
}

export type Ed25519KeyInput = KeyObject | string | { kty: 'OKP'; crv: 'Ed25519'; x: string; d?: string } | { seed: string };

export interface TrustedApprovalKey {
  kid: string;
  issuer: string;
  publicKey: Ed25519KeyInput;
  tenants?: string[];
  notBeforeMs?: number;
  notAfterMs?: number;
}

export interface ApprovalProofPolicy {
  audience: string;
  acceptedPolicyVersions?: string[];
  minLevels?: number;
  requiredRoles?: string[];
  hardLocked?: boolean;
  hardLockedActions?: string[];
  maxTtlMs?: number;
  clockSkewMs?: number;
}

export interface ApprovalProofExpectation {
  tenantId: string;
  action: string;
  contentHash: string;
  commandHash: string;
  operationId?: string;
  recordVersion?: string | number;
}

export interface ApprovalProofVerification {
  ok: boolean;
  code: ApprovalProofCode;
  reason: string;
  proofId?: string;
  issuer?: string;
  kid?: string;
  approvers?: readonly string[];
  levels?: readonly ApprovalLevel[];
  decidedAtMs?: number;
  expiresAtMs?: number;
  satisfiesApproval?: true;
  isExecutionKey?: false;
  fields?: string[];
  rejected?: string[];
  missingRoles?: string[];
}

export function canonicalApprovalAction(value: unknown): string;
export function validateApprovalProofShape(proof: unknown, opts?: { requireSignature?: boolean }): { ok: boolean; code?: ApprovalProofCode; reason?: string; fields?: string[]; rejected?: string[] };
export function approvalProofSigningInput(proof: Record<string, unknown>): Buffer;
export function importApprovalPublicKey(input: Ed25519KeyInput): KeyObject;
export function importApprovalPrivateKey(input: Ed25519KeyInput): KeyObject;
export function exportApprovalPublicKeyX(key: Ed25519KeyInput): string;
export function signApprovalProof(fields: Omit<ApprovalProof, 'v' | 'alg' | 'sig'>, opts: { privateKey: Ed25519KeyInput }): Readonly<ApprovalProof>;
export function verifyApprovalProof(proof: unknown, ctx: {
  trustedKeys: TrustedApprovalKey[];
  nowMs: number;
  policy: ApprovalProofPolicy;
  expect: ApprovalProofExpectation;
  replay: { seenProofIds?: string[] | Set<string>; isReplay?: (proofId: string) => boolean };
}): Readonly<ApprovalProofVerification>;
export function runApprovalProofVectors(vectors: unknown, opts?: {
  verify?: typeof verifyApprovalProof;
  canonicalize?: (value: unknown) => string;
  hash?: ((value: unknown) => string) | null;
}): { ok: boolean; passed: number; failed: number; results: Array<{ name: string; ok: boolean; expected?: string; got?: string }> };
