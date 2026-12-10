// SCROLL 2.33 — online evaluation and drift guard (SPEC sec 77).
export declare const ONLINE_EVAL_SCHEMA: 'scroll-online-eval/v1';
export declare const ONLINE_EVAL_SAMPLE_SCHEMA: 'scroll-online-eval-sample/v1';
export declare const DRIFT_ACTIONS: readonly ['alert_only', 'require_approval', 'auto_rollback'];
export type DriftAction = 'alert_only' | 'require_approval' | 'auto_rollback';

export interface OnlineEvalConfig {
  schema?: 'scroll-online-eval/v1';
  enabled?: boolean;
  sampleRate?: number;
  alwaysEvalOn?: Array<'delayed_outcome_fail' | 'policy_violation' | 'tool_error'>;
  trajectoryRules?: { maxToolCallsPerTurn?: number; maxIdenticalRetries?: number; forbidPiiInReply?: boolean };
  judge?: { crossVendor?: boolean; passScore?: number; rubric?: string; model?: string };
  driftGuard?: { rollingWindow?: number; minSamples?: number; maxDropFromBaseline?: number; action?: DriftAction; cooldownMs?: number };
  budget?: { maxJudgeCallsPerRun?: number };
}
export declare function normalizeOnlineEvalConfig(raw?: OnlineEvalConfig): { ok: true; config: Required<OnlineEvalConfig> } | { ok: false; error: string; rejected?: string[]; invalid?: string[]; allowed?: readonly string[]; min?: number };
export declare function isTraceSampled(traceId: string, rate: number): boolean;
export interface TrajectoryFinding { rule: string; detail?: string }
export declare function checkTrajectory(traj: { steps?: object[] }, rules?: OnlineEvalConfig['trajectoryRules'], opts?: { replies?: string[] }): { verdict: 'pass' | 'fail'; findings: TrajectoryFinding[] };
export declare function mandatoryReasons(traj: { steps?: object[] }, alwaysEvalOn?: string[]): string[];
export interface JudgeResult { verdict: 'pass' | 'fail' | 'ungraded'; score?: number; reason?: string; judgeVendor?: string; usage?: object | null }
export declare function judgeTrajectory(traj: { steps?: object[] }, opts: { judgeProvider: object | null; gradedProvider?: object | null; crossVendor?: boolean; passScore?: number; rubric?: string | null; model?: string | null; request?: string | null; reply?: string | null; maxTextChars?: number }): Promise<JudgeResult>;
export declare function scoreSample(check: { verdict: 'pass' | 'fail' }, judge: JudgeResult | null): { verdict: 'pass' | 'fail' | 'ungraded'; score: number | null };
export interface DriftResult {
  status: 'insufficient' | 'no_baseline' | 'ok' | 'drift';
  mean?: number; baseline?: number; baselineSource?: string | null; drop?: number; samples: number; needed?: number; ungradedInWindow: number;
  cause?: { kind: 'pack'; packVersion: string; mean: number } | { kind: 'learning_batch'; lessonsVersion: string; mean: number } | { kind: 'unknown'; note?: string };
  cooldown?: boolean;
}
export declare function detectDrift(samples: Array<{ verdict: string; score: number | null; packVersion?: string | null; lessonsVersion?: string | null }>, baseline: { score: number; source?: string; packVersion?: string | null; lessonsVersion?: string | null } | null, cfg?: OnlineEvalConfig['driftGuard']): DriftResult;
export declare function createOnlineEvalStore(opts: { filePath: string }): {
  addSample(sample: object): object; addDecision(decision: object): object; samples(): object[]; decisions(): object[]; hasKey(key: string): boolean; keys(): Set<string>; filePath: string;
};
// Host additions: runOnlineEval({ judge?, maxTraces? }), approveDriftAction(decisionId, { actor }), dismissDriftDecision(decisionId, { actor, reason? }),
// setOnlineEvalBaseline({ score, actor, note? }), getOnlineEvalStatus(), rollbackPackTo({ packId?, version, reason?, actor? }),
// releasePackQuarantine({ packId?, version, actor, reason? }). Workspace: rollbackPackTo, releaseQuarantine.
export declare function contentText(content: unknown): string;
