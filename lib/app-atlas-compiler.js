// Deterministic Source-to-Atlas Compiler (`app-atlas/v1`).
// Zero external dependencies, Node >= 20.
// Extracts routes/screens, 4-language UI catalogs (vi/en/id/ko), Postgres RPCs & RAISE EXCEPTIONs,
// active RLS policies, Edge Functions & MCP tools, and git release changelogs directly from git repos.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const ATLAS_SCHEMA = 'scroll-app-atlas/v1';

const SUPPORTED_LANGS = ['vi', 'en', 'id', 'ko'];

function sanitizeText(raw, maxLen = 400) {
  let s = String(raw ?? '');
  // Strip secrets, JWTs, host paths, private IPs
  s = s
    .replace(/-----BEGIN (?:[A-Z ]* )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]* )?PRIVATE KEY-----/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[REDACTED]')
    .replace(/\b(?:sk|sb_secret|sb_publishable|ghp|gho|ghu|ghs|ghr)[-_][A-Za-z0-9_-]{14,}\b/g, '[REDACTED]')
    .replace(/\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED]')
    .replace(new RegExp('/' + 'U' + 'sers/[^\\s"\'`)]+', 'g'), '~')
    .replace(new RegExp('/' + 'h' + 'ome/[^\\s"\'`)]+', 'g'), '~')
    .replace(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, '<PRIVATE_IP>')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '<PRIVATE_IP>')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLen > 0 && s.length > maxLen) s = s.slice(0, maxLen - 1) + '…';
  return s;
}

function runGit(repoDir, args) {
  return execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

function walkFiles(dir, filterFn = null, baseDir = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === 'dist') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full, filterFn, baseDir));
    } else if (ent.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (!filterFn || filterFn(rel, full)) out.push({ rel, full });
    }
  }
  return out;
}

function unescapeJsString(str) {
  return String(str ?? '')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function flattenJson(obj, prefix = '', out = {}) {
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[key] = v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenJson(v, key, out);
    }
  }
  return out;
}

function classifyI18nKey(key, sampleText = '') {
  const k = String(key || '').toLowerCase();
  const t = String(sampleText || '').toLowerCase();
  if (/(?:error|err|fail|invalid|denied|forbidden|blocked|cannot|unable|mismatch|expired|conflict|notfound|not_found|outside|already|warning|warn|alert|limit|exceeded|below.?floor|insufficient|required|missing)/i.test(k)) {
    return 'error';
  }
  if (/(?:toast|notice|banner|hint|help|tooltip|note|empty|loading|confirm)/i.test(k)) {
    return 'notice';
  }
  if (/(?:^nav\.|sidebar|menu\.|tab\.|tabs\.)/i.test(k)) {
    return 'nav';
  }
  if (/(?:btn|button|action|submit|save|create|add|edit|delete|cancel|approve|reject|post|receive|deliver|export|import|connect|link|sync|checkin|checkout)/i.test(k)) {
    return 'action';
  }
  if (/(?:kh\u00f4ng th\u1ec3|l\u1ed7i|th\u1ea5t b\u1ea1i|t\u1eeb ch\u1ed1i|h\u1ebft h\u1ea1n|kh\u00f4ng c\u00f3 quy\u1ec1n|outside working|cannot|failed|denied|invalid|already recorded|\uc624\ub958|\uc2e4\ud328|\uad8c\ud55c|gagal|tidak dapat|kesalahan)/i.test(t)) {
    return 'error';
  }
  return 'label';
}

/**
 * Extracts multilingual i18n entries from JSON catalogs, flat TS Record<Key, string>,
 * and inline `{ vi: '...', en: '...', id?: '...', ko?: '...' }` TS objects.
 */
