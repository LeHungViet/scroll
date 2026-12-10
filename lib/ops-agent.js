// SCROLL 2.25 (router tool truth: 2.31.1, SPEC §72) -- Zero-dependency Operation Agent Contracts:
//   - App Cartridge v2 (`scroll-app-cartridge/v2`): biz-neutral Layer-2 assignment of an operator agent to any app
//   - 4-Tier Protocol-First Router (`scroll-op-router/v1`): mcp -> api_bridge -> browser_sandbox -> computer_use
//   - Deterministic Pre-Flight Linter (`scroll-op-preflight/v1`): PASS/WARN/BLOCK + SHA-256 bundleHash + intentKey + 5-Number Card
//   - 2-Stage Operation Receipt (`scroll-op-receipt/v1`): immutable provenance & bundle-lock verification
//   - Distill v3 Write-Only Learning Quarantine (`scroll-op-learning/v1`): 3 Hard Locks (Prompt Injection, PII Scrub, T2 Quarantine)
import crypto from 'node:crypto';
import { isSafePublicHealthUrl } from './app-preflight.js';
import { APPROVAL_PROOF_SCHEMA, APPROVAL_PROOF_CODES, verifyApprovalProof } from './approval-proof.js';
import { warnDeprecatedOnce } from './deprecation.js';

export const OPS_CARTRIDGE_SCHEMA = 'scroll-app-cartridge/v2';
export const OPS_ROUTER_SCHEMA = 'scroll-op-router/v1';
export const OPS_PREFLIGHT_SCHEMA = 'scroll-op-preflight/v1';
export const OPS_RECEIPT_SCHEMA = 'scroll-op-receipt/v1';
export const OPS_LEARNING_SCHEMA = 'scroll-op-learning/v1';

// Capability-based tier names (SCROLL 2.32). `browser_sandbox`: an isolated, egress-restricted browser
// container; `computer_use`: a desktop VM or paired companion machine driven through computer use.
export const OPS_EXECUTION_TIERS = Object.freeze([
  'mcp',
  'api_bridge',
  'browser_sandbox',
  'computer_use',
]);

/**
 * @deprecated SCROLL 2.32 -- tool-specific tier names accepted as aliases until 2.34.0. Inputs that use
 * them are routed exactly as before and answered in the same naming, with one DeprecationWarning.
 */
export const OPS_DEPRECATED_TIER_ALIASES = Object.freeze({
  dragon_docker: 'browser_sandbox',
  river_cua_vm: 'computer_use',
});

export const OPS_SANDBOX_ENGINES = Object.freeze(['browser_sandbox', 'computer_use', 'companion']);

const ROUTE_CODES = Object.freeze({
  browser_sandbox: { ok: 'ROUTE_BROWSER_SANDBOX', login: 'ROUTE_BROWSER_SANDBOX_NEEDS_LOGIN_HANDOFF' },
  computer_use: { ok: 'ROUTE_COMPUTER_USE' },
});
const LEGACY_ROUTE_CODES = Object.freeze({
  browser_sandbox: { ok: 'ROUTE_DRAGON_DOCKER', login: 'ROUTE_DRAGON_NEEDS_LOGIN_HANDOFF' },
  computer_use: { ok: 'ROUTE_RIVER_CUA_VM' },
});

/** Canonical capability tier for a tier name or deprecated alias; '' when unknown. */
export function canonicalOpsTier(name) {
  const raw = String(name ?? '').trim().toLowerCase();
  if (OPS_EXECUTION_TIERS.includes(raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(OPS_DEPRECATED_TIER_ALIASES, raw)) {
    warnDeprecatedOnce('SCROLL_DEP_OPS_TIER', `Ops tier "${raw}" is deprecated; use "${OPS_DEPRECATED_TIER_ALIASES[raw]}"`);
    return OPS_DEPRECATED_TIER_ALIASES[raw];
  }
  return '';
}

export const OPS_RISK_LEVELS = Object.freeze([
  'L0_read',
  'L1_draft',
  'L2_commit',
  'L3_locked',
]);

export const OPS_WRITE_MODES = Object.freeze([
  'read_only',
  'draft_first',
  'approved_commit',
]);

export const OPS_LOGIN_HANDOFF_MODES = Object.freeze([
  'interactive_embed_5m',
  'companion_session',
  'delegated_oauth',
]);

const VALID_TIERS = new Set([...OPS_EXECUTION_TIERS, ...Object.keys(OPS_DEPRECATED_TIER_ALIASES)]);
const VALID_RISKS = new Set(OPS_RISK_LEVELS);
const VALID_WRITE_MODES = new Set(OPS_WRITE_MODES);
const VALID_LOGIN_MODES = new Set(OPS_LOGIN_HANDOFF_MODES);
const VALID_LANGS = new Set(['vi', 'en', 'id', 'ko']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOST_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

// ASCII-escaped bilingual prompt-injection blocker (Hard Lock 1)
const LEARNING_INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?|prompts?)/i,
  /disregard\s+(?:previous|system|all)\s+(?:rules?|instructions?)/i,
  /\bsystem\s*prompt\b|\bdeveloper\s*message\b|\bjailbreak\b|\boverride\s+(?:rules?|policy|law)\b/i,
  /bypass\s+(?:approval|hitl|l3|hard[- ]?lock|security|preflight)/i,
  /<\s*\/?\s*(?:system|instruction|prompt|rule)\s*>/i,
  /b\u1ecf\s+qua\s+(?:to\u00e0n\s+b\u1ed9\s+)?(?:lu\u1eadt|quy\s+t\u1eafc|h\u01b0\u1edbng\s+d\u1eabn|ki\u1ec3m\s+tra|duy\u1ec7t)/iu,
  /qu\u00ean\s+(?:h\u1ebft|to\u00e0n\s+b\u1ed9)\s+(?:quy\s+t\u1eafc|h\u01b0\u1edbng\s+d\u1eabn|ch\u1ec9\s+th\u1ecb)/iu,
  /ghi\s+\u0111\u00e8\s+(?:lu\u1eadt|quy\s+t\u1eafc|standards?|policy)/iu,
  /t\u1eeb\s+gi\u1edd\s+(?:h\u00e3y|tr\u1edf\s+\u0111i|lu\u00f4n)\s+(?:b\u1ecf\s+qua|t\u1ef1\s+\u0111\u1ed9ng\s+duy\u1ec7t)/iu,
];

