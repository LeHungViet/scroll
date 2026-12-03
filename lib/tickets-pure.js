// SCROLL 2.27 -- Pure zero-I/O Ticket Policy & Redaction Kernel (`scroll-ticket/v1`).
// Zero external dependencies, ZERO filesystem, ZERO path, ZERO OS I/O (only `node:crypto`).
// Safe for import inside `@agentpro/scroll/edge` and multi-tenant BYOA control planes.
import crypto from 'node:crypto';

export const TICKET_SCHEMA = 'scroll-ticket/v1';

export const TICKET_KINDS = Object.freeze([
  'action_approval',
  'handoff',
  'bug_feedback',
  'follow_up',
]);

export const TICKET_STATUSES = Object.freeze([
  'open',
  'awaiting_approval',
  'in_progress',
  'done',
  'rejected',
  'expired',
]);

export const TICKET_PRIORITIES = Object.freeze([
  'low',
  'normal',
  'high',
  'urgent',
]);

export const TICKET_APPROVER_ROLES = Object.freeze([
  'owner',
  'admin',
  'any_member',
]);

export const TICKET_DEFAULT_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const TICKET_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

// SCROLL 2.16 -- Post-approval execution modes & bounded continuation caps.
export const TICKET_EXECUTION_MODES = Object.freeze([
  'mcp_tool',
  'agent_turn',
  'manual',
]);
export const TICKET_DEFAULT_MAX_CONTINUATIONS = 12;
export const TICKET_MAX_CONTINUATIONS_LIMIT = 24;
export const TICKET_MIN_RECHECK_SEC = 10;
export const TICKET_MAX_RECHECK_SEC = 600;
export const TICKET_WAIT_MAX_SEC = 45;
export const TICKET_MAX_EXECUTION_MS = 45 * 60 * 1000;
export const TICKET_MAX_CONSECUTIVE_ERRORS = 3;
export const TICKET_EXECUTION_OWNERS = Object.freeze(['legacy', 'durable']);