function extractI18nCatalog(repoDir) {
  const entries = new Map(); // key -> { key, vi, en, id, ko, sourceFile, kind }
  const upsert = (key, lang, val, sourceFile) => {
    const cleanKey = String(key || '').trim();
    const cleanVal = sanitizeText(unescapeJsString(val), 280);
    if (!cleanKey || !cleanVal || cleanKey.length > 140) return;
    if (!entries.has(cleanKey)) {
      entries.set(cleanKey, { key: cleanKey, vi: null, en: null, id: null, ko: null, sourceFile, kind: 'label' });
    }
    const row = entries.get(cleanKey);
    if (!row[lang]) row[lang] = cleanVal;
    row.kind = classifyI18nKey(cleanKey, row.en || row.vi || cleanVal);
  };

  const i18nDir = path.join(repoDir, 'src', 'i18n');
  if (!fs.existsSync(i18nDir)) return entries;

  const files = walkFiles(i18nDir, (rel) => /\.(json|ts|tsx)$/i.test(rel) && !/\.test\./i.test(rel));

  for (const { rel, full } of files) {
    const content = fs.readFileSync(full, 'utf8');
    const base = path.basename(rel).toLowerCase();

    // 1. Direct language JSON files: en.json, vi.json, ko.json, id.json
    const jsonLangMatch = /^(en|vi|id|ko)\.json$/.exec(base);
    if (jsonLangMatch) {
      try {
        const parsed = JSON.parse(content);
        const flat = flattenJson(parsed);
        for (const [k, v] of Object.entries(flat)) {
          upsert(k, jsonLangMatch[1], v, `src/i18n/${rel}`);
        }
      } catch { /* ignore malformed json */ }
      continue;
    }

    // 2. Per-language TS catalog files: catalog/en.ts, catalog/vi.ts, main-ko.ts, main-id.ts
    const tsLangMatch = /^(?:main[-_])?(en|vi|id|ko)\.ts$/.exec(base);
    if (tsLangMatch) {
      const lang = tsLangMatch[1];
      const kvRe = /^\s*(['"])([^'"\n]{2,120})\1\s*:\s*(['"])((?:\\.|(?!\3)[^\\\n])*)\3\s*,?/gm;
      let m;
      while ((m = kvRe.exec(content)) !== null) {
        upsert(m[2], lang, m[4], `src/i18n/${rel}`);
      }
      continue;
    }

    // 3. Inline multilingual TS objects:
    //    'nav.dashboard': { vi: 'Tong quan', en: 'Dashboard', ... }
    const inlineObjRe = /(['"])([^'"\n]{2,120})\1\s*:\s*\{([^{}]{6,1600})\}/g;
    let m;
    while ((m = inlineObjRe.exec(content)) !== null) {
      const key = m[2];
      const body = m[3];
      let matchedAny = false;
      for (const lang of SUPPORTED_LANGS) {
        const langRe = new RegExp(`(?:^|[,\\s{])${lang}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`);
        const lm = langRe.exec(body);
        if (lm) {
          upsert(key, lang, lm[2], `src/i18n/${rel}`);
          matchedAny = true;
        }
      }
      if (!matchedAny) continue;
    }
  }

  return entries;
}

/**
 * Extracts routes from src/App.tsx and enriches each with component analysis.
 */
function extractRoutesAndScreens(repoDir, publicUrl, i18nMap) {
  const appTsxPath = path.join(repoDir, 'src', 'App.tsx');
  if (!fs.existsSync(appTsxPath)) return [];
  const appText = fs.readFileSync(appTsxPath, 'utf8');

  // Map imported identifiers -> relative file path
  const importMap = new Map();
  const impRe = /import\s+(?:([A-Za-z_$][\w$]*)\s*(?:,\s*)?)?(?:\{([^}]+)\})?\s*from\s*['"]([^'"]+)['"]/g;
  let im;
  while ((im = impRe.exec(appText)) !== null) {
    const spec = im[3];
    if (!spec.startsWith('@/') && !spec.startsWith('./') && !spec.startsWith('../')) continue;
    const base = spec.startsWith('@/')
      ? path.posix.join('src', spec.slice(2))
      : path.posix.normalize(path.posix.join('src', spec));
    const candidates = [`${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`, base];
    const resolved = candidates.find((c) => {
      const full = path.join(repoDir, c);
      try { return fs.statSync(full).isFile(); } catch { return false; }
    });
    if (!resolved) continue;
    if (im[1]) importMap.set(im[1], resolved);
    if (im[2]) {
      for (const part of im[2].split(',')) {
        const [orig, alias] = part.trim().split(/\s+as\s+/);
        const name = (alias || orig || '').trim();
        if (name) importMap.set(name, resolved);
      }
    }
  }

  // Detect app-wide responsive guards mentioned in App.tsx
  const appGuards = [];
  if (appText.includes('MobileBlockScreen')) appGuards.push('Desktop-first: MobileBlockScreen shown on mobile devices with bypass button');
  if (appText.includes('MobileGate')) appGuards.push('Mobile-first: MobileGate wraps mobile app shell');

  // Collect routes from both object-router (`path: "..."`) and JSX `<Route path="..." element={<Comp .../>} />`
  const rawRoutes = [];
  const seenKey = new Set();

  // Pattern A: JSX <Route path="/foo" element={<Component />} />
  const jsxRouteRe = /<Route\s+[^>]*path\s*=\s*["']([^"']+)["'][^>]*element\s*=\s*\{\s*<([A-Z][\w$]*)[\s/>]/g;
  let rm;
  while ((rm = jsxRouteRe.exec(appText)) !== null) {
    const routePath = rm[1];
    const comp = rm[2];
    if (routePath === '*' || comp === 'Navigate') continue;
    const k = `${routePath}::${comp}`;
    if (!seenKey.has(k)) {
      seenKey.add(k);
      rawRoutes.push({ path: routePath, component: comp, pos: rm.index });
    }
  }

  // Pattern B: createBrowserRouter object routes (`path: "/foo", element: <AuthGuard><W24Link /></AuthGuard>,`)
  const objRouteRe = /path\s*:\s*["']([^"']+)["'][\s\S]{0,120}?element\s*:\s*([^\n,}]+(?:[\s\S]{0,180}?<\/[A-Z][\w$]*>)?)/g;
  while ((rm = objRouteRe.exec(appText)) !== null) {
    const routePath = rm[1];
    const snippet = rm[2] || rm[0];
    const compMatches = [...snippet.matchAll(/<([A-Z][\w$]*)[\s/>]/g)].map((x) => x[1]);
    const wrappers = new Set(['ProtectedRoute', 'AuthGuard', 'AdminGuard', 'MainLayout', 'AdminLayout', 'Navigate', 'Outlet', 'Suspense']);
    const pageComp = compMatches.find((c) => !wrappers.has(c)) || compMatches[0];
    if (!pageComp || routePath === '*' || pageComp === 'Navigate') continue;
    const k = `${routePath}::${pageComp}`;
    if (!seenKey.has(k)) {
      seenKey.add(k);
      rawRoutes.push({
        path: routePath,
        component: pageComp,
        pos: rm.index,
        wrappers: compMatches.filter((c) => wrappers.has(c)),
      });
    }
  }

  const protectedStartIdx = appText.indexOf('<ProtectedRoute');
  const adminStartIdx = appText.indexOf('<AdminGuard');

  const screens = [];
  for (const r of rawRoutes) {
    const file = importMap.get(r.component) || null;
    const fullUrl = r.path === '/' ? publicUrl : `${publicUrl.replace(/\/$/, '')}${r.path.startsWith('/') ? r.path : '/' + r.path}`;
    const isAdminOnly = Boolean(
      (r.wrappers && r.wrappers.includes('AdminGuard'))
      || r.path.startsWith('/admin')
      || (adminStartIdx >= 0 && r.pos > adminStartIdx && r.path.startsWith('/admin')),
    );
    const isPublic = ['/intro', '/auth', '/auth/callback', '/reset-password', '/billing/document', '/billing/continue'].includes(r.path);
    const isProtected = !isPublic && (
      Boolean(r.wrappers && (r.wrappers.includes('ProtectedRoute') || r.wrappers.includes('AuthGuard')))
      || (protectedStartIdx >= 0 && r.pos > protectedStartIdx)
      || r.path === '/'
    );

    const tables = new Set();
    const rpcs = new Set();
    const edgeFns = new Set();
    const i18nKeys = new Set();
    const dialogs = new Set();
    const roles = new Set();
    const hooks = new Set();

    if (file) {
      const fullPagePath = path.join(repoDir, file);
      if (fs.existsSync(fullPagePath) && fs.statSync(fullPagePath).isFile()) {
      const code = fs.readFileSync(fullPagePath, 'utf8');
      for (const m of code.matchAll(/\.from\(\s*['"]([a-z0-9_]+)['"]\s*\)/g)) tables.add(m[1]);
      for (const m of code.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]/g)) rpcs.add(m[1]);
      for (const m of code.matchAll(/functions\.invoke\(\s*['"]([a-z0-9_-]+)['"]/g)) edgeFns.add(m[1]);
      for (const m of code.matchAll(/\b(?:t|tl|translate)\(\s*(?:[a-z_]+,\s*)?['"]([a-zA-Z0-9_.-]{3,100})['"]/g)) {
        if (i18nMap.has(m[1])) i18nKeys.add(m[1]);
      }
      for (const m of code.matchAll(/import\s+(?:\{([^}]+)\}|([A-Z][\w$]*))\s+from\s+['"]@\/components\/[^'"]+['"]/g)) {
        const names = (m[1] || m[2] || '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
        for (const n of names) {
          if (/(?:Dialog|Modal|Drawer|Sheet|Form|Wizard|Panel|Preview|Scanner|Modal|Card)$/i.test(n) && !/^(Dialog|Sheet|Drawer|Card|AlertDialog)/.test(n)) {
            dialogs.add(n);
          }
        }
      }
      for (const m of code.matchAll(/import\s+(?:\{([^}]+)\}|(use[A-Z][\w$]*))\s+from\s+['"]@\/hooks\/[^'"]+['"]/g)) {
        const names = (m[1] || m[2] || '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
        for (const n of names) hooks.add(n);
      }
      for (const roleWord of ['owner', 'admin', 'manager', 'staff', 'member', 'employee']) {
        if (new RegExp(`['"]${roleWord}['"]`).test(code)) roles.add(roleWord);
      }

      // Also scan directly imported hook files (1-hop) to capture underlying tables/RPCs!
      for (const m of code.matchAll(/from\s+['"](@\/hooks\/[^'"]+)['"]/g)) {
        const hBase = path.posix.join('src', m[1].slice(2));
        const hFile = [`${hBase}.ts`, `${hBase}.tsx`].find((c) => fs.existsSync(path.join(repoDir, c)));
        if (hFile) {
          const hCode = fs.readFileSync(path.join(repoDir, hFile), 'utf8');
          for (const tm of hCode.matchAll(/\.from\(\s*['"]([a-z0-9_]+)['"]\s*\)/g)) tables.add(tm[1]);
          for (const rm2 of hCode.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]/g)) rpcs.add(rm2[1]);
          for (const em of hCode.matchAll(/functions\.invoke\(\s*['"]([a-z0-9_-]+)['"]/g)) edgeFns.add(em[1]);
        }
      }
      }
    }

    // Resolve top localized titles/labels for this screen (never pick error/validation keys as title)
    const keyList = [...i18nKeys];
    const nonErrorKeys = keyList.filter((k) => {
      const row = i18nMap.get(k);
      return row && row.kind !== 'error' && !/(?:error|invalid|please|enter|required|confirm|delete|loading)/i.test(k);
    });
    const compLower = r.component.toLowerCase();
    const pathSeg = r.path.replace(/^\/+/, '').split('/')[0]?.replace(/-/g, '').toLowerCase() || '';
    const titleKey =
      nonErrorKeys.find((k) => /^nav\./i.test(k) && (k.toLowerCase().includes(compLower) || (pathSeg && k.toLowerCase().includes(pathSeg))))
      || nonErrorKeys.find((k) => /\.title$|\.heading$|^nav\./i.test(k))
      || nonErrorKeys[0]
      || null;
    const labels = {};
    for (const lang of SUPPORTED_LANGS) {
      const vals = [];
      if (titleKey && i18nMap.get(titleKey)?.[lang]) vals.push(i18nMap.get(titleKey)[lang]);
      for (const k of nonErrorKeys.slice(0, 24)) {
        const v = i18nMap.get(k)?.[lang];
        if (v && !vals.includes(v) && v.length <= 70) vals.push(v);
        if (vals.length >= 10) break;
      }
      if (vals.length) labels[lang] = vals;
    }

    const safeRoutePath = /^\/home\//i.test(r.path) ? fullUrl : r.path;
    screens.push({
      path: safeRoutePath,
      fullUrl,
      component: r.component,
      file,
      isPublic,
      isProtected,
      isAdminOnly,
      title: titleKey ? {
        vi: i18nMap.get(titleKey)?.vi || r.component,
        en: i18nMap.get(titleKey)?.en || r.component,
        id: i18nMap.get(titleKey)?.id || null,
        ko: i18nMap.get(titleKey)?.ko || null,
      } : { vi: r.component, en: r.component, id: null, ko: null },
      labels,
      i18nKeyCount: keyList.length,
      dialogs: [...dialogs].slice(0, 12),
      hooks: [...hooks].slice(0, 12),
      tables: [...tables].sort(),
      rpcs: [...rpcs].sort(),
      edgeFunctions: [...edgeFns].sort(),
      rolesReferenced: [...roles].sort(),
      guards: appGuards,
    });
  }

  return screens;
}

/**
 * Parses all SQL migrations chronologically so latest CREATE OR REPLACE FUNCTION & active RLS policies win.
 */
function extractSqlKnowledge(repoDir) {
  const migDir = path.join(repoDir, 'supabase', 'migrations');
  if (!fs.existsSync(migDir)) return { rpcs: [], rlsPolicies: [], tables: [] };

  const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  const rpcMap = new Map(); // fnName -> latest metadata
  const policyMap = new Map(); // `${table}::${policyName}` -> latest policy
  const tableSet = new Set();

  for (const fn of files) {
    const sql = fs.readFileSync(path.join(migDir, fn), 'utf8');

    // Tables created
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-z0-9_]+)"?/gi)) {
      tableSet.add(m[1].toLowerCase());
    }

    // DROP POLICY removes superseded policy
    for (const m of sql.matchAll(/DROP\s+POLICY\s+(?:IF\s+EXISTS\s+)?"([^"]+)"\s+ON\s+(?:public\.)?"?([a-z0-9_]+)"?/gi)) {
      policyMap.delete(`${m[2].toLowerCase()}::${m[1]}`);
    }

    // CREATE POLICY
    const polRe = /CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+(?:public\.)?"?([a-z0-9_]+)"?\s+(?:AS\s+\w+\s+)?(?:FOR\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\s+)?(?:TO\s+([a-z0-9_,\s]+?)\s+)?(USING\s*\([\s\S]{1,700}?\)|WITH\s+CHECK\s*\([\s\S]{1,700}?\))\s*(?:WITH\s+CHECK\s*\([\s\S]{1,500}?\))?\s*;/gi;
    let pm;
    while ((pm = polRe.exec(sql)) !== null) {
      const name = pm[1];
      const table = pm[2].toLowerCase();
      const action = (pm[3] || 'ALL').toUpperCase();
      const expr = sanitizeText(pm[0].replace(/^CREATE\s+POLICY\s+"[^"]+"\s+ON\s+(?:public\.)?"?[a-z0-9_]+"?\s*/i, ''), 320);
      const rolesFound = [...new Set([...expr.matchAll(/['"](owner|admin|manager|staff|member|employee)['"]/gi)].map((x) => x[1].toLowerCase()))];
      policyMap.set(`${table}::${name}`, {
        table,
        name: sanitizeText(name, 140),
        action,
        roles: rolesFound,
        rule: expr,
        migration: fn,
      });
    }

    // CREATE [OR REPLACE] FUNCTION ... $$ ... $$
    const fnRe = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(([^)]*)\)\s*RETURNS\s+([^\n$]+?)[\s\S]{0,120}?\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\4\$/gi;
    let fm;
    while ((fm = fnRe.exec(sql)) !== null) {
      const name = fm[1].toLowerCase();
      const args = sanitizeText(fm[2], 240);
      const returns = sanitizeText(fm[3], 80);
      const body = fm[5] || '';
      const fullHeader = fm[0].slice(0, 400);
      const securityDefiner = /SECURITY\s+DEFINER/i.test(fm[0]);

      const exceptions = [];
      for (const em of body.matchAll(/RAISE\s+EXCEPTION\s+(?:USING\s+MESSAGE\s*=\s*)?'([^']{2,240})'/gi)) {
        const msg = sanitizeText(em[1], 200);
        if (msg && !exceptions.includes(msg)) exceptions.push(msg);
      }

      const touchedTables = new Set();
      for (const tm of body.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+(?:public\.)?"?([a-z][a-z0-9_]{2,50})"?/gi)) {
        const t = tm[1].toLowerCase();
        if (!['select', 'where', 'values', 'unnest', 'lateral', 'jsonb_array_elements', 'set', 'new', 'old'].includes(t)) {
          touchedTables.add(t);
        }
      }

      const roleChecks = [...new Set([...body.matchAll(/['"](owner|admin|manager|staff|member|employee)['"]/gi)].map((x) => x[1].toLowerCase()))];

      rpcMap.set(name, {
        name,
        args,
        returns,
        securityDefiner,
        migration: fn,
        exceptions: exceptions.slice(0, 12),
        tables: [...touchedTables].slice(0, 14),
        roleChecks,
        hasTriggerReturn: /\btrigger\b/i.test(returns),
      });
    }
  }

  return {
    tables: [...tableSet].sort(),
    rpcs: [...rpcMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    rlsPolicies: [...policyMap.values()].sort((a, b) => a.table.localeCompare(b.table) || a.name.localeCompare(b.name)),
  };
}

/**
 * Extracts Supabase Edge Functions metadata (auth kinds, MCP tools, error codes, tables/RPCs).
 */
function extractEdgeFunctions(repoDir) {
  const fnRoot = path.join(repoDir, 'supabase', 'functions');
  if (!fs.existsSync(fnRoot)) return [];

  const out = [];
  for (const ent of fs.readdirSync(fnRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith('_') || ent.name.startsWith('.')) continue;
    const dir = path.join(fnRoot, ent.name);
    const tsFiles = walkFiles(dir, (rel) => /\.(ts|js|mjs)$/i.test(rel));
    const combined = tsFiles.map((f) => fs.readFileSync(f.full, 'utf8')).join('\n');

    const authKinds = [];
    if (/w24_delegate|w24_identity_links|delegation/i.test(combined)) authKinds.push('w24_delegate');
    if (/sso-exchange|providerIssuer/i.test(combined)) authKinds.push('oidc_sso');
    if (/api[_-]?key|x-api-key|admin_api_keys/i.test(combined)) authKinds.push('api_key');
    if (/auth\.getUser|Authorization/i.test(combined)) authKinds.push('user_bearer');
    if (/SUPABASE_SERVICE_ROLE_KEY/.test(combined)) authKinds.push('service_role');

    const errorCodes = new Set();
    for (const em of combined.matchAll(/['"]([A-Z][A-Z0-9_]{3,48})['"]/g)) {
      const code = em[1];
      if (/(?:ERR|ERROR|DENIED|INVALID|EXPIRED|REVOKED|NOT_FOUND|NOT_LINKED|NOT_ALLOWED|REQUIRED|MISMATCH|CONFLICT|UNAVAILABLE|BLOCKED|FORBIDDEN|UNAUTHORIZED|STALE|LIMIT|FAILED|BELOW_FLOOR)/.test(code)) {
        errorCodes.add(code);
      }
    }

    const mcpTools = [];
    if (ent.name === 'mcp-server' || /tools\/call/.test(combined)) {
      for (const tm of combined.matchAll(/name\s*:\s*['"]([a-z][a-z0-9_]{2,48})['"]/g)) {
        if (!['mcp-server', 'string', 'object', 'number'].includes(tm[1]) && !mcpTools.includes(tm[1])) {
          mcpTools.push(tm[1]);
        }
      }
    }

    const rpcs = [...new Set([...combined.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]))].sort();
    const tables = [...new Set([...combined.matchAll(/\.from\(\s*['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]))].sort();

    out.push({
      name: ent.name,
      fileCount: tsFiles.length,
      authKinds,
      mcpTools,
      errorCodes: [...errorCodes].sort().slice(0, 25),
      rpcs: rpcs.slice(0, 15),
      tables: tables.slice(0, 15),
    });
  }

  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function compileSingleApp({ app, name, publicUrl, repository, repoDir, recentCommitCount = 25 }) {
  if (!fs.existsSync(repoDir)) {
    throw new Error(`ERR_APP_REPO_MISSING:${app}:${repoDir}`);
  }
  const sourceSha = runGit(repoDir, ['rev-parse', 'HEAD']);
  const commitDate = runGit(repoDir, ['show', '-s', '--format=%ci', 'HEAD']);
  const commitSubject = sanitizeText(runGit(repoDir, ['show', '-s', '--format=%s', 'HEAD']), 200);
  const rawLog = runGit(repoDir, ['log', `-n`, String(recentCommitCount), '--date=short', '--pretty=format:%ad|%h|%s']);
  const recentCommits = rawLog
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [date, sha, ...rest] = line.split('|');
      return { date, sha, subject: sanitizeText(rest.join('|'), 180) };
    });

  const i18nMap = extractI18nCatalog(repoDir);
  const screens = extractRoutesAndScreens(repoDir, publicUrl, i18nMap);
  const sql = extractSqlKnowledge(repoDir);
  const edgeFunctions = extractEdgeFunctions(repoDir);

  // Build reverse index: which pages reference each i18n key?
  const keyToPages = new Map();
  const pageFiles = walkFiles(path.join(repoDir, 'src'), (rel) => /\.(tsx?|jsx?)$/i.test(rel) && !/\.test\./i.test(rel) && !rel.startsWith('i18n/'));
  for (const { rel, full } of pageFiles) {
    const code = fs.readFileSync(full, 'utf8');
    for (const m of code.matchAll(/['"]([a-zA-Z0-9_.-]{3,100})['"]/g)) {
      const key = m[1];
      if (!i18nMap.has(key)) continue;
      if (!keyToPages.has(key)) keyToPages.set(key, new Set());
      if (keyToPages.get(key).size < 6) keyToPages.get(key).add(`src/${rel}`);
    }
  }

  // Keep all error/notice/nav/action i18n entries + top label entries so atlas stays fast & compact (<1.5MB total)
  const i18nEntries = [];
  for (const row of i18nMap.values()) {
    const files = [...(keyToPages.get(row.key) || [])];
    i18nEntries.push({
      key: row.key,
      kind: row.kind,
      vi: row.vi,
      en: row.en,
      id: row.id,
      ko: row.ko,
      files,
    });
  }

  return {
    app,
    name,
    publicUrl,
    repository,
    sourceSha,
    commitDate,
    commitSubject,
    supportedLanguages: [...SUPPORTED_LANGS],
    stats: {
      screenCount: screens.length,
      i18nCount: i18nEntries.length,
      i18nErrorCount: i18nEntries.filter((e) => e.kind === 'error').length,
      rpcCount: sql.rpcs.length,
      rlsPolicyCount: sql.rlsPolicies.length,
      tableCount: sql.tables.length,
      edgeFunctionCount: edgeFunctions.length,
    },
    recentCommits,
    screens,
    rpcs: sql.rpcs,
    rlsPolicies: sql.rlsPolicies,
    tables: sql.tables,
    edgeFunctions,
    i18n: i18nEntries,
  };
}

export function compileAppAtlas({ apps = [], compiledAt = new Date().toISOString() } = {}) {
  if (!Array.isArray(apps) || apps.length === 0) {
    throw new Error('ERR_NO_APPS_CONFIGURED');
  }
  const compiledApps = {};
  for (const cfg of apps) {
    compiledApps[cfg.app] = compileSingleApp(cfg);
  }
  const digest = crypto
    .createHash('sha256')
    .update(Object.values(compiledApps).map((a) => `${a.app}:${a.sourceSha}`).sort().join('|'))
    .digest('hex');

  return {
    schema: ATLAS_SCHEMA,
    compiledAt,
    atlasHash: digest.slice(0, 16),
    appIds: Object.keys(compiledApps),
    apps: compiledApps,
  };
}

/**
 * Renders concise, BM25-friendly Markdown knowledge files for SCROLL §44 `openKnowledge`
 * alongside the structured `app-atlas.json`.
 */
export function renderAtlasMarkdownFiles(atlas) {
  const files = {};

  // 1. Master freshness & cross-app overview
  const overviewLines = [
    '# Live Application Architecture & Freshness Atlas',
    '',
    `- Schema: \`${atlas.schema}\` · Hash: \`${atlas.atlasHash}\` · Compiled: ${atlas.compiledAt}`,
    '',
    '## Compiled Source Versions',
    '| App | Public URL | Commit SHA | Commit Date | Screens | RPCs | RLS | Edge Fns | i18n Keys |',
    '|---|---|---|---|---:|---:|---:|---:|---:|',
  ];
  for (const a of Object.values(atlas.apps)) {
    overviewLines.push(
      `| \`${a.app}\` (${a.name}) | ${a.publicUrl} | \`${a.sourceSha.slice(0, 10)}\` | ${a.commitDate.slice(0, 10)} | ${a.stats.screenCount} | ${a.stats.rpcCount} | ${a.stats.rlsPolicyCount} | ${a.stats.edgeFunctionCount} | ${a.stats.i18nCount} |`,
    );
  }
  overviewLines.push('', '## Recent Production Releases (Verified from Git)');
  for (const a of Object.values(atlas.apps)) {
    overviewLines.push(`### ${a.name} (\`${a.app}\`)`);
    for (const c of a.recentCommits.slice(0, 12)) {
      overviewLines.push(`- ${c.date} \`${c.sha}\`: ${c.subject}`);
    }
    overviewLines.push('');
  }
  files['00-atlas-overview-and-changelog.md'] = overviewLines.join('\n');

  // 2. Per-app screen map + RPCs/rules + edge functions
  for (const a of Object.values(atlas.apps)) {
    const screenLines = [
      `# ${a.name} (\`${a.app}\`) — Complete Screen & Route Map`,
      '',
      `- Base URL: ${a.publicUrl}`,
      `- Source SHA: \`${a.sourceSha}\` (${a.commitDate.slice(0, 10)})`,
      `- Supported UI languages: ${a.supportedLanguages.join(', ')}`,
      '',
      '## Routes & Screens',
    ];
    for (const s of a.screens) {
      const titles = [s.title.vi, s.title.en, s.title.ko, s.title.id].filter(Boolean);
      const uniqTitles = [...new Set(titles)].join(' / ');
      screenLines.push(`### ${s.path} — ${s.component} (${uniqTitles})`);
      screenLines.push(`- URL: ${s.fullUrl} · Access: ${s.isAdminOnly ? 'Admin' : (s.isPublic ? 'Public' : 'Signed-in workspace')}`);
      if (s.labels.vi?.length) screenLines.push(`- UI VI: ${s.labels.vi.join(' · ')}`);
      if (s.labels.en?.length) screenLines.push(`- UI EN: ${s.labels.en.join(' · ')}`);
      if (s.dialogs.length) screenLines.push(`- Dialogs/Components: ${s.dialogs.join(', ')}`);
      if (s.rpcs.length) screenLines.push(`- RPCs: ${s.rpcs.map((x) => `\`${x}\``).join(', ')}`);
      if (s.edgeFunctions.length) screenLines.push(`- Edge Functions: ${s.edgeFunctions.map((x) => `\`${x}\``).join(', ')}`);
      if (s.tables.length) screenLines.push(`- Tables: ${s.tables.slice(0, 10).map((x) => `\`${x}\``).join(', ')}`);
      screenLines.push('');
    }
    files[`${a.app}-screens.md`] = screenLines.join('\n');

    // Business rules from SQL RPCs + Edge Functions
    const ruleLines = [
      `# ${a.name} (\`${a.app}\`) — Database Business Rules, RPC Exceptions & Edge Functions`,
      '',
      `- Source SHA: \`${a.sourceSha}\``,
      '',
      '## Critical RPCs & Validation Exceptions',
    ];
    const rpcsWithExceptions = a.rpcs.filter((r) => r.exceptions.length > 0 || !r.hasTriggerReturn);
    for (const r of rpcsWithExceptions.slice(0, 80)) {
      ruleLines.push(`### \`${r.name}\` (${r.securityDefiner ? 'SECURITY DEFINER' : 'INVOKER'})`);
      if (r.roleChecks.length) ruleLines.push(`- Roles checked: ${r.roleChecks.join(', ')}`);
      if (r.tables.length) ruleLines.push(`- Tables: ${r.tables.slice(0, 8).join(', ')}`);
      if (r.exceptions.length) {
        ruleLines.push(`- Validation errors raised:`);
        for (const ex of r.exceptions) ruleLines.push(`  - \`${ex}\``);
      }
      ruleLines.push('');
    }
    if (a.edgeFunctions.length) {
      ruleLines.push('## Supabase Edge Functions');
      for (const ef of a.edgeFunctions) {
        const parts = [`auth=[${ef.authKinds.join(', ') || 'standard'}]`];
        if (ef.mcpTools.length) parts.push(`mcpTools=[${ef.mcpTools.join(', ')}]`);
        if (ef.errorCodes.length) parts.push(`errors=[${ef.errorCodes.slice(0, 10).join(', ')}]`);
        ruleLines.push(`- \`${ef.name}\`: ${parts.join(' · ')}`);
      }
      ruleLines.push('');
    }
    files[`${a.app}-rules-and-apis.md`] = ruleLines.join('\n');
  }

  return files;
}
