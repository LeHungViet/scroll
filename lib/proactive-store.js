// SCROLL 2.21 -- sec 70 ProactiveStoreInterface & Reference Store (In-Memory + Append-Only JSONL).
// Zero-dependency, domain-agnostic, pure ASCII OSS core (Node >= 20 built-ins only).
//
// Features:
//   - Dependency-injection contract (`ProactiveStoreInterface` / `validateProactiveStore`) so Host
//     apps plug in SQLite/Postgres with `UNIQUE(tenant_id, agent_id, audience_key, dedupe_key)`.
//   - Reference store supports both pure in-memory and crash-safe append-only JSONL (no 16MB
//     synchronous snapshot rewrite and no hostname-pinned directory lock).
//   - Strict 2-phase OutboundLedger (`claimOutboxSlot` -> `confirmOutboxDelivery` with real
//     `providerMessageId` | `markOutboxResult('failed' | 'unknown')`).
//   - Strict `AudienceLattice` enforcement on `listActiveSignals`, `listRecentOutbound`, and
//     `listDecisions`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROACTIVE_OUTBOX_SCHEMA,
  normalizeSignalEnvelope,
  canAudienceReadSignal,
  parseAudienceKey,
  redactSensitivePayload,
} from './proactive.js';

export const PROACTIVE_STORE_METHODS = Object.freeze([
  'upsertSignal',
  'retractSignal',
  'pruneExpired',
  'listActiveSignals',
  'claimOutboxSlot',
  'confirmOutboxDelivery',
  'markOutboxResult',
  'listRecentOutbound',
  'appendDecision',
  'listDecisions',
]);

const PLACEHOLDER_MSG_IDS = new Set([
  '',
  'sent',
  'digest',
  'rollup',
  'ok',
  'true',
  'pending',
  'null',
  'undefined',
  'placeholder',
  'stub',
  'temp',
  'unknown',
  'none',
]);

const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });

export function isValidProviderMessageId(rawId) {
  if (rawId === null || rawId === undefined) return false;
  const clean = String(rawId).trim();
  if (!clean || clean.length > 256) return false;
  if (PLACEHOLDER_MSG_IDS.has(clean.toLowerCase())) return false;
  return true;
}

export function validateProactiveStore(store) {
  const missing = [];
  if (!store || typeof store !== 'object') {
    return { ok: false, missing: [...PROACTIVE_STORE_METHODS] };
  }
  for (const m of PROACTIVE_STORE_METHODS) {
    if (typeof store[m] !== 'function') missing.push(m);
  }
  return { ok: missing.length === 0, missing };
}

function makeSignalIdemKey(tenantId, agentId, producerId, sourceEventId) {
  return JSON.stringify([
    String(tenantId),
    String(agentId),
    String(producerId),
    String(sourceEventId),
  ]);
}

function makeOutboxSlotKey(tenantId, agentId, audienceKey, dedupeKey) {
  return JSON.stringify([
    String(tenantId),
    String(agentId),
    String(audienceKey),
    String(dedupeKey),
  ]);
}

