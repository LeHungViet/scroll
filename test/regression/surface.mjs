// SCROLL regression net — public surface recorder (layers L1–L3).
//
// Captures everything a host can depend on without reading our source:
//   · every entry point in package.json "exports" and every name it exports (L2), with
//     functions reduced to kind + arity and constants/enums/defaults kept by value (L3);
//   · every exported name declared in types/*.d.ts (L2);
//   · the CLI command list printed by `scroll help` (L2);
//   · the test files the `ci` script runs, so a file cannot silently drop out (L1).
//
// Zero dependencies. Used by test/v233-regression-surface.smoke.mjs and test/regression/record.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { encodeValue } from './compare.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');

export function readPackage(repo = REPO) {
  return JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
}

// Entry points a host can import by name. Wildcards and package.json are not API.
export function listEntryPoints(pkg) {
  const out = [];
  for (const [key, target] of Object.entries(pkg.exports || {})) {
    if (key.includes('*') || key === './package.json') continue;
    const file = typeof target === 'string' ? target : (target.import || target.default);
    if (typeof file !== 'string') continue;
    out.push({ key, file });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export async function captureExports(repo = REPO) {
  const pkg = readPackage(repo);
  const surface = {};
  for (const { key, file } of listEntryPoints(pkg)) {
    const mod = await import(pathToFileURL(path.join(repo, file)).href);
    const names = {};
    for (const name of Object.keys(mod).sort()) names[name] = encodeValue(mod[name]);
    surface[key] = names;
  }
  return surface;
}

// Wildcard entry points ("./lib/*") make every matching shipped file importable by path, so
// each one is part of the public surface too. Recorded as name → kind (and arity for
// functions); values and option lists are already covered through the named entry points.
export async function captureWildcardModules(repo = REPO) {
  const pkg = readPackage(repo);
  const out = { patterns: {}, modules: {} };
  for (const [key, target] of Object.entries(pkg.exports || {})) {
    if (!key.includes('*')) continue;
    out.patterns[key] = typeof target === 'string' ? target : (target.import || target.default || null);
  }
  const libDir = path.join(repo, 'lib');
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) files.push(path.relative(repo, p).split(path.sep).join('/'));
    }
  };
  if (Object.keys(out.patterns).length && fs.existsSync(libDir)) walk(libDir);
  for (const rel of files.sort()) {
    const mod = await import(pathToFileURL(path.join(repo, rel)).href);
    const names = {};
    for (const name of Object.keys(mod).sort()) {
      const v = mod[name];
      names[name] = typeof v === 'function' ? { kind: 'function', arity: v.length } : { kind: v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v };
    }
    out.modules[`./${rel}`] = names;
  }
  return out;
}

const DTS_EXPORT_RE = /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:function|const|let|var|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/gm;
const DTS_BRACE_RE = /^\s*export\s+(?:type\s+)?\{([^}]*)\}/gm;

export function captureTypes(repo = REPO) {
  const dir = path.join(repo, 'types');
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.d.ts')).sort()) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const names = new Set();
    for (const m of src.matchAll(DTS_EXPORT_RE)) names.add(m[1]);
    for (const m of src.matchAll(DTS_BRACE_RE)) {
      for (const part of m[1].split(',')) {
        const nm = part.trim().split(/\s+as\s+/).pop().replace(/^type\s+/, '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) names.add(nm);
      }
    }
    out[f] = [...names].sort();
  }
  return out;
}

export function captureCli(repo = REPO) {
  const r = spawnSync(process.execPath, [path.join(repo, 'bin', 'scroll.js'), 'help'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  const text = String(r.stdout || '') + String(r.stderr || '');
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
  const cmds = new Set();
  for (const line of plain.split('\n')) {
    const m = line.match(/^\s{2}([a-z][a-z-]*)\b/);
    if (m) cmds.add(m[1]);
  }
  return [...cmds].sort();
}

// Test files the `ci` script runs, in order. A file that exists in test/ but is not in this list
// is an orphan (E11): it proves nothing. A file that leaves this list must be a deliberate change.
export function captureCiFiles(repo = REPO, scriptName = 'ci') {
  const pkg = readPackage(repo);
  const script = String(pkg.scripts?.[scriptName] || '');
  const files = [];
  for (const m of script.matchAll(/node\s+(?:--test\s+)?(test\/[^\s&|;]+)/g)) files.push(m[1]);
  return files;
}

export async function captureSurface(repo = REPO) {
  const pkg = readPackage(repo);
  return {
    schema: 'scroll-regression-surface/v1',
    version: pkg.version,
    exports: await captureExports(repo),
    wildcard: await captureWildcardModules(repo),
    types: captureTypes(repo),
    cli: captureCli(repo),
    ciFiles: captureCiFiles(repo, 'ci'),
    testFiles: captureCiFiles(repo, 'test'),
  };
}
