// SCROLL 2.13 -- Universal Agent Ticket & Approval Queue Protocol (`scroll-ticket/v1`).
// Zero-dependency, vendor-neutral, pure ASCII OSS core.
//
// Responsibilities owned by SCROLL:
//   1. Canonical ticket contract (`scroll-ticket/v1`): 4 kinds, 6 statuses, 4 priorities.
//   2. Secret redaction before any ticket payload or receipt is persisted.
//   3. 24-hour idempotency key derivation to prevent duplicate pending cards.
//   4. Machine-enforced state transition & approval authority gate (never delegated to LLM prose).
//   5. Strict audience projection so public/group callers never see DM notes or other groups' tickets.
//   6. Generic owner-presence group action gate (`evaluateGroupOwnerActionGate`).
//   7. Canonical 4-tool schema (`ticket_create`, `ticket_update`, `ticket_list`, `ticket_transition`)
//      plus a lightweight file-backed reference store for standalone hosts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TICKET_SCHEMA,
  TICKET_KINDS,
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  TICKET_APPROVER_ROLES,
  TICKET_DEFAULT_EXPIRY_MS,
  TICKET_DEDUPE_WINDOW_MS,
  TICKET_EXECUTION_MODES,
  TICKET_DEFAULT_MAX_CONTINUATIONS,
  TICKET_MAX_CONTINUATIONS_LIMIT,
  TICKET_MIN_RECHECK_SEC,
  TICKET_MAX_RECHECK_SEC,
  TICKET_WAIT_MAX_SEC,
  TICKET_MAX_EXECUTION_MS,
  TICKET_MAX_CONSECUTIVE_ERRORS,
  TICKET_EXECUTION_OWNERS,
  computeTicketSpecHash,
  findForbiddenInternalKeys,
  sanitizeTicketPayloadPatch,
  validateTicketUpdate,
  validateTicketTransitionScope,
  evaluateTicketTurnExit,
  redactTicketText,
  redactTicketPayload,
  normalizeTicketKind,
  normalizeTicketStatus,
  normalizeTicketPriority,
  normalizeApproverRole,
  generateTicketCode,
  buildTicketIdempotencyKey,
  canTransitionTicket,
  projectTicketForAudience,
  evaluateGroupOwnerActionGate,
} from './tickets-pure.js';

export {
  TICKET_SCHEMA,
  TICKET_KINDS,
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  TICKET_APPROVER_ROLES,
  TICKET_DEFAULT_EXPIRY_MS,
  TICKET_DEDUPE_WINDOW_MS,
  TICKET_EXECUTION_MODES,
  TICKET_DEFAULT_MAX_CONTINUATIONS,
  TICKET_MAX_CONTINUATIONS_LIMIT,
  TICKET_MIN_RECHECK_SEC,
  TICKET_MAX_RECHECK_SEC,
  TICKET_WAIT_MAX_SEC,
  TICKET_MAX_EXECUTION_MS,
  TICKET_MAX_CONSECUTIVE_ERRORS,
  TICKET_EXECUTION_OWNERS,
  computeTicketSpecHash,
  findForbiddenInternalKeys,
  sanitizeTicketPayloadPatch,
  validateTicketUpdate,
  validateTicketTransitionScope,
  evaluateTicketTurnExit,
  redactTicketText,
  redactTicketPayload,
  normalizeTicketKind,
  normalizeTicketStatus,
  normalizeTicketPriority,
  normalizeApproverRole,
  generateTicketCode,
  buildTicketIdempotencyKey,
  canTransitionTicket,
  projectTicketForAudience,
  evaluateGroupOwnerActionGate,
};