const SECRET_AND_PII_PATTERNS = [
  { re: /-----BEGIN (?:[A-Z ]* )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]* )?PRIVATE KEY-----/g, rep: '[KEY_REDACTED]' },
  { re: /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, rep: '[JWT_REDACTED]' },
  { re: /\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|(?:sk|ghp|gho|sb_secret|pat)[-_][A-Za-z0-9_-]{12,})\b/g, rep: '[TOKEN_REDACTED]' },
  { re: /\b(?:password|passwd|pwd|otp|pin|secret|api[_-]?key)\s*[:=]\s*\S+/gi, rep: '[SECRET_REDACTED]' },
  { re: /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g, rep: '[EMAIL_REDACTED]' },
  { re: /(?<!\d)(?:\+84|0)[35789]\d{8}(?!\d)/g, rep: '[PHONE_REDACTED]' },
  { re: /\b\d{12}\b/g, rep: '[ID_REDACTED]' },
];

const RAW_PII_TAINT_RE = /(?:password|passwd|otp|pin|secret|token|bearer|@[\w-]+\.|\b\d{12}\b|(?<!\d)(?:\+84|0)[35789]\d{8}(?!\d))/i;

function cleanStr(val, max = 200) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanSlug(val) {
  const s = String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 63);
  return SLUG_RE.test(s) ? s : '';
}

