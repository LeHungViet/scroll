// SCROLL 2.32 -- one-time deprecation warnings for names kept as aliases until the next minor.
// Zero runtime dependencies, no I/O beyond `process.emitWarning` when a Node process exists.
// Honors Node's `--no-deprecation` / `--throw-deprecation`; silence with SCROLL_NO_DEPRECATION=1.

const warned = new Set();

export const SCROLL_ALIAS_REMOVAL_VERSION = '2.34.0';

/** Emits `message` once per process for `code` (e.g. `SCROLL_DEP_OPS_TIER`). Returns true if emitted. */
export function warnDeprecatedOnce(code, message) {
  if (warned.has(code)) return false;
  warned.add(code);
  const proc = typeof globalThis.process === 'object' ? globalThis.process : null;
  if (!proc || proc.env?.SCROLL_NO_DEPRECATION === '1' || typeof proc.emitWarning !== 'function') return false;
  proc.emitWarning(`${message} (removed in ${SCROLL_ALIAS_REMOVAL_VERSION})`, { type: 'DeprecationWarning', code });
  return true;
}

/** Test helper: lists codes already warned in this process. */
export function listEmittedDeprecations() {
  return [...warned];
}
