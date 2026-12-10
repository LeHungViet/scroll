// SCROLL 2.33 -- agent halt (sec 78) and budget policy (sec 12.1).

export const HALT_SCHEMA: 'scroll-halt/v1';
export const HALT_SCOPES: readonly ['all', 'background'];
export interface HaltStateRecord {
  schema: 'scroll-halt/v1';
  halted: boolean;
  haltId?: string;
  scope?: 'all' | 'background';
  reason?: string | null;
  actor?: string | null;
  haltedAt?: string | null;
  epoch?: number | null;
}
export interface HaltStore { read(): unknown; write(state: unknown): void; }
export function createHaltState(opts?: { filePath?: string | null; store?: HaltStore | null; now?: () => Date }): {
  get(): HaltStateRecord;
  blocks(kind?: 'interactive' | 'background'): boolean;
  halt(opts?: { scope?: 'all' | 'background'; reason?: string | null; actor?: string | null; epoch?: number | null }): HaltStateRecord;
  resume(opts?: { actor?: string | null; note?: string | null }): { previous: HaltStateRecord; current: HaltStateRecord };
  refresh(): HaltStateRecord;
};

/** Result of ScrollAgentHost.halt(): ok only when the read-back confirms nothing can still run. */
export interface HostHaltResult {
  ok: boolean;
  verified: boolean;
  haltId: string;
  scope: 'all' | 'background';
  epoch: number | null;
  interruptedTurns: number;
  activeTurns: number;
  jobs: { paused: number; pauseRequested: number; alreadyPaused: number; runnable: number | null; stopping: number | null } | null;
}

/** sec 12.1 budget policy additions. */
export interface SpendWindow { window: string; usd: number; }
export interface LoopGuardPolicy { identicalCalls?: number; withinMinutes?: number; }