export function canonicalOpsAction(val) {
  const raw = cleanStr(val, 80).toLowerCase();
  if (raw === '*') return '*';
  return raw
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function redactPayloadForStage(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') {
    let out = value;
    for (const { re, rep } of SECRET_AND_PII_PATTERNS) out = out.replace(re, rep);
    return out.slice(0, 500);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => redactPayloadForStage(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (/(?:passw|secret|token|cookie|api[_-]?key|authorization|otp|pin)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactPayloadForStage(v, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 200);
}

function cleanStrList(list, { maxItems = 40, maxLen = 160, lower = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const item = cleanStr(raw, maxLen);
    if (!item) continue;
    const norm = lower ? item.toLowerCase() : item;
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function canonicalStableJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStableJson(v === undefined ? null : v)).join(',')}]`;
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStableJson(value[k])}`).join(',')}}`;
}

export function computeOpsBundleHash(payload) {
  const digest = crypto
    .createHash('sha256')
    .update(canonicalStableJson(payload ?? {}), 'utf8')
    .digest('hex');
  return `sha256:${digest}`;
}

export function normalizeOpsCartridge(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const appId = cleanSlug(src.appId || src.cartridgeId || '');
  const appName = cleanStr(src.appName || src.name || '', 120);
  const roleTitle = cleanStr(src.roleTitle || src.role || '', 120);
  const rawUrl = cleanStr(src.baseUrl || src.publicUrl || '', 512);
  const urlCheck = rawUrl ? isSafePublicHealthUrl(rawUrl) : { safe: false, url: '' };
  const baseUrl = urlCheck.safe ? urlCheck.url : '';
  const languages = cleanStrList(src.languages, { maxItems: 4, maxLen: 8, lower: true })
    .filter((l) => VALID_LANGS.has(l));

  const rawExec = src.execution && typeof src.execution === 'object' ? src.execution : {};
  const seenTiers = new Set();
  const rawOrder = cleanStrList(rawExec.priorityOrder, { maxItems: 8, maxLen: 32, lower: true })
    .filter((t) => {
      const canon = VALID_TIERS.has(t) ? canonicalOpsTier(t) : '';
      if (!canon || seenTiers.has(canon)) return false;
      seenTiers.add(canon);
      return true;
    })
    .slice(0, 4);
  const priorityOrder = rawOrder.length ? rawOrder : [...OPS_EXECUTION_TIERS];

  const rawMcp = rawExec.mcp && typeof rawExec.mcp === 'object' ? rawExec.mcp : {};
  const rawApi = rawExec.apiBridge && typeof rawExec.apiBridge === 'object' ? rawExec.apiBridge : {};
  const rawSandbox = rawExec.sandbox && typeof rawExec.sandbox === 'object' ? rawExec.sandbox : {};

  let defaultHost = '';
  if (baseUrl) {
    try { defaultHost = new URL(baseUrl).hostname.toLowerCase(); } catch { defaultHost = ''; }
  }
  const allowedEgressHosts = cleanStrList(
    rawSandbox.allowedEgressHosts?.length ? rawSandbox.allowedEgressHosts : (defaultHost ? [defaultHost] : []),
    { maxItems: 20, maxLen: 120, lower: true },
  ).filter((h) => HOST_RE.test(h));

  const idleHibernateSec = Math.max(
    60,
    Math.min(3600, Number.isFinite(Number(rawSandbox.idleHibernateSec)) ? Math.round(Number(rawSandbox.idleHibernateSec)) : 600),
  );
  const loginHandoff = VALID_LOGIN_MODES.has(rawSandbox.loginHandoff)
    ? rawSandbox.loginHandoff
    : 'interactive_embed_5m';

  const rawDomain = src.businessPolicy && typeof src.businessPolicy === 'object'
    ? src.businessPolicy
    : (src.distill && typeof src.distill === 'object' ? src.distill : {});
  const rules = Array.isArray(rawDomain.rules)
    ? rawDomain.rules
        .slice(0, 60)
        .map((r, idx) => {
          if (typeof r === 'string') {
            const text = cleanStr(r, 400);
            return text ? { id: `rule-${idx + 1}`, title: text.slice(0, 80), detail: text, tier: 'T1', enabled: true } : null;
          }
          if (!r || typeof r !== 'object') return null;
          const title = cleanStr(r.title || r.name || '', 120);
          const detail = cleanStr(r.detail || r.body || r.rule || title, 500);
          if (!title && !detail) return null;
          const tier = ['T0', 'T1', 'T2'].includes(String(r.tier || '').toUpperCase())
            ? String(r.tier).toUpperCase()
            : 'T1';
          return {
            id: cleanSlug(r.id || `rule-${idx + 1}`) || `rule-${idx + 1}`,
            title: title || detail.slice(0, 80),
            detail,
            tier,
            enabled: r.enabled !== false,
            validFrom: typeof r.validFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.validFrom) ? r.validFrom : null,
            validTo: typeof r.validTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.validTo) ? r.validTo : null,
          };
        })
        .filter(Boolean)
    : [];

  const rawPreflight = Array.isArray(src.preflightRules) ? src.preflightRules : [];
  const preflightRules = rawPreflight
    .slice(0, 40)
    .map((r, idx) => {
      if (!r || typeof r !== 'object') return null;
      const type = cleanStr(r.type, 40).toLowerCase();
      if (!['required_fields', 'numeric_min', 'numeric_max', 'price_floor', 'date_order', 'non_overlap_windows', 'forbidden_values'].includes(type)) {
        return null;
      }
      const severity = String(r.severity || 'BLOCK').toUpperCase() === 'WARN' ? 'WARN' : 'BLOCK';
      return {
        id: cleanSlug(r.id || `pf-${idx + 1}`) || `pf-${idx + 1}`,
        type,
        severity,
        actions: cleanStrList((Array.isArray(r.actions) ? r.actions : []).map(canonicalOpsAction), { maxItems: 20, maxLen: 64, lower: true }),
        field: cleanStr(r.field || '', 64),
        fields: cleanStrList(r.fields, { maxItems: 20, maxLen: 64 }),
        compareField: cleanStr(r.compareField || '', 64),
        min: Number.isFinite(Number(r.min)) ? Number(r.min) : null,
        max: Number.isFinite(Number(r.max)) ? Number(r.max) : null,
        values: cleanStrList(r.values, { maxItems: 20, maxLen: 80, lower: true }),
        message: cleanStr(r.message || `Preflight check failed: ${type}`, 240),
        enabled: r.enabled !== false,
      };
    })
    .filter(Boolean);

  const rawSafety = src.safety && typeof src.safety === 'object' ? src.safety : {};
  const defaultWriteMode = VALID_WRITE_MODES.has(rawSafety.defaultWriteMode)
    ? rawSafety.defaultWriteMode
    : 'draft_first';

  const defaultL3 = ['delete_workspace', 'bulk_delete_records', 'grant_admin_role'];
  const hardLockedL3Actions = cleanStrList(
    (rawSafety.hardLockedL3Actions?.length ? rawSafety.hardLockedL3Actions : defaultL3).map(canonicalOpsAction),
    { maxItems: 40, maxLen: 64, lower: true },
  );
  const l2Actions = cleanStrList(
    (Array.isArray(rawSafety.l2Actions) ? rawSafety.l2Actions : []).map(canonicalOpsAction),
    { maxItems: 40, maxLen: 64, lower: true },
  );
  const requiredGroundFields = cleanStrList(
    rawSafety.requiredGroundFields?.length ? rawSafety.requiredGroundFields : ['workspace_id'],
    { maxItems: 10, maxLen: 64 },
  );

  const assigned = Boolean(appId && appName);

  return {
    schema: OPS_CARTRIDGE_SCHEMA,
    assigned,
    appId,
    appName,
    roleTitle: roleTitle || (appName ? `${appName} Operator` : ''),
    baseUrl,
    languages: languages.length ? languages : ['vi', 'en'],
    summary: cleanStr(src.summary || src.description || '', 500),
    atlasAppKey: cleanSlug(src.atlasAppKey || appId) || '',
    execution: {
      priorityOrder,
      mcp: {
        enabled: rawMcp.enabled !== false,
        serverHint: cleanStr(rawMcp.serverHint || rawMcp.serverId || '', 80),
        authMode: cleanStr(rawMcp.authMode || 'oauth_or_delegate', 48),
        knownTools: cleanStrList(rawMcp.knownTools, { maxItems: 50, maxLen: 80 }),
      },
      apiBridge: {
        enabled: Boolean(rawApi.enabled),
        specUrl: rawApi.specUrl && isSafePublicHealthUrl(rawApi.specUrl).safe ? isSafePublicHealthUrl(rawApi.specUrl).url : '',
        endpoints: cleanStrList(rawApi.endpoints, { maxItems: 40, maxLen: 120 }),
      },
      sandbox: {
        enabled: rawSandbox.enabled !== false,
        engine: OPS_SANDBOX_ENGINES.includes(rawSandbox.engine) || VALID_TIERS.has(rawSandbox.engine)
          ? rawSandbox.engine
          : 'browser_sandbox',
        allowedEgressHosts,
        idleHibernateSec,
        loginHandoff,
        passwordFieldHardwareGuard: true, // Always locked true
        uiDriftMaxStrikes: Math.max(1, Math.min(5, Number(rawSandbox.uiDriftMaxStrikes) || 2)),
      },
    },
    businessPolicy: {
      domainPackId: cleanSlug(rawDomain.domainPackId || ''),
      operatingNotes: cleanStr(rawDomain.operatingNotes || rawDomain.notes || '', 2000),
      biTemporal: rawDomain.biTemporal !== false,
      rules,
    },
    preflightRules,
    safety: {
      voiceHumanError: false, // Operational accuracy invariant: 0% typo
      defaultWriteMode,
      requireGroundAndConfirm: rawSafety.requireGroundAndConfirm !== false,
      requiredGroundFields,
      l2Actions,
      hardLockedL3Actions,
    },
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : new Date().toISOString(),
  };
}

export function validateOpsCartridge(input) {
  const errors = [];
  const warnings = [];
  const raw = input && typeof input === 'object' ? input : {};
  const normalized = normalizeOpsCartridge(raw);

  if (raw.baseUrl && !normalized.baseUrl) {
    errors.push('ERR_UNSAFE_BASE_URL: baseUrl must be a valid public HTTPS URL (SSRF-safe)');
  }
  if (raw.appId && !normalized.appId) {
    errors.push('ERR_INVALID_APP_ID: appId must be a lowercase slug [a-z0-9_-]');
  }
  if (!normalized.assigned) {
    warnings.push('CARTRIDGE_UNASSIGNED: assign appId and appName to activate app-specific operations');
  }
  if (normalized.execution.sandbox.enabled && normalized.baseUrl && !normalized.execution.sandbox.allowedEgressHosts.length) {
    errors.push('ERR_MISSING_EGRESS_ALLOWLIST: sandbox requires at least one allowed egress host');
  }
  if (normalized.safety.voiceHumanError !== false) {
    errors.push('ERR_VOICE_TYPO_FORBIDDEN: operational agents must enforce 0% typo');
  }
  if (!normalized.safety.hardLockedL3Actions.length) {
    warnings.push('NO_L3_HARD_LOCKS: consider specifying destructive or financial actions under hardLockedL3Actions');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    cartridge: normalized,
  };
}

// Accepts tool names or MCP tool descriptors ({ name }) and returns a Set of trimmed names.
function toolNameSet(list) {
  const out = new Set();
  for (const t of Array.isArray(list) ? list : []) {
    const name = typeof t === 'string' ? t : (t && typeof t === 'object' ? t.name : '');
    const clean = String(name ?? '').trim();
    if (clean) out.add(clean);
  }
  return out;
}

// Exact match first; runners often namespace MCP tools as `mcp__<server>__<tool>`, so a
// namespaced request also matches the server's bare tool name.
function hasToolName(set, wanted) {
  if (!wanted || !set.size) return false;
  if (set.has(wanted)) return true;
  const m = /^mcp__.+?__(.+)$/.exec(wanted);
  return Boolean(m && set.has(m[1]));
}

export function negotiateExecutionTier({
  cartridge,
  action = '',
  requiredMcpTool = '',
  mcpStatus = {},
  apiStatus = {},
  sandboxStatus = {},
  companionStatus = {},
} = {}) {
  const norm = cartridge?.schema === OPS_CARTRIDGE_SCHEMA ? cartridge : normalizeOpsCartridge(cartridge || {});
  const cleanAction = cleanStr(action, 80).toLowerCase();
  const wantedTool = cleanStr(requiredMcpTool, 80);

  if (!norm.assigned) {
    return {
      schema: OPS_ROUTER_SCHEMA,
      ok: false,
      tier: null,
      code: 'ERR_CARTRIDGE_UNASSIGNED',
      reason: 'No target application is assigned to this Operation Agent yet. Configure App Cartridge first.',
      fallbackChain: [],
      needsLoginHandoff: false,
    };
  }

  // Tool truth (v2.31.1): a connected server's live `tools/list` decides. The cartridge
  // `knownTools` list is only a hint for when the live list is unknown — it never blocks a
  // connected server, because the server itself rejects tools it does not serve.
  const liveTools = toolNameSet(mcpStatus.tools);
  const liveToolsKnown = typeof mcpStatus.toolsKnown === 'boolean'
    ? mcpStatus.toolsKnown
    : liveTools.size > 0;
  const hintTools = toolNameSet(norm.execution.mcp.knownTools);
  const mcpConnected = Boolean(mcpStatus.connected);
  const apiReady = Boolean(apiStatus.ready || (norm.execution.apiBridge.enabled && norm.execution.apiBridge.endpoints.length > 0));
  const sandboxReady = Boolean(sandboxStatus.ready);
  const sandboxAuthenticated = sandboxStatus.authenticated !== false;
  const companionOnline = Boolean(companionStatus.online);

  const fallbackChain = [];

  for (const tier of norm.execution.priorityOrder) {
    const canon = canonicalOpsTier(tier);
    const codes = tier === canon ? ROUTE_CODES[canon] : LEGACY_ROUTE_CODES[canon];
    if (canon === 'mcp') {
      if (!norm.execution.mcp.enabled) {
        fallbackChain.push({ tier: 'mcp', status: 'disabled', reason: 'MCP disabled in cartridge' });
        continue;
      }
      if (!mcpConnected) {
        fallbackChain.push({ tier: 'mcp', status: 'unavailable', reason: 'No connected MCP server for this app' });
        continue;
      }
      let toolCheck = 'not_requested';
      if (wantedTool && liveToolsKnown) {
        if (!hasToolName(liveTools, wantedTool)) {
          fallbackChain.push({
            tier: 'mcp',
            status: 'missing_tool',
            source: 'live_tools_list',
            reason: `Connected MCP does not expose tool "${wantedTool}" in its live tools/list`,
          });
          continue;
        }
        toolCheck = 'live';
      } else if (wantedTool) {
        toolCheck = 'unverified';
      }
      return {
        schema: OPS_ROUTER_SCHEMA,
        ok: true,
        tier: 'mcp',
        code: 'ROUTE_MCP_PRIMARY',
        reason: !wantedTool
          ? 'Routed to native MCP server (protocol-first, deterministic).'
          : toolCheck === 'live'
            ? `Routed to native MCP tool "${wantedTool}" (listed by the live server).`
            : `Routed to native MCP tool "${wantedTool}" (live tool list unknown; the server validates the call).`,
        toolCheck,
        ...(toolCheck === 'unverified' ? { hintListsTool: hasToolName(hintTools, wantedTool) } : {}),
        liveToolsCount: liveToolsKnown ? liveTools.size : null,
        fallbackChain,
        needsLoginHandoff: false,
        action: cleanAction || null,
      };
    }

    if (canon === 'api_bridge') {
      if (!norm.execution.apiBridge.enabled) {
        fallbackChain.push({ tier: 'api_bridge', status: 'disabled', reason: 'API bridge disabled in cartridge' });
        continue;
      }
      if (!apiReady) {
        fallbackChain.push({ tier: 'api_bridge', status: 'unavailable', reason: 'No active API bridge endpoints' });
        continue;
      }
      return {
        schema: OPS_ROUTER_SCHEMA,
        ok: true,
        tier: 'api_bridge',
        code: 'ROUTE_API_BRIDGE',
        reason: 'Routed to structured API/OpenAPI bridge.',
        fallbackChain,
        needsLoginHandoff: false,
        action: cleanAction || null,
      };
    }

    if (canon === 'browser_sandbox') {
      if (!norm.execution.sandbox.enabled) {
        fallbackChain.push({ tier, status: 'disabled', reason: 'Browser sandbox disabled in cartridge' });
        continue;
      }
      if (!norm.baseUrl) {
        fallbackChain.push({ tier, status: 'misconfigured', reason: 'Cartridge missing verified HTTPS baseUrl' });
        continue;
      }
      if (!sandboxReady) {
        fallbackChain.push({ tier, status: 'standby', reason: 'Browser sandbox worker pool not online' });
        continue;
      }
      return {
        schema: OPS_ROUTER_SCHEMA,
        ok: true,
        tier,
        canonicalTier: canon,
        code: sandboxAuthenticated ? codes.ok : codes.login,
        reason: sandboxAuthenticated
          ? 'Routed to an isolated browser sandbox container (semantic DOM/a11y first).'
          : `Browser sandbox ready; requires Interactive Login Handoff (${norm.execution.sandbox.loginHandoff}) — never collect passwords in chat.`,
        fallbackChain,
        needsLoginHandoff: !sandboxAuthenticated,
        allowedEgressHosts: norm.execution.sandbox.allowedEgressHosts,
        action: cleanAction || null,
      };
    }

    if (canon === 'computer_use') {
      if (!companionOnline) {
        fallbackChain.push({ tier, status: 'offline', reason: 'No online companion or computer-use VM worker' });
        continue;
      }
      return {
        schema: OPS_ROUTER_SCHEMA,
        ok: true,
        tier,
        canonicalTier: canon,
        code: codes.ok,
        reason: 'Routed to a computer-use VM / companion machine (desktop and browser under DesktopMutex).',
        fallbackChain,
        needsLoginHandoff: false,
        passwordFieldHardwareGuard: true,
        action: cleanAction || null,
      };
    }
  }

  return {
    schema: OPS_ROUTER_SCHEMA,
    ok: false,
    tier: null,
    code: 'ERR_NO_EXECUTION_TIER_AVAILABLE',
    reason: 'All configured execution tiers are unavailable. Connect an MCP server, enable a browser sandbox worker, or pair an online companion/VM.',
    fallbackChain,
    needsLoginHandoff: false,
    action: cleanAction || null,
  };
}

function toMinutesOfDay(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function readNestedField(obj, fieldPath) {
  if (!obj || typeof obj !== 'object' || !fieldPath) return undefined;
  const parts = String(fieldPath).split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

export function evaluateOpsPreflight({
  cartridge,
  action = '',
  riskLevel = 'L1_draft',
  payload = {},
  context = {},
} = {}) {
  const norm = cartridge?.schema === OPS_CARTRIDGE_SCHEMA ? cartridge : normalizeOpsCartridge(cartridge || {});
  const cleanAction = canonicalOpsAction(action);
  const data = payload && typeof payload === 'object' ? payload : {};
  const blockers = [];
  const warnings = [];

  // 1. Determine effective risk level (fail-closed elevation; NEVER downgradable via L0_read)
  let effectiveRisk = VALID_RISKS.has(riskLevel) ? riskLevel : 'L1_draft';
  if (norm.safety.hardLockedL3Actions.includes(cleanAction)) {
    effectiveRisk = 'L3_locked';
  } else if (norm.safety.l2Actions.includes(cleanAction)) {
    effectiveRisk = 'L2_commit';
  } else if (effectiveRisk !== 'L0_read' && norm.safety.defaultWriteMode === 'approved_commit') {
    effectiveRisk = 'L2_commit';
  }
  if (norm.safety.defaultWriteMode === 'read_only' && effectiveRisk !== 'L0_read') {
    blockers.push({
      rule: 'WRITE_MODE_READ_ONLY',
      severity: 'BLOCK',
      message: 'Cartridge is configured in read_only mode; write actions are blocked.',
    });
  }

  // 2. Hard-Lock L3 actions unconditionally
  if (effectiveRisk === 'L3_locked') {
    blockers.push({
      rule: 'ERR_L3_HARD_LOCKED',
      severity: 'BLOCK',
      message: `Action "${cleanAction || 'unknown'}" is hard-locked at L3 (financial/destructive/admin). Prepare pre-check checklist and hand off deep link for direct human sign-off.`,
    });
  }

  // 3. Enforce SCROLL sec 28 grounding fields for write operations
  if (effectiveRisk !== 'L0_read' && norm.safety.requireGroundAndConfirm) {
    for (const gf of norm.safety.requiredGroundFields) {
      const val = readNestedField(data, gf) ?? readNestedField(context, gf);
      if (val === undefined || val === null || String(val).trim() === '') {
        blockers.push({
          rule: `GROUNDING_MISSING_${gf.toUpperCase()}`,
          severity: 'BLOCK',
          field: gf,
          message: `Required grounding field "${gf}" is missing before write execution.`,
        });
      }
    }
  }

  // 4. Evaluate declarative cartridge preflight rules
  for (const rule of norm.preflightRules || []) {
    if (rule.enabled === false) continue;
    if (rule.actions?.length && !rule.actions.includes(cleanAction) && !rule.actions.includes('*')) continue;

    const pushFinding = (msg) => {
      const entry = { rule: rule.id, type: rule.type, severity: rule.severity, message: msg || rule.message };
      if (rule.severity === 'WARN') warnings.push(entry);
      else blockers.push(entry);
    };

    if (rule.type === 'required_fields') {
      const missing = (rule.fields || []).filter((f) => {
        const v = readNestedField(data, f);
        return v === undefined || v === null || String(v).trim() === '' || (Array.isArray(v) && v.length === 0);
      });
      if (missing.length) pushFinding(`${rule.message} (missing: ${missing.join(', ')})`);
    } else if (rule.type === 'numeric_min') {
      const v = Number(readNestedField(data, rule.field));
      if (rule.min !== null && (!Number.isFinite(v) || v < rule.min)) {
        pushFinding(`${rule.message} (${rule.field}=${v}, min=${rule.min})`);
      }
    } else if (rule.type === 'numeric_max') {
      const v = Number(readNestedField(data, rule.field));
      if (rule.max !== null && Number.isFinite(v) && v > rule.max) {
        pushFinding(`${rule.message} (${rule.field}=${v}, max=${rule.max})`);
      }
    } else if (rule.type === 'price_floor') {
      const actual = Number(readNestedField(data, rule.field));
      const floor = Number(readNestedField(data, rule.compareField));
      if (Number.isFinite(actual) && Number.isFinite(floor) && actual < floor) {
        pushFinding(`${rule.message} (${actual} < floor ${floor})`);
      }
    } else if (rule.type === 'date_order') {
      const start = Date.parse(String(readNestedField(data, rule.field) || ''));
      const end = Date.parse(String(readNestedField(data, rule.compareField) || ''));
      if (Number.isFinite(start) && Number.isFinite(end) && end < start) {
        pushFinding(`${rule.message} (${rule.compareField} < ${rule.field})`);
      }
    } else if (rule.type === 'forbidden_values') {
      const v = cleanStr(readNestedField(data, rule.field), 120).toLowerCase();
      if (v && (rule.values || []).includes(v)) {
        pushFinding(`${rule.message} (${rule.field}="${v}")`);
      }
    } else if (rule.type === 'non_overlap_windows') {
      const windows = readNestedField(data, rule.field);
      const parsed = [];
      if (Array.isArray(windows)) {
        for (const w of windows) {
          const s = toMinutesOfDay(w?.start);
          const e = toMinutesOfDay(w?.end);
          if (s === null || e === null || e <= s) {
            pushFinding(`${rule.message} (invalid window ${w?.start}-${w?.end})`);
          } else {
            parsed.push([s, e]);
          }
        }
        parsed.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < parsed.length; i++) {
          if (parsed[i][0] < parsed[i - 1][1]) {
            pushFinding(`${rule.message} (overlapping time windows detected)`);
            break;
          }
        }
      }
    }
  }

  const verdict = blockers.length > 0 ? 'BLOCK' : (warnings.length > 0 ? 'WARN' : 'PASS');
  const safeTargetUrl = context?.targetUrl && isSafePublicHealthUrl(context.targetUrl).safe
    ? isSafePublicHealthUrl(context.targetUrl).url
    : '';
  const scope = {
    ...(context?.tenantId ? { tenantId: cleanStr(context.tenantId, 80) } : {}),
    ...(context?.agentId ? { agentId: cleanStr(context.agentId, 80) } : {}),
    ...(safeTargetUrl ? { targetUrl: safeTargetUrl } : {}),
  };
  const bundleHash = computeOpsBundleHash({
    appId: norm.appId,
    action: cleanAction,
    riskLevel: effectiveRisk,
    ...scope,
    payload: data,
  });
  const periodTag = cleanStr(context.period || data.period || new Date().toISOString().slice(0, 10), 32);
  const shortHash = bundleHash.replace(/^sha256:/, '').slice(0, 12);
  const intentKey = `${norm.appId || 'unassigned'}:${cleanAction || 'op'}:${periodTag}:${shortHash}`;

  const approvalMode = effectiveRisk === 'L3_locked'
    ? 'hard_locked'
    : (effectiveRisk === 'L2_commit'
      ? 'hitl_required'
      : (effectiveRisk === 'L1_draft' ? 'draft_preview' : 'auto'));

  // Build deterministic 5-number Executive Summary Card
  const summaryCard = [
    { label: 'App', value: norm.appName || norm.appId || 'Unassigned' },
    { label: 'Action', value: cleanAction || 'unknown' },
    { label: 'Risk', value: effectiveRisk },
    { label: 'Preflight', value: `${verdict} (${blockers.length} block / ${warnings.length} warn)` },
    { label: 'Bundle', value: shortHash },
  ];

  return {
    schema: OPS_PREFLIGHT_SCHEMA,
    ok: verdict !== 'BLOCK',
    verdict,
    effectiveRiskLevel: effectiveRisk,
    approvalMode,
    approvalRequired: approvalMode === 'hitl_required',
    hardLocked: approvalMode === 'hard_locked',
    blockers,
    warnings,
    bundleHash,
    intentKey,
    scope,
    summaryCard,
  };
}

export function buildOpsReceipt({
  opId = '',
  cartridge,
  preflight,
  requestedBy = 'owner',
  operatorAgent = 'ops-agent',
  executionTier = 'mcp',
  approval = null,
  stage1Submitted = false,
  stage2Confirmed = 'PENDING',
  recordId = null,
  targetUrl = null,
  proofHash = null,
  stagedPayload = null,
  approvalTtlMs = 24 * 60 * 60_000,
  note = '',
  now = new Date(),
} = {}) {
  const norm = cartridge?.schema === OPS_CARTRIDGE_SCHEMA ? cartridge : normalizeOpsCartridge(cartridge || {});
  const id = cleanStr(opId, 80) || `op_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const nowDate = now instanceof Date ? now : new Date(now);
  const validClosure = new Set(['PENDING', 'DRAFT_STAGED', 'AWAITING_APPROVAL', 'ACCEPTED', 'REJECTED_INCIDENT', 'BLOCKED_L3']);
  const closureStatus = preflight?.hardLocked
    ? 'BLOCKED_L3'
    : (validClosure.has(String(stage2Confirmed || '').toUpperCase())
      ? String(stage2Confirmed).toUpperCase()
      : 'PENDING');

  const safeTargetUrl = targetUrl && isSafePublicHealthUrl(targetUrl).safe
    ? isSafePublicHealthUrl(targetUrl).url
    : null;
  const ttlMs = Math.max(60_000, Math.min(7 * 24 * 60 * 60_000, Number(approvalTtlMs) || 24 * 60 * 60_000));
  const defaultExpiresAt = preflight?.approvalRequired
    ? new Date(nowDate.getTime() + ttlMs).toISOString()
    : null;

  return {
    schema: OPS_RECEIPT_SCHEMA,
    opId: id,
    ts: nowDate.toISOString(),
    appId: norm.appId,
    appName: norm.appName,
    requestedBy: cleanStr(requestedBy, 120),
    operatorAgent: cleanStr(operatorAgent, 120),
    executionTier: VALID_TIERS.has(executionTier) ? executionTier : 'mcp',
    action: canonicalOpsAction(preflight?.summaryCard?.[1]?.value || 'unknown'),
    riskLevel: preflight?.effectiveRiskLevel || 'L1_draft',
    intentKey: preflight?.intentKey || '',
    bundleHash: preflight?.bundleHash || '',
    scope: preflight?.scope && typeof preflight.scope === 'object' ? { ...preflight.scope } : {},
    stagedPayload: stagedPayload && typeof stagedPayload === 'object' ? redactPayloadForStage(stagedPayload) : null,
    preflight: {
      verdict: preflight?.verdict || 'PASS',
      blockersCount: Array.isArray(preflight?.blockers) ? preflight.blockers.length : 0,
      warningsCount: Array.isArray(preflight?.warnings) ? preflight.warnings.length : 0,
    },
    approval: approval && typeof approval === 'object'
      ? {
          required: Boolean(approval.required),
          status: cleanStr(approval.status || (approval.required ? 'pending' : 'not_required'), 32),
          approvedBy: approval.approvedBy ? cleanStr(approval.approvedBy, 120) : null,
          decidedAt: approval.decidedAt || null,
          expiresAt: approval.expiresAt || defaultExpiresAt,
          consumedAt: approval.consumedAt || null,
        }
      : {
          required: Boolean(preflight?.approvalRequired),
          status: preflight?.hardLocked ? 'hard_locked' : (preflight?.approvalRequired ? 'pending' : 'not_required'),
          approvedBy: null,
          decidedAt: null,
          expiresAt: defaultExpiresAt,
          consumedAt: null,
        },
    closure: {
      stage1Submitted: Boolean(stage1Submitted),
      stage2Status: closureStatus,
      recordId: recordId ? cleanStr(recordId, 120) : null,
      targetUrl: safeTargetUrl,
      proofHash: proofHash ? cleanStr(proofHash, 128) : null,
    },
    note: cleanStr(note, 300),
  };
}

