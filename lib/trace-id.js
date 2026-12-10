// SCROLL 2.33 — one correlation id per turn (§18.5).
//
// A host turn, the chat session it runs, every tool call, audit row and event it writes, a
// durable job it escalates to, and any outcome recorded about it later all carry the same
// `traceId`. Hosts may pass their own (for example a request id from their gateway); anything
// that is not a short, printable token is replaced by a fresh id, never trusted as-is.
import crypto from 'node:crypto';

const TRACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** A fresh trace id: `tr_` + 12 hex characters (the 2.32 format). */
export function newTraceId() {
  return `tr_${crypto.randomBytes(6).toString('hex')}`;
}

/** Return `value` when it is a usable trace id (1–128 chars of [A-Za-z0-9._:-]), else null. */
export function normalizeTraceId(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return TRACE_ID_RE.test(v) ? v : null;
}
