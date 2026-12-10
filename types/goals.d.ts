// SCROLL 2.33 -- persistent goals (sec 80).

export const GOAL_SCHEMA: 'scroll-goal/v1';
export const GOAL_OBSERVATION_SCHEMA: 'scroll-goal-observation/v1';
export const GOAL_STATUSES: readonly ['active', 'paused', 'achieved', 'retired'];
export const GOAL_PROGRESS: readonly ['on_track', 'behind', 'at_risk', 'achieved', 'stale', 'no_data'];
export const GOAL_OBSERVATION_SOURCES: readonly ['system_verified', 'human', 'agent_reported'];
export const GOAL_COUNTED_SOURCES_DEFAULT: readonly ['system_verified', 'human'];
export interface GoalDefinition {
  goalId: string;
  statement: string;
  metric: { key: string; unit?: string; direction: 'up' | 'down' | 'band'; target?: number; baseline?: number; band?: [number, number] };
  by?: string;
  review?: { everyMs?: number; cron?: string; timezone?: string };
  budget?: { maxUsdPerDay?: number; maxInitiativesPerDay?: number };
  owner?: { principalId: string };
  status?: 'active' | 'paused' | 'achieved' | 'retired';
  countsTowardAchieved?: Array<'system_verified' | 'human'>;
  staleAfterMs?: number;
  initiatives?: boolean;
}
export interface GoalObservation { schema: 'scroll-goal-observation/v1'; observationId: string; goalId: string; value: number; observedAt: string; source: 'system_verified' | 'human' | 'agent_reported'; counted: boolean; ref?: string; idempotencyKey?: string; recordedAt: string; }
export interface GoalEvaluation { goalId: string; metric: string; status: 'on_track' | 'behind' | 'at_risk' | 'achieved' | 'stale' | 'no_data'; latest: number | null; latestAt?: string; agentReportedLatest: number | null; observationsCounted: number; gap?: number; trendPerDay?: number | null; projectedAtDeadline?: number; reason: string; }
export function normalizeGoal(raw: unknown): { ok: true; goal: Required<Pick<GoalDefinition, 'goalId' | 'statement' | 'metric'>> & GoalDefinition } | { ok: false; error: string; [k: string]: unknown };
export function evaluateGoalProgress(goal: GoalDefinition, observations: Array<Partial<GoalObservation>>, nowMs?: number): GoalEvaluation;
export function createGoalStore(opts?: { dir?: string | null; now?: () => Date }): {
  defineGoal(goal: GoalDefinition, opts?: { actor?: string | null; source?: string }): { ok: boolean; [k: string]: unknown };
  setGoalStatus(goalId: string, status: string, opts?: { actor?: string | null }): { ok: boolean; [k: string]: unknown };
  getGoal(goalId: string): (GoalDefinition & { definedAt: string; updatedAt: string; source: string }) | null;
  listGoals(filter?: { status?: string | null }): GoalDefinition[];
  recordObservation(o: { goalId: string; value: number; observedAt?: string | null; source: 'system_verified' | 'human' | 'agent_reported'; ref?: unknown; idempotencyKey?: string | null }): { ok: boolean; deduplicated?: boolean; observation?: GoalObservation | null; error?: string };
  listObservations(goalId: string, opts?: { since?: string | null }): GoalObservation[];
  evaluate(goalId: string, nowMs?: number): ({ ok: true } & GoalEvaluation) | { ok: false; error: string };
  reload(): GoalDefinition[];
  files: { goalsFile: string | null; obsFile: string | null };
};

// Host additions (sec 80): registerGoalProbe(goalId, probe), recordGoalObservation({ goalId, value, observedAt?, actor?, ref?, idempotencyKey? })
// with the source derived by the host, defineGoal/setGoalStatus with an authorized actor, async reviewGoals().

// sec 31.6 host additions: learnFromOutcomes({ propose, since?, verdicts?, memory?, subject? }),
// refreshLessons(), resolveOutcomes(ids). Memory store: openStore({ resolveOutcomes }), dream(sid, { outcomes }),
// revertDreamBatch(sid, batchId) => { ok, expired, restored, alreadyReverted? }.