export const SCROLL_TICKET_TOOL_SCHEMAS = Object.freeze([
  Object.freeze({
    name: 'ticket_create',
    description: 'Create a structured pending ticket in the workspace unified work queue (Tasks/Tickets). Use kind="action_approval" when an action needs owner approval before execution, kind="handoff" for human operator takeover, kind="bug_feedback" for product bugs/ideas, and kind="follow_up" for tracked follow-ups. Automatically deduplicates matching open tickets within 24h and redacts secrets.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: TICKET_KINDS,
          description: 'Ticket kind: action_approval | handoff | bug_feedback | follow_up.',
        },
        title: { type: 'string', description: 'Short actionable ticket title (<= 140 chars).' },
        summary: { type: 'string', description: 'Clear context for the assignee/approver (never include passwords/OTPs).' },
        priority: { type: 'string', enum: TICKET_PRIORITIES, description: 'Urgency level (default: normal).' },
        dedupeKey: { type: 'string', description: 'Optional stable key (e.g. requester email or issue slug) to update an existing open ticket within 24h instead of creating a duplicate.' },
        approverRole: { type: 'string', enum: TICKET_APPROVER_ROLES, description: 'Who may approve an action_approval ticket (default: owner).' },
        app: { type: 'string', description: 'Optional product/app identifier.' },
        screen: { type: 'string', description: 'Optional screen/route name.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
        actionSpec: {
          type: 'object',
          description: 'Optional structured action to run automatically after approval: { connector?, tool, args, previewSummary }.',
          properties: {
            connector: { type: 'string' },
            tool: { type: 'string' },
            args: { type: 'object' },
            previewSummary: { type: 'string' },
          },
        },
        payload: { type: 'object', description: 'Optional structured metadata (automatically secret-redacted).' },
      },
      required: ['kind', 'title'],
    },
  }),
  Object.freeze({
    name: 'ticket_update',
    description: 'Append newly received details (such as a requester email, screenshot note, or clarification) to an existing open or awaiting_approval ticket instead of opening a duplicate ticket.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', description: 'Ticket ID or ticketCode (e.g. TK-1234ABCD or FB-1234ABCD).' },
        note: { type: 'string', description: 'Additional detail or update note to append (secrets redacted).' },
        title: { type: 'string', description: 'Optional updated concise title.' },
        actionSpec: { type: 'object', description: 'Optional updated actionSpec once missing parameters (e.g. email/role) are collected.' },
        payloadPatch: { type: 'object', description: 'Optional metadata fields to merge into ticket payload.' },
      },
      required: ['ticketId'],
    },
  }),
  Object.freeze({
    name: 'ticket_list',
    description: 'List tickets visible in the current conversation scope. In Owner DM returns workspace tickets; in multi-user groups returns ONLY public status of tickets created in that same group.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'public_safe',
    risk: 'read_only',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: [...TICKET_STATUSES, 'active', 'all'], description: 'Filter by status (default: active).' },
        kind: { type: 'string', enum: [...TICKET_KINDS, 'all'], description: 'Optional kind filter.' },
        limit: { type: 'number', description: 'Max tickets to return (default: 15, max: 50).' },
      },
    },
  }),
  Object.freeze({
    name: 'ticket_transition',
    description: 'Transition a ticket status (e.g. checkpoint a long-running task with recheckAfterSec, or record a verified completion receipt when closing an approved ticket as done). Self-approval and closing human handoffs are machine-blocked.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'owner_dm',
    risk: 'reversible_write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', description: 'Ticket ID or ticketCode.' },
        status: { type: 'string', enum: TICKET_STATUSES, description: 'Target status.' },
        note: { type: 'string', description: 'Short explanation, checkpoint update, or completion summary.' },
        receipt: { type: 'object', description: 'Verified tool execution receipt (required when closing action_approval as done).' },
        checkpoint: {
          type: 'object',
          description: 'Optional checkpoint for long-running in_progress tickets so the host can wake the agent automatically after recheckAfterSec without blocking other chats.',
          properties: {
            step: { type: 'string', description: 'Short machine/human step label, e.g. "waiting_export" or "verifying_output".' },
            progressSummary: { type: 'string', description: 'Concise summary of what has already been completed so far.' },
            nextAction: { type: 'string', description: 'Exact check or next action to take on the next wake-up.' },
            recheckAfterSec: { type: 'number', description: 'Seconds until the host automatically wakes the agent to recheck (10..600).' },
            state: { type: 'object', description: 'Optional small JSON state to preserve across wake-ups (e.g. tabId, filePath, jobId; secrets auto-redacted).' },
          },
        },
      },
      required: ['ticketId', 'status'],
    },
  }),
]);

/**
 * Turn-scoped execution helper tools for post-approval autonomous ticket execution (SCROLL 2.16).
 * Kept separate from `SCROLL_TICKET_TOOL_SCHEMAS` for strict backward compatibility while sharing
 * the `scroll-core` tool group.
 */
