// SCROLL 2.33 — agent halt state (§78).
//
// One persisted switch per deployment that every entry point of an always-on agent checks:
// interactive turns, scheduled ticks, tool calls, durable-job slices, remote jobs and task
// claims. Unlike an aborted turn, a halt survives restarts and stops the agent from waking
// itself up again until someone resumes it.
//
// Checking is in memory (no file-system call per turn). The default store is a JSON file
// written atomically; a host that runs several processes for one deployment passes a shared
// `store` ({ read(), write(state) }) and calls `refresh()` when its own bus says the state
// changed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const HALT_SCHEMA = 'scroll-halt/v1';
export const HALT_SCOPES = Object.freeze(['all', 'background']);

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function fileStore(filePath) {
  return {
    read() {
      if (!filePath || !fs.existsSync(filePath)) return null;
      try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
    },
    async readAsync() {
      if (!filePath) return null;
      try { return JSON.parse(await fs.promises.readFile(filePath, 'utf8')); } catch { return null; }
    },
    write(state) { if (filePath) writeAtomic(filePath, state); },
  };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || raw.schema !== HALT_SCHEMA || raw.halted !== true) {
    return { schema: HALT_SCHEMA, halted: false };
  }
  return {
    schema: HALT_SCHEMA,
    halted: true,
    haltId: String(raw.haltId || ''),
    scope: HALT_SCOPES.includes(raw.scope) ? raw.scope : 'all',
    reason: raw.reason != null ? String(raw.reason).slice(0, 500) : null,
    actor: raw.actor != null ? String(raw.actor).slice(0, 200) : null,
    haltedAt: raw.haltedAt || null,
    epoch: Number.isInteger(raw.epoch) ? raw.epoch : null,
  };
}

/**
 * @param {{ filePath?: string|null, store?: {read(): any, write(state: any): void}|null, now?: () => Date }} opts
 */
export function createHaltState({ filePath = null, store = null, now = () => new Date(), refreshMs = 1000 } = {}) {
  const backend = store && typeof store.read === 'function' && typeof store.write === 'function' ? store : fileStore(filePath);
  let state = normalizeState(backend.read());
  let lastReadMs = Date.now();
  let inflight = null;

  /**
   * Re-read the store when the cached state is older than refreshMs (async, no blocking file
   * call). Another process that shares the store sees a halt within refreshMs.
   */
  async function ensureFresh(maxAgeMs = refreshMs) {
    if (Date.now() - lastReadMs < maxAgeMs) return get();
    if (!inflight) {
      inflight = (async () => {
        const raw = typeof backend.readAsync === 'function' ? await backend.readAsync() : backend.read();
        state = normalizeState(raw);
        lastReadMs = Date.now();
      })().finally(() => { inflight = null; });
    }
    await inflight;
    return get();
  }

  function get() { return { ...state }; }

  /** True when work of this kind must not run. kind: 'interactive' | 'background'. */
  function blocks(kind = 'interactive') {
    if (!state.halted) return false;
    if (state.scope === 'all') return true;
    return kind !== 'interactive';
  }

  function halt({ scope = 'all', reason = null, actor = null, epoch = null } = {}) {
    if (!HALT_SCOPES.includes(scope)) {
      const e = new Error(`ERR_HALT_SCOPE_INVALID:${scope}`);
      e.code = 'ERR_HALT_SCOPE_INVALID';
      throw e;
    }
    const next = {
      schema: HALT_SCHEMA,
      halted: true,
      haltId: `halt_${crypto.randomBytes(6).toString('hex')}`,
      scope,
      reason: reason != null ? String(reason).slice(0, 500) : null,
      actor: actor != null ? String(actor).slice(0, 200) : null,
      haltedAt: now().toISOString(),
      epoch: Number.isInteger(epoch) ? epoch : null,
    };
    backend.write(next);
    state = normalizeState(backend.read() || next);
    lastReadMs = Date.now();
    return get();
  }

  function resume({ actor = null, note = null } = {}) {
    const prev = get();
    const next = { schema: HALT_SCHEMA, halted: false, resumedAt: now().toISOString(), resumedBy: actor != null ? String(actor).slice(0, 200) : null, note: note != null ? String(note).slice(0, 500) : null, previousHaltId: prev.haltId || null };
    backend.write(next);
    state = normalizeState(backend.read());
    lastReadMs = Date.now();
    return { previous: prev, current: get() };
  }

  /** Re-read the backing store (for multi-process hosts). */
  function refresh() { state = normalizeState(backend.read()); lastReadMs = Date.now(); return get(); }

  return { get, blocks, halt, resume, refresh, ensureFresh };
}