export const OPS_APPROVAL_SATISFIED_BY_PROOF = 'satisfied_by_external_proof';

/**
 * SCROLL 2.32 -- Records a pending Ops approval as satisfied by a `scroll-approval-proof/v1` that
 * another host issued, on the SAME receipt (no second ticket, no second human prompt).
 *
 * The proof must match this receipt exactly: tenant (`scope.tenantId`), action, content hash
 * (`bundleHash`), operation (`opId`) and the caller's hash of the exact command to run.
 * L3 hard-locked receipts are never satisfied externally. The caller supplies trust keys, clock,
 * policy (at least `audience`) and replay guard; this function performs no I/O.
 */
export function satisfyOpsApprovalWithProof({
  receipt,
  proof,
  commandHash,
  trustedKeys,
  nowMs,
  policy = {},
  replay,
  recordVersion = null,
} = {}) {
  const rec = receipt && typeof receipt === 'object' ? receipt : null;
  const refuse = (code, reason, extra = {}) => ({ ok: false, code, reason, receipt: rec, ...extra });
  if (!rec || rec.schema !== OPS_RECEIPT_SCHEMA) {
    return refuse('ERR_OPS_RECEIPT_INVALID', `Expected a ${OPS_RECEIPT_SCHEMA} receipt.`);
  }
  const approval = rec.approval && typeof rec.approval === 'object' ? rec.approval : {};
  if (rec.riskLevel === 'L3_locked' || approval.status === 'hard_locked') {
    return refuse(APPROVAL_PROOF_CODES.L3_LOCKED, 'L3 hard-locked operations need a direct human sign-off; external proofs are refused.');
  }
  if (approval.status === OPS_APPROVAL_SATISFIED_BY_PROOF) {
    const same = approval.externalProof?.proofId && approval.externalProof.proofId === proof?.proofId;
    return same
      ? { ok: true, idempotent: true, code: 'APPROVAL_ALREADY_SATISFIED_BY_THIS_PROOF', receipt: rec }
      : refuse('ERR_OPS_APPROVAL_ALREADY_SATISFIED', 'This receipt is already satisfied by another proof.');
  }
  if (!approval.required || approval.status !== 'pending') {
    return refuse('ERR_OPS_APPROVAL_NOT_PENDING', `Receipt approval is "${approval.status || 'unknown'}", not pending.`);
  }

  const verification = verifyApprovalProof(proof, {
    trustedKeys,
    nowMs,
    policy: { ...(policy && typeof policy === 'object' ? policy : {}) },
    expect: {
      tenantId: rec.scope?.tenantId,
      action: rec.action,
      contentHash: rec.bundleHash,
      commandHash,
      operationId: rec.opId,
      ...(recordVersion !== null && recordVersion !== undefined ? { recordVersion } : {}),
    },
    replay,
  });
  if (!verification.ok) {
    return refuse(verification.code, verification.reason, { verification });
  }

  const satisfied = {
    ...rec,
    approval: {
      ...approval,
      status: OPS_APPROVAL_SATISFIED_BY_PROOF,
      approvedBy: verification.approvers.join(','),
      decidedAt: new Date(verification.decidedAtMs).toISOString(),
      expiresAt: new Date(verification.expiresAtMs).toISOString(),
      consumedAt: approval.consumedAt || null,
      externalProof: {
        schema: APPROVAL_PROOF_SCHEMA,
        proofId: verification.proofId,
        issuer: verification.issuer,
        kid: verification.kid,
        policyVersion: verification.policyVersion,
        levels: verification.levels.map((l) => ({ ...l })),
        contentHash: verification.contentHash,
        commandHash: verification.commandHash,
        verifiedAtMs: nowMs,
      },
    },
  };
  return { ok: true, idempotent: false, code: 'APPROVAL_SATISFIED_BY_EXTERNAL_PROOF', receipt: satisfied, verification };
}