export const SCROLL_TICKET_EXECUTION_TOOL_SCHEMAS = Object.freeze([
  Object.freeze({
    name: 'ticket_reply_room',
    description: 'Send a brief, natural, in-persona message directly to the originating chat/group of the currently approved ticket (for example, acknowledging that the owner approved and you are starting a multi-step task). Call at most once before starting slow work; never spam intermediate technical steps.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'approved_ticket_turn',
    risk: 'external_comm',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Natural message in your own voice to send to the ticket room.' },
      },
      required: ['text'],
    },
  }),
  Object.freeze({
    name: 'ticket_wait',
    description: 'Pause cleanly for 1 to 45 seconds while an external UI, upload, or short operation settles before inspecting progress again. For waits longer than 45 seconds, use ticket_transition(status="in_progress", checkpoint={ recheckAfterSec, ... }) instead so other conversations stay responsive.',
    group: 'scroll-core',
    tier: 'core',
    scope: 'owner_or_ticket',
    risk: 'read_only',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', description: 'Seconds to wait (clamped to 1..45).' },
        reason: { type: 'string', description: 'Brief reason for waiting (e.g. "Waiting for upload to finish").' },
      },
      required: ['seconds'],
    },
  }),
]);

function clampInt(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Generic channel target parser (zero hardcoded channel names).
 * Supports `<surface>_group`, `<surface>_dm`, and `<surface>` uniformly.
 */
export function parseTicketChannelTarget(sourceChannel = 'web', sourceChatId = null, meta = null) {
  const raw = String(sourceChannel || 'web').trim().toLowerCase() || 'web';
  let surface = raw;
  let isGroup = Boolean(meta && typeof meta === 'object' && meta.isGroup);
  if (raw.endsWith('_group') && raw.length > 6) {
    surface = raw.slice(0, -6);
    isGroup = true;
  } else if (raw.endsWith('_dm') && raw.length > 3) {
    surface = raw.slice(0, -3);
    isGroup = false;
  }
  const chatId = sourceChatId !== null && sourceChatId !== undefined && String(sourceChatId).trim()
    ? String(sourceChatId).trim()
    : null;
  const conversationId = chatId ? `${surface}:${chatId}` : null;
  return {
    sourceChannel: raw,
    surface,
    isGroup,
    chatId,
    conversationId,
  };
}

/**
 * Deterministic post-approval execution planner (SCROLL 2.16).
 * Decides whether approval triggers:
 *   - `mcp_tool`: deterministic single-tool external MCP execution
 *   - `agent_turn`: wake the owning agent for autonomous multi-step execution
 *   - `manual`: human-only completion with no automated agent runtime
 */
export function resolveTicketApprovalPlan(ticket, { hasAgentRuntime = false } = {}) {
  const kind = normalizeTicketKind(ticket?.kind, 'follow_up');
  const actionSpec = ticket?.actionSpec && typeof ticket.actionSpec === 'object' ? ticket.actionSpec : null;
  const explicitMode = String(actionSpec?.mode || '').trim().toLowerCase();
  const target = parseTicketChannelTarget(ticket?.sourceChannel, ticket?.sourceChatId, ticket?.meta);
  const maxContinuations = clampInt(
    actionSpec?.maxContinuations,
    TICKET_DEFAULT_MAX_CONTINUATIONS,
    1,
    TICKET_MAX_CONTINUATIONS_LIMIT,
  );

  if (explicitMode === 'manual') {
    return {
      mode: 'manual',
      nextStatus: 'done',
      wakeAgent: false,
      executeMcpTool: false,
      sendStaticApprovalNotice: true,
      requiresReceipt: false,
      maxContinuations: 0,
      target,
      reason: 'explicit_manual_mode',
    };
  }

  if (actionSpec && actionSpec.tool && explicitMode !== 'agent_turn') {
    return {
      mode: 'mcp_tool',
      nextStatus: 'in_progress',
      wakeAgent: false,
      executeMcpTool: true,
      sendStaticApprovalNotice: false,
      requiresReceipt: true,
      maxContinuations: 0,
      target,
      reason: 'declarative_mcp_tool',
    };
  }

  if (hasAgentRuntime && ticket?.agentId && (kind === 'action_approval' || explicitMode === 'agent_turn')) {
    return {
      mode: 'agent_turn',
      nextStatus: 'in_progress',
      wakeAgent: true,
      executeMcpTool: false,
      sendStaticApprovalNotice: false,
      requiresReceipt: true,
      maxContinuations,
      target,
      reason: 'agent_autonomous_execution',
    };
  }

  return {
    mode: 'manual',
    nextStatus: 'done',
    wakeAgent: false,
    executeMcpTool: false,
    sendStaticApprovalNotice: true,
    requiresReceipt: false,
    maxContinuations: 0,
    target,
    reason: 'manual_or_no_agent_runtime',
  };
}

/**
 * Validates and secret-redacts a checkpoint payload for long-running ticket execution.
 */
export function normalizeTicketCheckpoint(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const step = redactTicketText(String(raw.step || 'in_progress').trim() || 'in_progress', 120);
  const progressSummary = redactTicketText(String(raw.progressSummary || raw.summary || '').trim(), 600);
  const nextAction = redactTicketText(String(raw.nextAction || '').trim(), 600);
  const rawSec = Number(raw.recheckAfterSec);
  const recheckAfterSec = Number.isFinite(rawSec) && rawSec > 0
    ? clampInt(rawSec, 30, TICKET_MIN_RECHECK_SEC, TICKET_MAX_RECHECK_SEC)
    : null;
  const nextRecheckAt = recheckAfterSec !== null ? nowMs + (recheckAfterSec * 1000) : null;
  const state = raw.state && typeof raw.state === 'object' ? redactTicketPayload(raw.state) : null;
  return {
    step,
    progressSummary,
    nextAction,
    recheckAfterSec,
    nextRecheckAt,
    state,
    updatedAt: nowMs,
  };
}

/**
 * Deterministic stop-condition guard for checkpointed ticket continuations.
 * Prevents unbounded background polling loops.
 */
export function evaluateTicketContinuationBudget({ execution = null, nowMs = Date.now() } = {}) {
  const exec = execution && typeof execution === 'object' ? execution : {};
  const continuationsUsed = Math.max(0, Number(exec.continuationsUsed || 0));
  const maxContinuations = clampInt(
    exec.maxContinuations,
    TICKET_DEFAULT_MAX_CONTINUATIONS,
    1,
    TICKET_MAX_CONTINUATIONS_LIMIT,
  );
  const startedAt = Number(exec.startedAt || 0) || nowMs;
  const maxExecutionMs = Math.max(60_000, Number(exec.maxExecutionMs || TICKET_MAX_EXECUTION_MS));
  // SCROLL 2.16.1: Prefer active compute duration (`activeElapsedMs`) when provided so
  // sleep/recheck waits on 45-90m Sprint tasks are not charged as active wall time.
  const hasActiveClock = exec.activeElapsedMs !== undefined && exec.activeElapsedMs !== null && Number.isFinite(Number(exec.activeElapsedMs));
  const elapsedMs = hasActiveClock
    ? Math.max(0, Number(exec.activeElapsedMs))
    : Math.max(0, nowMs - startedAt);
  const consecutiveErrors = Math.max(0, Number(exec.consecutiveErrors || 0));
  const maxConsecutiveErrors = Math.max(1, Number(exec.maxConsecutiveErrors || TICKET_MAX_CONSECUTIVE_ERRORS));

  if (continuationsUsed >= maxContinuations) {
    return {
      allowed: false,
      code: 'MAX_CONTINUATIONS_REACHED',
      reason: `Ticket reached continuation cap (${continuationsUsed}/${maxContinuations}).`,
      continuationsUsed,
      maxContinuations,
      elapsedMs,
      maxExecutionMs,
      consecutiveErrors,
      maxConsecutiveErrors,
    };
  }
  if (elapsedMs >= maxExecutionMs) {
    return {
      allowed: false,
      code: 'MAX_EXECUTION_TIME_REACHED',
      reason: `Ticket exceeded max execution window (${Math.round(elapsedMs / 60_000)}m / ${Math.round(maxExecutionMs / 60_000)}m).`,
      continuationsUsed,
      maxContinuations,
      elapsedMs,
      maxExecutionMs,
      consecutiveErrors,
      maxConsecutiveErrors,
    };
  }
  if (consecutiveErrors >= maxConsecutiveErrors) {
    return {
      allowed: false,
      code: 'MAX_CONSECUTIVE_ERRORS_REACHED',
      reason: `Ticket halted after ${consecutiveErrors} consecutive execution failures.`,
      continuationsUsed,
      maxContinuations,
      elapsedMs,
      maxExecutionMs,
      consecutiveErrors,
      maxConsecutiveErrors,
    };
  }
  return {
    allowed: true,
    code: 'OK',
    reason: 'Within continuation budget.',
    continuationsUsed,
    maxContinuations,
    elapsedMs,
    maxExecutionMs,
    consecutiveErrors,
    maxConsecutiveErrors,
  };
}

/**
 * Builds the structured, persona-preserving execution brief when waking an agent
 * after owner approval (`phase: "approved_start"`) or on a checkpoint recheck (`phase: "continue"`).
 */
export function buildTicketApprovalTurnPrompt(ticket, {
  approvedBy = 'owner',
  decisionNote = '',
  phase = 'approved_start',
  attempt = 1,
  maxContinuations = TICKET_DEFAULT_MAX_CONTINUATIONS,
  checkpoint = null,
  attachments = [],
} = {}) {
  const code = String(ticket?.ticketCode || ticket?.id || 'UNKNOWN').trim();
  const title = redactTicketText(ticket?.title || '', 200);
  const note = redactTicketText(ticket?.note || ticket?.summary || '', 2000);
  const requester = redactTicketText(ticket?.requesterName || '', 80);
  const target = parseTicketChannelTarget(ticket?.sourceChannel, ticket?.sourceChatId, ticket?.meta);
  const roomLabel = redactTicketText(ticket?.sourceChatTitle || target.sourceChannel, 120);
  const cleanDecision = redactTicketText(decisionNote || ticket?.decisionNote || '', 300);

  const safeMeta = {};
  if (ticket?.meta && typeof ticket.meta === 'object') {
    for (const [k, v] of Object.entries(ticket.meta)) {
      if (k.startsWith('_')) continue;
      safeMeta[k] = v;
    }
  }
  const hasMeta = Object.keys(safeMeta).length > 0;

  const lines = [
    phase === 'continue'
      ? `[APPROVED TICKET CONTINUATION -- ${code} (check ${attempt}/${maxContinuations})]`
      : `[APPROVED TICKET EXECUTION -- ${code}]`,
    `Owner authorization verified in code: approvedBy=${redactTicketText(approvedBy, 80)}`,
    ...(cleanDecision ? [`Owner note: ${cleanDecision}`] : []),
    `Ticket: ${code} -- ${title}`,
    ...(requester ? [`Requester: ${requester}`] : []),
    `Target room: ${roomLabel} (${target.sourceChannel}${target.isGroup ? ', multi-user group' : ''})`,
    ...(note ? [`Details:\n${note}`] : []),
    ...(hasMeta ? [`Metadata: ${JSON.stringify(redactTicketPayload(safeMeta))}`] : []),
  ];

  const fileList = Array.isArray(attachments) ? attachments.filter((a) => a && (a.filename || a.mediaId)) : [];
  if (fileList.length > 0) {
    lines.push('Linked files available for this ticket (use `inbound_files` to read or stage onto Companion):');
    for (let i = 0; i < Math.min(8, fileList.length); i++) {
      const f = fileList[i];
      const kb = f.sizeBytes ? `${Math.max(1, Math.round(Number(f.sizeBytes) / 1024))} KB` : 'size unknown';
      lines.push(`- ${f.fileRef || `file_${i + 1}`}: ${redactTicketText(f.filename || 'file', 140)} (${f.mimeType || 'binary'}, ${kb}${f.mediaId ? `, mediaId=${f.mediaId}` : ''})`);
    }
  }

  if (phase === 'continue' && checkpoint && typeof checkpoint === 'object') {
    lines.push(
      'Previous checkpoint:',
      `- step: ${redactTicketText(checkpoint.step || 'in_progress', 120)}`,
      ...(checkpoint.progressSummary ? [`- progressSummary: ${redactTicketText(checkpoint.progressSummary, 600)}`] : []),
      ...(checkpoint.nextAction ? [`- nextAction: ${redactTicketText(checkpoint.nextAction, 600)}`] : []),
      ...(checkpoint.state ? [`- state: ${JSON.stringify(redactTicketPayload(checkpoint.state))}`] : []),
    );
  }

  lines.push('Execution protocol:');
  lines.push('1. This ticket is ALREADY approved by the owner. Execute the task directly with your authorized tools -- do NOT ask for approval again.');
  if (phase === 'approved_start') {
    lines.push('2. Speak naturally in your own persona/voice (never copy robotic ticket templates). If this work involves multi-step or slow computer/browser operations, call `ticket_reply_room` ONCE right at the start with a brief, natural message letting the requester know approval is confirmed and you are starting now, then process the rest silently without intermediate chatter.');
    lines.push('   If the task completes quickly in one turn, skip `ticket_reply_room` and simply return your final natural response.');
  } else {
    lines.push('2. You already acknowledged this ticket earlier -- do NOT greet or re-announce approval again. Silently inspect the live state and continue from `nextAction` without duplicating side effects.');
  }
  lines.push(`3. For short waits up to ${TICKET_WAIT_MAX_SEC}s (UI load, upload settle), call \`ticket_wait({ seconds, reason })\`.`);
  lines.push(`4. For longer background jobs (generation, rendering, exports taking > ${TICKET_WAIT_MAX_SEC}s), call \`ticket_transition({ ticketId: "${code}", status: "in_progress", note, checkpoint: { step, progressSummary, nextAction, recheckAfterSec, state } })\` and finish this turn cleanly -- the host will wake you automatically after \`recheckAfterSec\` seconds without sending intermediate text to the room.`);
  lines.push(`5. ONLY when the work is truly complete, attach/send any deliverable files via \`send_chat_media\` (or \`doc_create\`), call \`ticket_transition({ ticketId: "${code}", status: "done", note, receipt: { ok: true, summary } })\`, and write your concise, natural final reply to the room.`);
  lines.push('6. If blocked by an unrecoverable issue, be honest and concise; do not mark the ticket done and never leak internal tokens, stack traces, or private DM notes into a multi-user group.');

  return lines.join('\n');
}

export function buildTicketGuidancePrompt({
  enabled = true,
  isGroup = false,
  isOwnerSender = false,
  ownerInRoom = false,
} = {}) {
  if (!enabled) return '';
  const lines = [
    '## Unified Ticket Protocol (scroll-ticket/v1)',
    '- Use `ticket_create` to file structured requests into the workspace Work Queue (`action_approval`, `handoff`, `bug_feedback`, `follow_up`).',
    '- If the user provides follow-up details (e.g. email, workspace name, screenshot context) for an already-open ticket, call `ticket_update` with the existing `ticketCode` instead of creating a duplicate ticket.',
    '- Never include passwords, OTPs, or secret tokens in ticket fields, and never claim a ticket was created or approved unless the tool returned `ok: true`.',
  ];
  if (isGroup) {
    if (ownerInRoom && isOwnerSender) {
      lines.push('- Current room verification: `ownerInRoom=true`, speaker is verified `owner`. Authorized owner-gated actions may execute directly and should record a completed audit ticket.');
    } else if (ownerInRoom) {
      lines.push('- Current room verification: `ownerInRoom=true`, speaker is a non-owner member/guest. For owner-gated actions (such as account provisioning), gather the required parameters and open `ticket_create(kind="action_approval")` for 1-tap owner approval -- do NOT execute before approval.');
    } else {
      lines.push('- Current room verification: `ownerInRoom=false`. Owner-gated actions are blocked in this group; provide self-serve instructions or open a `handoff` ticket only.');
    }
  }
  return lines.join('\n');
}

/**
 * Lightweight standalone JSONL ticket store for non-SQLite SCROLL hosts (CLI, W24, tests).
 */
export function createFileTicketStore({ filePath }) {
  if (!filePath) throw new Error('createFileTicketStore requires filePath');
  const resolved = path.resolve(filePath);

  function loadAll() {
    if (!fs.existsSync(resolved)) return [];
    const lines = fs.readFileSync(resolved, 'utf8').split('\n').filter(Boolean);
    const byId = new Map();
    for (const line of lines) {
      try {
        const rec = JSON.parse(line);
        if (rec && rec.id) byId.set(rec.id, rec);
      } catch {
        // Skip malformed line
      }
    }
    return [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function saveRecord(rec) {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.appendFileSync(resolved, `${JSON.stringify(rec)}\n`, 'utf8');
    return rec;
  }

  return {
    create(input = {}, ctx = {}) {
      const now = Date.now();
      const kind = normalizeTicketKind(input.kind, 'follow_up');
      const status = kind === 'action_approval' ? 'awaiting_approval' : 'open';
      const idempotencyKey = buildTicketIdempotencyKey({
        agentId: ctx.agentId || input.agentId,
        sourceChatId: ctx.sourceChatId || input.sourceChatId,
        kind,
        dedupeKey: input.dedupeKey,
        title: input.title,
      });
      const existing = idempotencyKey
        ? loadAll().find((t) =>
            t.idempotencyKey === idempotencyKey &&
            ['open', 'awaiting_approval', 'in_progress'].includes(t.status) &&
            (now - (t.createdAt || 0)) <= TICKET_DEDUPE_WINDOW_MS)
        : null;
      if (existing) {
        if (input.payload) {
          const forbidden = findForbiddenInternalKeys(input.payload);
          if (forbidden.length > 0) {
            return {
              ok: false,
              code: 'FORBIDDEN_INTERNAL_KEY',
              reason: `Deduplicated ticket_create payload cannot write internal keys: ${forbidden.join(', ')}`,
            };
          }
        }
        let nextActionSpec = existing.actionSpec;
        let nextSpecHash = existing.specHash || computeTicketSpecHash(existing.actionSpec);
        if (input.actionSpec !== undefined && input.actionSpec !== null) {
          const incomingRedacted = redactTicketPayload(input.actionSpec);
          const incomingHash = computeTicketSpecHash(incomingRedacted);
          const specChanged = incomingHash !== nextSpecHash;
          if (specChanged) {
            if (existing.status !== 'open' || existing.approvedBy || existing.approvalCardSent !== false) {
              return {
                ok: false,
                code: existing.approvedBy || existing.status === 'in_progress'
                  ? 'ACTION_SPEC_LOCKED'
                  : 'ACTION_SPEC_LOCKED_PENDING_APPROVAL',
                reason: 'Cannot mutate actionSpec via deduplicated ticket_create on pending/approved ticket.',
              };
            }
            const guard = validateTicketUpdate({
              ticket: existing,
              patch: { actionSpec: incomingRedacted },
              ctx: {
                agentId: ctx.agentId || input.agentId || existing.agentId,
                sourceChatId: ctx.sourceChatId || input.sourceChatId || existing.sourceChatId,
                isOwner: ctx.isOwner === true,
                isGroup: ctx.isGroup === true,
                actorRole: ctx.actorRole || (ctx.isOwner === true ? 'owner' : 'agent'),
              },
            });
            if (!guard.allowed) return { ok: false, code: guard.code, reason: guard.reason };
            nextActionSpec = incomingRedacted;
            nextSpecHash = incomingHash;
          }
        }
        const nextNote = input.summary ? [existing.summary, redactTicketText(input.summary, 1000)].filter(Boolean).join('\n\n') : existing.summary;
        const updated = {
          ...existing,
          summary: nextNote,
          actionSpec: nextActionSpec,
          specHash: nextSpecHash,
          payload: input.payload ? { ...(existing.payload || {}), ...sanitizeTicketPayloadPatch(input.payload) } : existing.payload,
          updatedAt: now,
        };
        saveRecord(updated);
        return { ok: true, deduplicated: true, ticket: updated };
      }
      const prefix = kind === 'bug_feedback' ? 'FB' : 'TK';
      const redactedSpec = input.actionSpec ? redactTicketPayload(input.actionSpec) : null;
      const specHash = computeTicketSpecHash(redactedSpec);
      const ticket = {
        schema: TICKET_SCHEMA,
        id: `tk_${crypto.randomUUID()}`,
        ticketCode: generateTicketCode(prefix),
        kind,
        status,
        priority: normalizeTicketPriority(input.priority, 'normal'),
        title: redactTicketText(input.title || 'Pending ticket', 140),
        summary: redactTicketText(input.summary || '', 2000),
        agentId: ctx.agentId || input.agentId || null,
        sourceChannel: ctx.sourceChannel || input.sourceChannel || 'cli',
        sourceChatId: ctx.sourceChatId || input.sourceChatId || null,
        requesterName: ctx.requesterName || input.requesterName || null,
        requesterPrincipalId: ctx.requesterPrincipalId || input.requesterPrincipalId || null,
        approverRole: normalizeApproverRole(input.approverRole, kind),
        approvedBy: null,
        approvedAt: null,
        decisionNote: null,
        actionSpec: redactedSpec,
        specHash,
        approvedSpecHash: null,
        approvalCardSent: Boolean(ctx?.approvalCardSent ?? (kind === 'action_approval')),
        executionOwner: 'legacy',
        durableJobId: null,
        executionReceipt: null,
        payload: input.payload ? sanitizeTicketPayloadPatch(input.payload) : {},
        idempotencyKey,
        expiresAt: kind === 'action_approval' ? now + TICKET_DEFAULT_EXPIRY_MS : null,
        createdAt: now,
        updatedAt: now,
      };
      saveRecord(ticket);
      return { ok: true, deduplicated: false, ticket };
    },

    find(idOrCode) {
      const key = String(idOrCode || '').trim();
      return loadAll().find((t) => t.id === key || t.ticketCode === key) || null;
    },

    update(idOrCode, patch = {}, ctx = null) {
      const cur = this.find(idOrCode);
      if (!cur) return { ok: false, code: 'TICKET_NOT_FOUND' };
      const guard = validateTicketUpdate({ ticket: cur, patch, ctx });
      if (!guard.allowed) return { ok: false, code: guard.code, reason: guard.reason };
      const now = Date.now();
      const nextActionSpec = patch.actionSpec ? redactTicketPayload(patch.actionSpec) : cur.actionSpec;
      const nextSpecHash = patch.actionSpec ? computeTicketSpecHash(nextActionSpec) : (cur.specHash || computeTicketSpecHash(cur.actionSpec));
      const updated = {
        ...cur,
        title: patch.title ? redactTicketText(patch.title, 140) : cur.title,
        summary: patch.note ? [cur.summary, redactTicketText(patch.note, 1000)].filter(Boolean).join('\n\n') : cur.summary,
        actionSpec: nextActionSpec,
        specHash: nextSpecHash,
        payload: patch.payloadPatch ? { ...(cur.payload || {}), ...sanitizeTicketPayloadPatch(patch.payloadPatch) } : cur.payload,
        updatedAt: now,
      };
      saveRecord(updated);
      return { ok: true, ticket: updated };
    },

    transition(idOrCode, { status, actorRole = 'agent', actorId = null, agentId = null, approvedTicketId = null, note = null, receipt = null } = {}) {
      const cur = this.find(idOrCode);
      if (!cur) return { ok: false, code: 'TICKET_NOT_FOUND' };
      const scopeCheck = validateTicketTransitionScope({
        ticket: cur,
        actorRole,
        agentId,
        approvedTicketId,
      });
      if (!scopeCheck.allowed) return { ok: false, code: scopeCheck.code, reason: scopeCheck.reason };
      const check = canTransitionTicket({
        ticket: cur,
        nextStatus: status,
        actorRole,
        actorId,
        hasReceipt: Boolean(receipt),
      });
      if (!check.allowed) return { ok: false, code: check.code, reason: check.reason };
      const now = Date.now();
      const isApproval = cur.status === 'awaiting_approval' && ['in_progress', 'done'].includes(check.to) && actorRole !== 'agent';
      const frozenSpecHash = isApproval
        ? (cur.specHash || computeTicketSpecHash(cur.actionSpec))
        : cur.approvedSpecHash;
      const updated = {
        ...cur,
        status: check.to,
        approvedBy: isApproval ? (actorId || actorRole) : cur.approvedBy,
        approvedAt: isApproval ? now : cur.approvedAt,
        approvedSpecHash: frozenSpecHash || null,
        decisionNote: note ? redactTicketText(note, 500) : cur.decisionNote,
        executionReceipt: receipt ? redactTicketPayload(receipt) : cur.executionReceipt,
        updatedAt: now,
      };
      saveRecord(updated);
      return { ok: true, ticket: updated };
    },

    assignExecutionOwner(idOrCode, { executionOwner = 'durable', durableJobId = null } = {}) {
      const cur = this.find(idOrCode);
      if (!cur) return { ok: false, code: 'TICKET_NOT_FOUND' };
      if (!TICKET_EXECUTION_OWNERS.includes(executionOwner)) {
        return { ok: false, code: 'INVALID_EXECUTION_OWNER' };
      }
      if (cur.executionOwner === executionOwner && (!durableJobId || cur.durableJobId === durableJobId)) {
        return { ok: true, idempotent: true, ticket: cur };
      }
      if (cur.executionOwner === 'durable' && executionOwner === 'durable' && cur.durableJobId && cur.durableJobId !== durableJobId) {
        return { ok: false, code: 'EXECUTION_OWNER_CONFLICT', existingDurableJobId: cur.durableJobId };
      }
      const updated = {
        ...cur,
        executionOwner,
        durableJobId: durableJobId || cur.durableJobId || null,
        updatedAt: Date.now(),
      };
      saveRecord(updated);
      return { ok: true, idempotent: false, ticket: updated };
    },

    list({ status = 'active', kind = 'all', limit = 15, audience = { isOwner: true, isGroup: false, chatId: null } } = {}) {
      const now = Date.now();
      const cap = Math.min(50, Math.max(1, Number(limit) || 15));
      const out = [];
      for (const t of loadAll()) {
        const eff = t.status === 'awaiting_approval' && t.expiresAt && now > t.expiresAt
          ? { ...t, status: 'expired' }
          : t;
        if (kind && kind !== 'all' && eff.kind !== normalizeTicketKind(kind)) continue;
        if (status === 'active' && !['open', 'awaiting_approval', 'in_progress'].includes(eff.status)) continue;
        if (status !== 'active' && status !== 'all' && eff.status !== normalizeTicketStatus(status)) continue;
        const projected = projectTicketForAudience(eff, audience);
        if (projected) out.push(projected);
        if (out.length >= cap) break;
      }
      return out;
    },
  };
}
