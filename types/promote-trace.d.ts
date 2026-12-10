// SCROLL 2.33 — promote a trace to an eval case (SPEC sec 79).
export declare const PROMOTED_CASE_SCHEMA: 'scroll-chat-eval-case/v1';
export interface PromotedEvalCase {
  schema: 'scroll-chat-eval-case/v1';
  id: string;
  status?: 'ungraded';
  fixture: { provenance: 'recorded'; source: { traceId: string; recordedAt: string | null; promotedAt: string; packVersion: string | null; outcomes: Array<{ verdict: string; score?: number }> } };
  turns: Array<{ text: string; checks: Array<{ op: string; value?: unknown; flags?: string }>; expectTools?: string[]; forbidTools?: string[] }>;
  observed: { reply: string | null; tools: string[]; steps?: number; denied?: number };
  todo?: string;
}
export declare function buildEvalCaseFromTrace(input: {
  traceId: string;
  transcriptRows?: Array<{ role: string; traceId?: string; content?: string; ts?: string }>;
  trajectory?: { steps?: object[] } | null;
  outcomes?: Array<{ verdict: string; score?: number }>;
  packVersion?: string | null;
  id?: string | null;
  forbiddenPatterns?: Array<string | RegExp>;
  canaryStrings?: string[];
  now?: () => Date;
  maxReplyChars?: number;
}): { ok: true; case: PromotedEvalCase } | { ok: false; error: string; rules?: string[]; hint?: string };
export declare function readTraceTranscript(stateDir: string, traceId: string, opts?: { maxFiles?: number }): { rows: object[]; files: number; ambiguous: boolean; truncated: boolean };
// Host: promoteTraceToEval(traceId, { actor, outDir?, id?, forbiddenPatterns?, canaryStrings? }) => { ok, file?, case?, error?, rules? }.
export declare function readTraceTranscripts(stateDir: string, traceIds: Set<string>, opts?: { maxFiles?: number }): Map<string, object[]>;
