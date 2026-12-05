// SCROLL 2.32 -- Strict RFC 8785 (JSON Canonicalization Scheme) + `sha256:` content hashing.
// Zero runtime dependencies, ZERO filesystem/network I/O, pure ASCII source (Node >= 20).
//
// One hashing rule for every SCROLL protocol that crosses a host boundary
// (`scroll-approval-proof/v1`, `scroll-task/v1`): canonicalize with RFC 8785, encode UTF-8,
// SHA-256, lowercase hex, prefix `sha256:`. Two hosts in two languages MUST produce the same bytes.
//
// Strict by design (I-JSON, RFC 7493): values a JSON document cannot carry are REJECTED instead of
// being coerced, so a host never signs or hashes something another host would read differently.
import crypto from 'node:crypto';

export const JCS_HASH_PREFIX = 'sha256:';
export const SHA256_REF_RE = /^sha256:[0-9a-f]{64}$/;
const MAX_DEPTH = 64;

export class CanonicalJsonError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CanonicalJsonError';
    this.code = code;
  }
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = str.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function serializeString(str) {
  if (hasLoneSurrogate(str)) {
    throw new CanonicalJsonError('ERR_JCS_LONE_SURROGATE', 'Strings must be well-formed Unicode (RFC 8785 / I-JSON).');
  }
  // ECMAScript JSON.stringify string escaping is exactly the RFC 8785 string serialization.
  return JSON.stringify(str);
}

function serializeNumber(num) {
  if (!Number.isFinite(num)) {
    throw new CanonicalJsonError('ERR_JCS_NON_FINITE_NUMBER', 'NaN and Infinity are not valid JSON numbers.');
  }
  // RFC 8785 section 3.2.2.3: ECMAScript Number.prototype.toString serialization; -0 becomes 0.
  return Object.is(num, -0) ? '0' : JSON.stringify(num);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serialize(value, depth, seen) {
  if (depth > MAX_DEPTH) {
    throw new CanonicalJsonError('ERR_JCS_TOO_DEEP', `Nesting exceeds ${MAX_DEPTH} levels.`);
  }
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') return serializeNumber(value);
  if (t === 'string') return serializeString(value);
  if (t !== 'object') {
    throw new CanonicalJsonError('ERR_JCS_UNSUPPORTED_TYPE', `Type "${t}" has no JSON representation.`);
  }
  if (seen.has(value)) {
    throw new CanonicalJsonError('ERR_JCS_CYCLE', 'Cyclic structures cannot be canonicalized.');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = [];
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) {
          throw new CanonicalJsonError('ERR_JCS_UNSUPPORTED_TYPE', 'Sparse arrays have no JSON representation.');
        }
        parts.push(serialize(value[i], depth + 1, seen));
      }
      return `[${parts.join(',')}]`;
    }
    if (!isPlainObject(value)) {
      throw new CanonicalJsonError('ERR_JCS_UNSUPPORTED_TYPE', 'Only plain objects, arrays and JSON primitives are allowed.');
    }
    // RFC 8785 section 3.2.3: sort property names by their UTF-16 code units.
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = [];
    for (const k of keys) {
      const v = value[k];
      if (v === undefined) {
        throw new CanonicalJsonError('ERR_JCS_UNSUPPORTED_TYPE', `Property "${k}" is undefined; omit it instead.`);
      }
      parts.push(`${serializeString(k)}:${serialize(v, depth + 1, seen)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/** RFC 8785 canonical JSON text of `value`. Throws `CanonicalJsonError` on non-JSON input. */
export function canonicalizeJcs(value) {
  return serialize(value, 0, new Set());
}

/** `sha256:<64 lowercase hex>` of the RFC 8785 canonical UTF-8 bytes of `value`. */
export function computeJcsHash(value) {
  const digest = crypto.createHash('sha256').update(canonicalizeJcs(value), 'utf8').digest('hex');
  return `${JCS_HASH_PREFIX}${digest}`;
}

export function isSha256Ref(value) {
  return typeof value === 'string' && SHA256_REF_RE.test(value);
}