export function createProactiveStore({
  filePath = null,
  clock = () => Date.now(),
  maxSignals = 20_000,
  maxOutbox = 50_000,
  maxDecisions = 20_000,
} = {}) {
  const absPath = filePath ? path.resolve(String(filePath)) : null;

  const signalsById = new Map();       // signalId -> SignalEnvelope
  const signalIdBySource = new Map();  // [tenant,agent,producer,sourceEventId] -> signalId
  const outboxById = new Map();        // outboxId -> OutboxRecord
  const outboxIdBySlot = new Map();    // [tenant,agent,audienceKey,dedupeKey] -> outboxId
  const decisions = [];                // DecisionRecord[]

  function appendJournal(op, data) {
    if (!absPath) return;
    fs.mkdirSync(path.dirname(absPath), { recursive: true, mode: 0o700 });
    const line = JSON.stringify({ op, ts: clock(), data }) + '\n';
    fs.appendFileSync(absPath, line, { encoding: 'utf8', mode: 0o600 });
  }

  function applyUpsert(sig) {
    const srcKey = makeSignalIdemKey(sig.tenantId, sig.agentId, sig.producerId, sig.sourceEventId);
    const existingId = signalIdBySource.get(srcKey);
    if (existingId && signalsById.has(existingId)) {
      const existing = signalsById.get(existingId);
      if (String(existing.revision) === String(sig.revision) && existing.status === sig.status) {
        return { idempotent: true, updated: false, signal: existing };
      }
      // Update in place preserving stable signalId
      const merged = { ...sig, signalId: existing.signalId };
      signalsById.set(existing.signalId, merged);
      return { idempotent: false, updated: true, signal: merged };
    }
    signalsById.set(sig.signalId, sig);
    signalIdBySource.set(srcKey, sig.signalId);
    if (signalsById.size > maxSignals) {
      const oldestKey = signalsById.keys().next().value;
      const oldest = signalsById.get(oldestKey);
      if (oldest) {
        signalIdBySource.delete(makeSignalIdemKey(oldest.tenantId, oldest.agentId, oldest.producerId, oldest.sourceEventId));
        signalsById.delete(oldestKey);
      }
    }
    return { idempotent: false, updated: false, signal: sig };
  }

  function applyRetract({ tenantId, agentId, subjectKey = null, signalId = null, reason = 'retracted', nowMs }) {
    const tId = String(tenantId || '').trim();
    const aId = String(agentId || '').trim();
    const targetSubj = subjectKey != null ? String(subjectKey).trim() : null;
    const targetSigId = signalId != null ? String(signalId).trim() : null;
    const retractedIds = [];
    for (const sig of signalsById.values()) {
      if (sig.tenantId !== tId || sig.agentId !== aId) continue;
      if (targetSigId && sig.signalId !== targetSigId) continue;
      if (!targetSigId && targetSubj && sig.subjectKey !== targetSubj) continue;
      if (sig.status !== 'retracted') {
        sig.status = 'retracted';
        sig.retractedAt = nowMs;
        sig.retractReason = String(reason || 'retracted').slice(0, 160);
        retractedIds.push(sig.signalId);
      }
    }
    return retractedIds;
  }

  function applyPrune(nowMs) {
    const prunedIds = [];
    for (const [id, sig] of [...signalsById.entries()]) {
      if (Number(sig.expiresAt) <= nowMs) {
        signalsById.delete(id);
        signalIdBySource.delete(makeSignalIdemKey(sig.tenantId, sig.agentId, sig.producerId, sig.sourceEventId));
        prunedIds.push(id);
      }
    }
    return prunedIds;
  }

  function applyOutboxRecord(rec) {
    const slotKey = makeOutboxSlotKey(rec.tenantId, rec.agentId, rec.audienceKey, rec.dedupeKey);
    outboxById.set(rec.outboxId, rec);
    outboxIdBySlot.set(slotKey, rec.outboxId);
    if (outboxById.size > maxOutbox) {
      const oldestId = outboxById.keys().next().value;
      const oldest = outboxById.get(oldestId);
      if (oldest) {
        const oldSlot = makeOutboxSlotKey(oldest.tenantId, oldest.agentId, oldest.audienceKey, oldest.dedupeKey);
        if (outboxIdBySlot.get(oldSlot) === oldestId) outboxIdBySlot.delete(oldSlot);
        outboxById.delete(oldestId);
      }
    }
  }

  function hydrate() {
    if (!absPath || !fs.existsSync(absPath)) return;
    const raw = fs.readFileSync(absPath, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    for (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        // Crash-safe append-only journal: ignore incomplete trailing line after power loss
        continue;
      }
      if (!row || !row.op || !row.data) continue;
      if (row.op === 'signal_upsert') {
        applyUpsert(row.data);
      } else if (row.op === 'signal_retract') {
        applyRetract({ ...row.data, nowMs: row.data.nowMs ?? row.ts });
      } else if (row.op === 'signal_prune') {
        applyPrune(Number(row.data.nowMs ?? row.ts));
      } else if (row.op === 'outbox_claim' || row.op === 'outbox_confirm' || row.op === 'outbox_result') {
        applyOutboxRecord(row.data);
      } else if (row.op === 'decision_append') {
        decisions.push(row.data);
        if (decisions.length > maxDecisions) decisions.shift();
      }
    }
  }
  hydrate();

  // -- ProactiveStoreInterface Methods ---------------------------------------

  function upsertSignal(envelope, { hostStamp = null, nowMs = clock(), aliasMap = null } = {}) {
    const normalized = normalizeSignalEnvelope(envelope, { nowMs, hostStamp, aliasMap });
    const res = applyUpsert(normalized);
    if (!res.idempotent) {
      appendJournal('signal_upsert', res.signal);
    }
    return {
      ok: true,
      idempotent: res.idempotent,
      updated: res.updated,
      signal: structuredClone(res.signal),
    };
  }

  function retractSignal({
    tenantId,
    agentId,
    subjectKey = null,
    signalId = null,
    reason = 'retracted',
    nowMs = clock(),
  } = {}) {
    if (!tenantId || !agentId || (!subjectKey && !signalId)) {
      return { ok: false, code: 'ERR_RETRACT_SCOPE_REQUIRED', retractedCount: 0, signalIds: [] };
    }
    const ids = applyRetract({ tenantId, agentId, subjectKey, signalId, reason, nowMs });
    if (ids.length > 0) {
      appendJournal('signal_retract', { tenantId, agentId, subjectKey, signalId, reason, nowMs });
    }
    return { ok: true, retractedCount: ids.length, signalIds: ids };
  }

  function pruneExpired(nowMs = clock()) {
    const prunedIds = applyPrune(Number(nowMs));
    if (prunedIds.length > 0) {
      appendJournal('signal_prune', { nowMs: Number(nowMs) });
    }
    return { ok: true, prunedCount: prunedIds.length, prunedIds };
  }

  function listActiveSignals(targetScope, { nowMs = clock(), limit = 200 } = {}) {
    if (!targetScope || typeof targetScope !== 'object') return [];
    const scopeWithNow = { ...targetScope, nowMs };
    const active = [];
    for (const sig of signalsById.values()) {
      if (sig.status !== 'active') continue;
      if (Number(sig.expiresAt) <= nowMs) continue;
      if (!canAudienceReadSignal(scopeWithNow, sig)) continue;
      active.push(sig);
    }
    active.sort((a, b) => {
      const pa = PRIORITY_RANK[a.priority] ?? 3;
      const pb = PRIORITY_RANK[b.priority] ?? 3;
      if (pa !== pb) return pa - pb;
      return Number(b.observedAt || 0) - Number(a.observedAt || 0);
    });
    const cap = Math.max(1, Number(limit || 200));
    return active.slice(0, cap).map((s) => structuredClone(s));
  }

  function claimOutboxSlot({
    tenantId,
    agentId,
    audienceKey,
    dedupeKey,
    noticePurpose = 'notify',
    subjectKey = null,
    occurrenceKey = null,
    materialDeltaKey = null,
    severity = null,
    signalIds = [],
    summary = null,
    nowMs = clock(),
  } = {}) {
    const tId = String(tenantId || '').trim();
    const aId = String(agentId || '').trim();
    const audKey = String(audienceKey || '').trim();
    const dKey = String(dedupeKey || '').trim();
    if (!tId || !aId || !audKey || !dKey) {
      return { claimed: false, code: 'ERR_OUTBOX_SLOT_FIELDS_REQUIRED', existingStatus: null, providerMessageId: null };
    }
    const parsedAud = parseAudienceKey(audKey);
    if (!parsedAud) {
      return { claimed: false, code: 'ERR_INVALID_AUDIENCE_KEY', existingStatus: null, providerMessageId: null };
    }

    const slotKey = makeOutboxSlotKey(tId, aId, audKey, dKey);
    const existingId = outboxIdBySlot.get(slotKey);
    const existing = existingId ? outboxById.get(existingId) : null;

    if (existing) {
      // Strictly block duplicate claims when slot is claimed, accepted_by_provider, or unknown!
      // Only a provably pre-send `failed` slot may be re-claimed cleanly.
      if (existing.status !== 'failed') {
        return {
          claimed: false,
          outboxId: existing.outboxId,
          existingStatus: existing.status,
          providerMessageId: existing.providerMessageId || null,
        };
      }
    }

    const outboxId = `obx_${crypto.randomBytes(6).toString('hex')}`;
    const rec = {
      schema: PROACTIVE_OUTBOX_SCHEMA,
      outboxId,
      tenantId: tId,
      agentId: aId,
      audienceScope: parsedAud.audienceScope,
      roomId: parsedAud.roomId,
      audienceKey: audKey,
      dedupeKey: dKey,
      noticePurpose: String(noticePurpose || 'notify').trim().toLowerCase(),
      subjectKey: subjectKey != null ? String(subjectKey) : null,
      occurrenceKey: occurrenceKey != null ? String(occurrenceKey) : null,
      materialDeltaKey: materialDeltaKey != null ? String(materialDeltaKey) : null,
      severity: severity != null ? String(severity).toUpperCase() : null,
      signalIds: Array.isArray(signalIds) ? signalIds.map(String) : [],
      summary: summary ? redactSensitivePayload(summary, { maxChars: 240 }) : null,
      status: 'claimed',
      providerMessageId: null,
      chatId: null,
      error: null,
      claimedAt: nowMs,
      confirmedAt: null,
      updatedAt: nowMs,
    };
    applyOutboxRecord(rec);
    appendJournal('outbox_claim', rec);
    return {
      claimed: true,
      outboxId,
      record: structuredClone(rec),
    };
  }

  function confirmOutboxDelivery(outboxId, { providerMessageId, chatId = null, nowMs = clock() } = {}) {
    if (!isValidProviderMessageId(providerMessageId)) {
      return {
        ok: false,
        code: 'ERR_INVALID_PROVIDER_MESSAGE_ID',
        reason: 'Phase-2 confirmation requires a real, non-placeholder providerMessageId.',
      };
    }
    const rec = outboxById.get(String(outboxId || ''));
    if (!rec) return { ok: false, code: 'OUTBOX_NOT_FOUND' };
    const cleanId = String(providerMessageId).trim();
    if (rec.status === 'accepted_by_provider') {
      if (rec.providerMessageId === cleanId) {
        return { ok: true, idempotent: true, record: structuredClone(rec) };
      }
      return { ok: false, code: 'OUTBOX_ALREADY_CONFIRMED', existingProviderMessageId: rec.providerMessageId };
    }
    rec.status = 'accepted_by_provider';
    rec.providerMessageId = cleanId;
    if (chatId != null) rec.chatId = String(chatId);
    rec.error = null;
    rec.confirmedAt = nowMs;
    rec.updatedAt = nowMs;
    appendJournal('outbox_confirm', rec);
    return { ok: true, idempotent: false, record: structuredClone(rec) };
  }

  function markOutboxResult(outboxId, { status = 'unknown', error = null, nowMs = clock() } = {}) {
    const normStatus = String(status || '').trim().toLowerCase();
    if (normStatus !== 'failed' && normStatus !== 'unknown') {
      return { ok: false, code: 'ERR_INVALID_OUTBOX_RESULT_STATUS' };
    }
    const rec = outboxById.get(String(outboxId || ''));
    if (!rec) return { ok: false, code: 'OUTBOX_NOT_FOUND' };
    // Monotonic receipt guard: NEVER downgrade an accepted_by_provider delivery!
    if (rec.status === 'accepted_by_provider') {
      return { ok: true, ignoredAlreadyConfirmed: true, record: structuredClone(rec) };
    }
    rec.status = normStatus;
    rec.error = error ? redactSensitivePayload(String(error), { maxChars: 240 }) : null;
    rec.updatedAt = nowMs;
    appendJournal('outbox_result', rec);
    return { ok: true, record: structuredClone(rec) };
  }

  function listRecentOutbound(targetScope, { windowMs = 24 * 3600_000, nowMs = clock(), limit = 200 } = {}) {
    if (!targetScope || typeof targetScope !== 'object') return [];
    const scopeWithNow = { ...targetScope, nowMs };
    const win = Math.max(0, Number(windowMs || 24 * 3600_000));
    const list = [];
    for (const rec of outboxById.values()) {
      const refTs = Number(rec.confirmedAt || rec.claimedAt || 0);
      if (win > 0 && (nowMs - refTs) > win) continue;
      if (!canAudienceReadSignal(scopeWithNow, rec)) continue;
      list.push(rec);
    }
    list.sort((a, b) => Number(b.updatedAt || b.claimedAt || 0) - Number(a.updatedAt || a.claimedAt || 0));
    return list.slice(0, Math.max(1, Number(limit || 200))).map((r) => structuredClone(r));
  }

  function appendDecision(record = {}, { nowMs = clock() } = {}) {
    const parsedAud = record.audienceKey ? parseAudienceKey(record.audienceKey) : null;
    const audienceScope = record.audienceScope || parsedAud?.audienceScope || 'owner_dm';
    const roomId = record.roomId ?? parsedAud?.roomId ?? null;
    const rec = {
      decisionId: record.decisionId || `dec_${crypto.randomBytes(6).toString('hex')}`,
      tenantId: String(record.tenantId || 'default').trim(),
      agentId: String(record.agentId || 'default').trim(),
      audienceScope,
      roomId: audienceScope === 'room_scoped' && roomId != null ? String(roomId).trim() : null,
      audienceKey: record.audienceKey || (audienceScope === 'room_scoped' ? `room:${roomId}` : 'owner_dm'),
      action: String(record.action || 'observe'),
      reason: redactSensitivePayload(record.reason || '', { maxChars: 200 }),
      signalIds: Array.isArray(record.signalIds) ? record.signalIds.map(String) : [],
      outboxId: record.outboxId ? String(record.outboxId) : null,
      ts: Number(record.ts ?? nowMs),
    };
    decisions.push(rec);
    if (decisions.length > maxDecisions) decisions.shift();
    appendJournal('decision_append', rec);
    return { ok: true, decision: structuredClone(rec) };
  }

  function listDecisions(targetScope, { limit = 100, nowMs = clock() } = {}) {
    if (!targetScope || typeof targetScope !== 'object') return [];
    const scopeWithNow = { ...targetScope, nowMs };
    const matched = decisions.filter((d) => canAudienceReadSignal(scopeWithNow, d));
    matched.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
    return matched.slice(0, Math.max(1, Number(limit || 100))).map((d) => structuredClone(d));
  }

  function getOutboxEntry(outboxId) {
    const rec = outboxById.get(String(outboxId || ''));
    return rec ? structuredClone(rec) : null;
  }

  function getSignal(signalId) {
    const sig = signalsById.get(String(signalId || ''));
    return sig ? structuredClone(sig) : null;
  }

  function compact({ nowMs = clock() } = {}) {
    applyPrune(nowMs);
    if (!absPath) return { ok: true, compacted: false };
    fs.mkdirSync(path.dirname(absPath), { recursive: true, mode: 0o700 });
    const rows = [];
    for (const sig of signalsById.values()) rows.push({ op: 'signal_upsert', ts: nowMs, data: sig });
    for (const rec of outboxById.values()) rows.push({ op: 'outbox_claim', ts: nowMs, data: rec });
    for (const d of decisions) rows.push({ op: 'decision_append', ts: nowMs, data: d });
    const tmp = `${absPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, absPath);
    return { ok: true, compacted: true, records: rows.length };
  }

  return {
    filePath: absPath,
    upsertSignal,
    retractSignal,
    pruneExpired,
    listActiveSignals,
    claimOutboxSlot,
    confirmOutboxDelivery,
    markOutboxResult,
    listRecentOutbound,
    appendDecision,
    listDecisions,
    getOutboxEntry,
    getSignal,
    compact,
  };
}
