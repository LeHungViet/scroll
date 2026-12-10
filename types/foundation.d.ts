// SCROLL 2.33 -- foundation: trace ids (sec 18.5), one redaction module (sec 41.1),
// provider vendors for independent judges (sec 29.1).

/** A fresh trace id: `tr_` followed by 12 hex characters. */
export function newTraceId(): string;
/** The value when it is a usable trace id (1-128 chars of [A-Za-z0-9._:-]), otherwise null. */
export function normalizeTraceId(value: unknown): string | null;

export interface RedactionRule { re: RegExp; rep: string; }
export interface RedactionProfile { textRules: readonly RedactionRule[]; keyPattern: RegExp | null; }
/** The exact rule sets of the 2.32 redactors (chat telemetry, host telemetry, tickets). */
export const REDACTION_PROFILES: Readonly<{
  chat_telemetry: RedactionProfile;
  host_telemetry: RedactionProfile;
  ticket: RedactionProfile;
}>;
export interface Redactor { text(value: unknown): string; value<T = unknown>(value: T): T; }
export function createRedactor(opts?: {
  textRules?: readonly RedactionRule[];
  keyPattern?: RegExp | null;
  keyMarker?: string;
  maxDepth?: number;
  maxArray?: number;
}): Redactor;
/** Redact text with every rule SCROLL knows (secrets, contact details, home paths). */
export function redactText(text: unknown): string;
/** Deep-redact a JSON-like value; values under sensitive keys are masked whatever they hold. */
export function redactValue<T = unknown>(value: T): T;
/** What sensitive content remains; an empty array means clean. */
export function scanSensitive(input: unknown, opts?: { textRules?: readonly RedactionRule[]; keyPattern?: RegExp | null }): Array<{ rule: string; path: string }>;

/** Which company serves each built-in provider. */
export const PROVIDER_VENDORS: Readonly<Record<string, string>>;
/** Vendor of a provider object or name; a provider object's own `vendor` field wins. */
export function providerVendor(providerOrName: string | { name?: string; vendor?: string }): string;