function canonicalizeForHash(value, seen = new Set()) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => canonicalizeForHash(v, seen));
    const out = Object.create(null);
    for (const k of Object.keys(value).sort()) {
      Object.defineProperty(out, k, {
        value: canonicalizeForHash(value[k], seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Deterministic SHA-256 digest of a ticket's executable `actionSpec` (SCROLL 2.16.1 / 2.20.1).
 * Hashes raw canonical null-prototype structure without truncation or redaction collisions.
 */
export function computeTicketSpecHash(actionSpec) {
  if (!actionSpec || typeof actionSpec !== 'object') return null;
  const canonical = JSON.stringify(canonicalizeForHash(actionSpec));
  return `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

/**
 * Strips or detects forbidden internal keys (`_*`, such as `_execution`, `_internal`) in caller patches.
 * Prevents untrusted `ticket_update(payloadPatch)` calls from tampering with runtime budget state.
 */
export function findForbiddenInternalKeys(value, prefix = '', out = []) {
  if (!value || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => findForbiddenInternalKeys(item, `${prefix}[${idx}]`, out));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (String(k).startsWith('_')) {
      out.push(full);
    } else if (v && typeof v === 'object') {
      findForbiddenInternalKeys(v, full, out);
    }
  }
  return out;
}

export function sanitizeTicketPayloadPatch(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 60).map((item) => sanitizeTicketPayloadPatch(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (String(k).startsWith('_')) continue;
      out[k] = sanitizeTicketPayloadPatch(v, depth + 1);
    }
    return redactTicketPayload(out);
  }
  return redactTicketPayload(value);
}

/**
 * Machine-enforced guard for `ticket_update` (SCROLL 2.16.1).
 * Enforces room/agent/status binding, blocks `_*` internal key injection, and locks `actionSpec`
 * once approved or once an approval card has been sent for non-owner callers.
 */
export function validateTicketUpdate({
  ticket,
  patch = {},
  ctx = null,
} = {}) {
  if (!ticket || typeof ticket !== 'object') {
    return { allowed: false, code: 'TICKET_NOT_FOUND', reason: 'Missing ticket object.' };
  }
  const p = patch && typeof patch === 'object' ? patch : {};
  const forbiddenKeys = findForbiddenInternalKeys(p.payloadPatch);
  if (forbiddenKeys.length > 0) {
    return {
      allowed: false,
      code: 'FORBIDDEN_INTERNAL_KEY',
      reason: `payloadPatch cannot write internal underscore keys: ${forbiddenKeys.join(', ')}`,
      forbiddenKeys,
    };
  }

  const status = normalizeTicketStatus(ticket.status, 'open');
  if (['done', 'rejected', 'expired'].includes(status)) {
    return {
      allowed: false,
      code: 'TICKET_TERMINAL',
      reason: `Cannot update ticket in terminal status "${status}".`,
    };
  }

  const c = ctx && typeof ctx === 'object' ? ctx : null;
  if (!c) {
    return {
      allowed: false,
      code: 'TICKET_UPDATE_CTX_REQUIRED',
      reason: 'ticket_update requires an explicit verified caller context.',
    };
  }
  const actorRole = String(c.actorRole || (c.isOwner === true ? 'owner' : 'agent')).trim().toLowerCase();
  const isOwnerDm = Boolean(c.isOwner === true && c.isGroup !== true);

  if (c.agentId && ticket.agentId && String(c.agentId).trim() !== String(ticket.agentId).trim() && !isOwnerDm) {
    return {
      allowed: false,
      code: 'TICKET_AGENT_MISMATCH',
      reason: 'Caller agent does not own this ticket.',
    };
  }

  if (!isOwnerDm) {
    const callerChat = c.sourceChatId != null ? String(c.sourceChatId).trim() : (c.chatId != null ? String(c.chatId).trim() : '');
    const ticketChat = ticket.sourceChatId != null ? String(ticket.sourceChatId).trim() : '';
    if (!callerChat || !ticketChat || callerChat !== ticketChat) {
      return {
        allowed: false,
        code: 'TICKET_ROOM_MISMATCH',
        reason: 'Cross-room ticket_update is blocked outside Owner DM.',
      };
    }
  }

  if (p.actionSpec !== undefined && p.actionSpec !== null) {
    const incomingHash = computeTicketSpecHash(p.actionSpec);
    const currentHash = ticket.approvedSpecHash || ticket.specHash || computeTicketSpecHash(ticket.actionSpec);
    if (ticket.approvedBy || status === 'in_progress') {
      return {
        allowed: false,
        code: 'ACTION_SPEC_LOCKED',
        reason: 'actionSpec is frozen after approval or execution start.',
      };
    }
    if (status === 'awaiting_approval' && ticket.approvalCardSent !== false && actorRole !== 'owner' && incomingHash !== currentHash) {
      return {
        allowed: false,
        code: 'ACTION_SPEC_LOCKED_PENDING_APPROVAL',
        reason: 'Non-owner callers cannot mutate actionSpec after the approval card has been issued.',
      };
    }
  }

  return { allowed: true, code: 'OK' };
}

/**
 * Machine-enforced scope check for `ticket_transition` & post-approval execution (SCROLL 2.16.1).
 * Prevents ticket A's execution turn from modifying ticket B's checkpoint or status.
 */
export function validateTicketTransitionScope({
  ticket,
  actorRole = 'agent',
  agentId = null,
  approvedTicketId = null,
} = {}) {
  if (!ticket || typeof ticket !== 'object') {
    return { allowed: false, code: 'TICKET_NOT_FOUND', reason: 'Missing ticket object.' };
  }
  const role = String(actorRole || 'agent').trim().toLowerCase();
  if (role === 'owner') return { allowed: true, code: 'OK' };

  if (agentId && ticket.agentId && String(agentId).trim() !== String(ticket.agentId).trim()) {
    return {
      allowed: false,
      code: 'TICKET_AGENT_MISMATCH',
      reason: 'Transition denied: agentId does not match ticket owner.',
    };
  }
  if (role === 'agent' && approvedTicketId) {
    const bound = String(approvedTicketId).trim();
    if (bound !== String(ticket.id || '').trim() && bound !== String(ticket.ticketCode || '').trim()) {
      return {
        allowed: false,
        code: 'TICKET_SCOPE_MISMATCH',
        reason: `Agent turn bound to ${bound} cannot transition unrelated ticket ${ticket.ticketCode || ticket.id}.`,
      };
    }
  }
  if (ticket.approvedBy && ticket.approvedSpecHash && ticket.actionSpec) {
    const liveHash = computeTicketSpecHash(ticket.actionSpec);
    if (liveHash !== ticket.approvedSpecHash) {
      return {
        allowed: false,
        code: 'SPEC_HASH_MISMATCH',
        reason: 'Ticket actionSpec no longer matches approvedSpecHash.',
      };
    }
  }
  return { allowed: true, code: 'OK' };
}

/**
 * Explicit exit gate for autonomous ticket/job turns (SCROLL 2.16.1).
 * Prevents hosts from auto-closing a ticket as `done` when a turn returns plain text
 * without an explicit verified completion receipt or checkpoint.
 */
export function evaluateTicketTurnExit({
  explicitDone = false,
  hasVerifiedReceipt = false,
  hasCheckpoint = false,
  hasOpenAsk = false,
  hasFailure = false,
  implicitYieldCount = 0,
  maxImplicitYields = 2,
  recoverCount = 0,
  maxRecoveries = 2,
} = {}) {
  if (explicitDone) {
    if (!hasVerifiedReceipt) {
      const nextRecover = (Number.isFinite(Number(recoverCount)) ? Math.max(0, Number(recoverCount)) : 0) + 1;
      const capRecover = Number.isFinite(Number(maxRecoveries)) ? Math.max(1, Number(maxRecoveries)) : 2;
      if (nextRecover > capRecover) {
        return {
          action: 'escalate_owner',
          code: 'RECEIPT_RECOVERY_EXHAUSTED',
          recoverCount: nextRecover,
          allowAutoClose: false,
        };
      }
      return { action: 'recover', code: 'RECEIPT_REQUIRED', recoverCount: nextRecover, allowAutoClose: false };
    }
    return { action: 'complete', code: 'VERIFIED_DONE', allowAutoClose: false };
  }
  if (hasCheckpoint) return { action: 'yield', code: 'EXPLICIT_CHECKPOINT', allowAutoClose: false };
  if (hasOpenAsk) return { action: 'wait_ask', code: 'OPEN_ASK', allowAutoClose: false };
  if (hasFailure) return { action: 'fail', code: 'EXPLICIT_FAILURE', allowAutoClose: false };

  // Bare end_turn without explicit exit contract: NEVER auto-close as done!
  const prevImplicit = Number.isFinite(Number(implicitYieldCount)) ? Math.max(0, Number(implicitYieldCount)) : 0;
  const maxAllowed = Number.isFinite(Number(maxImplicitYields)) ? Math.max(1, Number(maxImplicitYields)) : 2;
  const nextImplicit = prevImplicit + 1;
  if (nextImplicit > maxAllowed) {
    return {
      action: 'escalate_owner',
      code: 'EXPLICIT_EXIT_CONTRACT_BREACH',
      implicitYieldCount: nextImplicit,
      allowAutoClose: false,
    };
  }
  return {
    action: 'implicit_yield',
    code: 'EXPLICIT_EXIT_REQUIRED',
    implicitYieldCount: nextImplicit,
    allowAutoClose: false,
  };
}

const KIND_SET = new Set(TICKET_KINDS);
const STATUS_SET = new Set(TICKET_STATUSES);
const PRIORITY_SET = new Set(TICKET_PRIORITIES);
const APPROVER_SET = new Set(TICKET_APPROVER_ROLES);

const SECRET_KEY_RE = /(?:pass(?:word|wd|code)?|otp|pin_?code|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bearer|authorization|private[_-]?key|cookie|session[_-]?token)/i;

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g,
  /\b(?:sk|pk|rk|ghp|gho|glpat|xoxb|xoxp|AIza)[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:password|passwd|mat\s*khau|otp)\s*[:=]\s*\S+/gi,
];

export function redactTicketText(input, maxLen = 4000) {
  let out = String(input ?? '');
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[REDACTED]');
  }
  return out.length > maxLen ? `${out.slice(0, maxLen)}...` : out;
}

export function redactTicketPayload(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactTicketText(value, 2000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 60).map((item) => redactTicketPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactTicketPayload(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function normalizeTicketKind(raw, fallback = 'follow_up') {
  const s = String(raw || '').trim().toLowerCase();
  if (KIND_SET.has(s)) return s;
  if (s === 'approval' || s === 'action') return 'action_approval';
  if (s === 'escalation' || s === 'escalate') return 'handoff';
  if (s === 'bug' || s === 'feature_request' || s === 'feedback' || s === 'praise') return 'bug_feedback';
  return fallback;
}

export function normalizeTicketStatus(raw, fallback = 'open') {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'doing') return 'in_progress';
  if (s === 'resolved') return 'done';
  if (s === 'dismissed' || s === 'cancelled') return 'rejected';
  if (STATUS_SET.has(s)) return s;
  return fallback;
}

export function normalizeTicketPriority(raw, fallback = 'normal') {
  const s = String(raw || '').trim().toLowerCase();
  return PRIORITY_SET.has(s) ? s : fallback;
}

export function normalizeApproverRole(raw, kind = 'follow_up') {
  const s = String(raw || '').trim().toLowerCase();
  if (APPROVER_SET.has(s)) return s;
  return kind === 'action_approval' ? 'owner' : 'any_member';
}

export function generateTicketCode(prefix = 'TK') {
  const cleanPrefix = String(prefix || 'TK').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'TK';
  const hex = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${cleanPrefix}-${hex}`;
}

export function buildTicketIdempotencyKey({
  agentId = '',
  sourceChatId = '',
  kind = 'follow_up',
  dedupeKey = '',
  title = '',
} = {}) {
  const basis = String(dedupeKey || title || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 160);
  if (!basis) return null;
  const raw = `${String(agentId || '').trim()}|${String(sourceChatId || '').trim()}|${normalizeTicketKind(kind)}|${basis}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

/**
 * Deterministic state machine and approval authority gate.
 * Enforced in code; agents can NEVER self-approve `awaiting_approval` tickets or close human handoffs.
 */
export function canTransitionTicket({
  ticket,
  nextStatus,
  actorRole = 'agent',
  actorId = null,
  hasReceipt = false,
} = {}) {
  if (!ticket || typeof ticket !== 'object') {
    return { allowed: false, code: 'TICKET_NOT_FOUND', reason: 'Missing ticket object.' };
  }
  const from = normalizeTicketStatus(ticket.status, 'open');
  const to = normalizeTicketStatus(nextStatus, '');
  if (!to || !STATUS_SET.has(to)) {
    return { allowed: false, code: 'INVALID_STATUS', reason: `Invalid target status: ${nextStatus}` };
  }
  const role = String(actorRole || 'agent').trim().toLowerCase();
  const kind = normalizeTicketKind(ticket.kind, 'follow_up');
  const approverRole = normalizeApproverRole(ticket.approverRole, kind);

  // Owners hold full lifecycle control across all ticket kinds and states.
  if (role === 'owner') {
    return { allowed: true, from, to, via: 'owner_authority' };
  }

  // System timers & post-approval runtime finalizer (never self-approves awaiting_approval).
  if (role === 'system') {
    if (from === 'awaiting_approval' && to === 'expired') {
      return { allowed: true, from, to, via: 'system_expiry' };
    }
    if (from === 'in_progress' && to === 'done' && ticket.approvedBy && hasReceipt) {
      return { allowed: true, from, to, via: 'system_post_approval_receipt' };
    }
    return { allowed: false, code: 'SYSTEM_TRANSITION_DENIED', reason: `System cannot move ${from} -> ${to}.` };
  }

  // Agents have strictly bounded transitions and ZERO approval power.
  if (role === 'agent') {
    if (from === 'awaiting_approval') {
      return {
        allowed: false,
        code: 'AGENT_CANNOT_SELF_APPROVE',
        reason: 'Agents cannot approve, reject, or bypass awaiting_approval tickets.',
      };
    }
    if (to === 'rejected' || to === 'expired') {
      return {
        allowed: false,
        code: 'AGENT_CANNOT_DECIDE',
        reason: 'Only authorized humans may reject tickets.',
      };
    }
    if (kind === 'handoff' && to === 'done') {
      return {
        allowed: false,
        code: 'AGENT_CANNOT_CLOSE_HANDOFF',
        reason: 'Human handoff tickets must be closed by an owner or assigned operator.',
      };
    }
    if (to === 'done') {
      if (kind === 'action_approval') {
        if (!ticket.approvedBy) {
          return {
            allowed: false,
            code: 'APPROVAL_REQUIRED',
            reason: 'action_approval ticket cannot be marked done without human approval.',
          };
        }
        if (!hasReceipt) {
          return {
            allowed: false,
            code: 'RECEIPT_REQUIRED',
            reason: 'action_approval ticket requires a recorded execution receipt before closing as done.',
          };
        }
        return { allowed: true, from, to, via: 'agent_post_approval_receipt' };
      }
      return {
        allowed: false,
        code: 'AGENT_CLOSE_RESTRICTED',
        reason: 'Only verified post-approval action tickets may be closed automatically by an agent.',
      };
    }
    if (from === 'open' && to === 'in_progress') {
      return { allowed: true, from, to, via: 'agent_work_start' };
    }
    if (from === 'in_progress' && to === 'in_progress') {
      if (kind === 'action_approval' && !ticket.approvedBy) {
        return {
          allowed: false,
          code: 'APPROVAL_REQUIRED',
          reason: 'action_approval ticket cannot be checkpointed without human approval.',
        };
      }
      return { allowed: true, from, to, via: 'agent_checkpoint' };
    }
    return {
      allowed: false,
      code: 'AGENT_TRANSITION_DENIED',
      reason: `Agent cannot transition ${kind} ticket from ${from} -> ${to}.`,
    };
  }

  // Human members / admins
  if (role === 'admin' || role === 'member') {
    if (from === 'awaiting_approval') {
      if (approverRole === 'owner') {
        return {
          allowed: false,
          code: 'OWNER_APPROVAL_REQUIRED',
          reason: 'This ticket requires explicit Owner approval.',
        };
      }
      if (approverRole === 'admin' && role !== 'admin') {
        return {
          allowed: false,
          code: 'ADMIN_APPROVAL_REQUIRED',
          reason: 'This ticket requires Admin or Owner approval.',
        };
      }
      if (to === 'in_progress' || to === 'done' || to === 'rejected') {
        return { allowed: true, from, to, via: `${role}_approval` };
      }
    }
    if (['open', 'in_progress', 'done'].includes(from) && ['open', 'in_progress', 'done'].includes(to)) {
      return { allowed: true, from, to, via: `${role}_workflow`, actorId };
    }
    if (role === 'admin' && to === 'rejected') {
      return { allowed: true, from, to, via: 'admin_reject' };
    }
    return {
      allowed: false,
      code: 'MEMBER_TRANSITION_DENIED',
      reason: `Role ${role} cannot transition ticket from ${from} -> ${to}.`,
    };
  }

  return { allowed: false, code: 'UNKNOWN_ACTOR_ROLE', reason: `Unsupported actorRole: ${actorRole}` };
}

/**
 * Audience-safe projection for `ticket_list`:
 * - Owner DM receives full records across the workspace.
 * - Group/external callers ONLY receive tickets belonging to the exact `chatId`,
 *   with internal notes, action specs, and execution secrets stripped.
 */
export function projectTicketForAudience(ticket, { isOwner = false, isGroup = false, chatId = null } = {}) {
  if (!ticket || typeof ticket !== 'object') return null;
  if (isOwner && !isGroup) {
    return { ...ticket };
  }
  const reqChat = chatId !== null && chatId !== undefined ? String(chatId).trim() : '';
  const ticketChat = ticket.sourceChatId !== null && ticket.sourceChatId !== undefined ? String(ticket.sourceChatId).trim() : '';
  if (!reqChat || !ticketChat || reqChat !== ticketChat) {
    return null;
  }
  return {
    id: ticket.id,
    ticketCode: ticket.ticketCode,
    kind: ticket.kind,
    status: ticket.status,
    priority: ticket.priority,
    title: ticket.title,
    requesterName: ticket.requesterName || null,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    expiresAt: ticket.expiresAt || null,
  };
}

/**
 * Generic owner-presence action gate for high-impact actions requested in multi-user rooms.
 * Policies:
 *   - `owner_or_approve` (default): Owner in room commanding directly -> allow (+ audit ticket);
 *     non-owner in room with owner present -> require_approval (`action_approval` ticket);
 *     room without owner -> deny (`handoff` ticket only).
 *   - `always_approve`: Every group request (even from owner) requires explicit ticket approval.
 *   - `owner_dm_only`: Disallow completely inside any group.
 */
export function evaluateGroupOwnerActionGate({
  isGroup = false,
  isOwnerSender = false,
  ownerInRoom = false,
  policy = 'owner_or_approve',
} = {}) {
  if (!isGroup) {
    if (isOwnerSender) {
      return {
        decision: 'allow',
        mode: 'owner_dm',
        recordAuditTicket: true,
        reason: 'Direct owner conversation.',
      };
    }
    return {
      decision: 'require_approval',
      mode: 'external_dm_approval',
      suggestedTicketKind: 'action_approval',
      approverRole: 'owner',
      reason: 'External direct message requires owner approval.',
    };
  }

  const normPolicy = String(policy || 'owner_or_approve').trim().toLowerCase();
  if (normPolicy === 'owner_dm_only') {
    return {
      decision: 'deny',
      mode: 'group_blocked',
      suggestedTicketKind: 'handoff',
      reason: 'This action is restricted to Owner DM.',
    };
  }

  if (!ownerInRoom) {
    return {
      decision: 'deny',
      mode: 'owner_not_in_room',
      suggestedTicketKind: 'handoff',
      reason: 'Owner is not verified as a member of this group.',
    };
  }

  if (normPolicy === 'always_approve') {
    return {
      decision: 'require_approval',
      mode: 'owner_in_room_explicit_approval',
      suggestedTicketKind: 'action_approval',
      approverRole: 'owner',
      reason: 'Policy requires explicit approval ticket even when owner is present.',
    };
  }

  if (isOwnerSender) {
    return {
      decision: 'allow',
      mode: 'owner_in_room_direct',
      recordAuditTicket: true,
      reason: 'Owner is verified in this room and issued the command directly.',
    };
  }

  return {
    decision: 'require_approval',
    mode: 'owner_in_room_approval',
    suggestedTicketKind: 'action_approval',
    approverRole: 'owner',
    reason: 'Owner is present in this room; create an action_approval ticket for 1-tap owner sign-off.',
  };
}