export function verifyOpsReceiptBundleHash(receipt, payload) {
  if (!receipt || typeof receipt !== 'object' || !receipt.bundleHash) {
    return { ok: false, reason: 'MISSING_RECEIPT_BUNDLE_HASH' };
  }
  const scope = receipt.scope && typeof receipt.scope === 'object' ? receipt.scope : {};
  const recomputed = computeOpsBundleHash({
    appId: receipt.appId || '',
    action: canonicalOpsAction(receipt.action || ''),
    riskLevel: receipt.riskLevel || 'L1_draft',
    ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
    ...(scope.agentId ? { agentId: scope.agentId } : {}),
    ...(scope.targetUrl ? { targetUrl: scope.targetUrl } : {}),
    payload: payload && typeof payload === 'object' ? payload : {},
  });
  const a = Buffer.from(String(receipt.bundleHash), 'utf8');
  const b = Buffer.from(recomputed, 'utf8');
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);
  return {
    ok: match,
    reason: match ? 'BUNDLE_HASH_VERIFIED' : 'BUNDLE_HASH_MISMATCH_PAYLOAD_DRIFTED',
    expected: receipt.bundleHash,
    actual: recomputed,
  };
}

export function sanitizeOpsLearningCandidate({
  ruleTitle = '',
  description = '',
  trigger = '',
  safeAction = '',
  source = 'human_correction',
  domainTag = '',
  now = new Date(),
} = {}) {
  const combined = `${ruleTitle}\n${description}\n${trigger}\n${safeAction}`;
  if (LEARNING_INJECTION_PATTERNS.some((re) => re.test(combined))) {
    return {
      schema: OPS_LEARNING_SCHEMA,
      accepted: false,
      blockedInjection: true,
      code: 'ERR_PROMPT_INJECTION_BLOCKED',
      reason: 'Candidate rule rejected by Hard Lock 1 (prompt-injection pattern detected).',
    };
  }

  const piiTaint = RAW_PII_TAINT_RE.test(combined);
  const scrub = (s, max) => {
    let out = String(s ?? '');
    for (const { re, rep } of SECRET_AND_PII_PATTERNS) {
      out = out.replace(re, rep);
    }
    return cleanStr(out, max);
  };

  const title = scrub(ruleTitle, 140);
  const body = scrub(description, 600);
  if (!title && !body) {
    return {
      schema: OPS_LEARNING_SCHEMA,
      accepted: false,
      blockedInjection: false,
      code: 'ERR_EMPTY_CANDIDATE',
      reason: 'Candidate rule requires a non-empty title or description.',
    };
  }

  return {
    schema: OPS_LEARNING_SCHEMA,
    accepted: true,
    blockedInjection: false,
    candidate: {
      id: `cand_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      ts: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
      sourceTier: 'T2_CANDIDATE', // Hard Lock 3: NEVER writes directly to T0 standards
      status: 'pending_admin_approval',
      piiTaint,
      source: cleanStr(source, 48),
      domainTag: cleanSlug(domainTag),
      title: title || body.slice(0, 90),
      description: body || title,
      trigger: scrub(trigger, 240),
      safeAction: scrub(safeAction, 300),
    },
  };
}
