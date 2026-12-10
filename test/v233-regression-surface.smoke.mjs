// SCROLL 2.33 regression net — layers L1–L3 (public surface, constants, types, CLI, ci list).
//
// The golden in test/golden/surface.json was recorded from the last release before any 2.33
// change. This test fails when the current tree REMOVES or CHANGES anything recorded there:
// an export, a function's arity, a constant/enum/default value, a declared type, a CLI command,
// or a test file in the `ci` script. Additions pass. Re-record only on purpose:
//   node test/regression/record.mjs surface
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compareAdditive, signatureOf } from './regression/compare.mjs';
import { captureSurface, REPO } from './regression/surface.mjs';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name}\n${err?.message || err}`); fail++; }
}

const golden = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'golden', 'surface.json'), 'utf8'));
const current = await captureSurface(REPO);
console.log(`SCROLL regression net L1–L3 — baseline ${golden.version} vs current ${current.version}`);

// An incompatible change passes only when it is listed, word for word, with the decision that allowed it.
const APPROVED = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'golden', 'approved-changes.json'), 'utf8')).changes;
function expectNoDiff(rawDiffs, label) {
  const diffs = rawDiffs.filter((d) => !APPROVED.some((a) => d === a.diff)); // exact, never a suffix
  assert.equal(diffs.length, 0, `${label}: ${diffs.length} incompatible change(s)\n    ` + diffs.slice(0, 40).join('\n    '));
}

await t('L2 every recorded entry point and export still exists with the same kind and arity', () => {
  const diffs = [];
  for (const [entry, names] of Object.entries(golden.exports)) {
    if (!current.exports[entry]) { diffs.push(`${entry}: entry point was removed`); continue; }
    compareAdditive(names, current.exports[entry], entry, diffs);
  }
  expectNoDiff(diffs.filter((d) => !/: expected .* got .*/.test(d) || /\.(\$fn|arity)\b|was removed/.test(d)), 'exports');
});

await t('L2 tool: the signature reader ignores comments but keeps strings, templates and regex literals intact', () => {
  /* eslint-disable */
  const a = function a({ x = 1, // it's a comment with an apostrophe
    y = /[//]/, z = 'q//x' } = {}) {};
  const b = function b(p = `a ${ 1 /* note */ } b`, q = 2) {};
  const c = function c(r = 4 / 2, s = /a\/b/g) {};
  assert.deepEqual(signatureOf(a.toString()), { x: '1', y: '/[//]/', z: "'q//x'" });
  assert.equal(signatureOf(b.toString())['#0'].replace(/\s+/g, ' '), '`a ${ 1 } b`');
  assert.equal(signatureOf(b.toString())['#1'], '2');
  assert.deepEqual(signatureOf(c.toString()), { '#0': '4 / 2', '#1': '/a\\/b/g' });
});

await t('L2 every file reachable through a wildcard entry point (./lib/*) keeps its exports', () => {
  const diffs = [];
  for (const [k, v] of Object.entries(golden.wildcard?.patterns || {})) {
    if (current.wildcard?.patterns?.[k] !== v) diffs.push(`exports[${k}]: ${JSON.stringify(v)} → ${JSON.stringify(current.wildcard?.patterns?.[k])}`);
  }
  for (const [mod, names] of Object.entries(golden.wildcard?.modules || {})) {
    if (!current.wildcard?.modules?.[mod]) { diffs.push(`${mod}: module was removed`); continue; }
    compareAdditive(names, current.wildcard.modules[mod], mod, diffs);
  }
  expectNoDiff(diffs, 'wildcard modules');
});

await t('L3 every recorded constant, enum and default keeps its recorded value (additions allowed)', () => {
  const diffs = [];
  for (const [entry, names] of Object.entries(golden.exports)) {
    if (current.exports[entry]) compareAdditive(names, current.exports[entry], entry, diffs);
  }
  expectNoDiff(diffs, 'constants');
});

await t('L2 every recorded type declaration is still exported from types/*.d.ts', () => {
  const diffs = [];
  for (const [file, names] of Object.entries(golden.types)) {
    const cur = new Set(current.types[file] || []);
    if (!current.types[file]) { diffs.push(`types/${file}: file was removed`); continue; }
    for (const n of names) if (!cur.has(n)) diffs.push(`types/${file}: ${n} was removed`);
  }
  expectNoDiff(diffs, 'types');
});

await t('L2 every recorded CLI command is still listed by `scroll help`', () => {
  const cur = new Set(current.cli);
  const diffs = golden.cli.filter((c) => !cur.has(c)).map((c) => `cli: command ${c} was removed`);
  expectNoDiff(diffs, 'cli');
});

await t('L1 every recorded test file is still run by `npm test` and `npm run ci`, and every listed file exists', () => {
  const diffs = [];
  for (const script of ['ciFiles', 'testFiles']) {
    const cur = new Set(current[script]);
    for (const f of golden[script] || []) if (!cur.has(f)) diffs.push(`${script}: ${f} no longer runs`);
    for (const f of current[script]) if (!fs.existsSync(path.join(REPO, f))) diffs.push(`${script}: ${f} does not exist`);
  }
  expectNoDiff(diffs, 'ci');
});

await t('L1 no test file under test/ is an orphan outside the ci script', () => {
  const cur = new Set(current.ciFiles);
  const allowed = new Set(golden.orphanAllowlist || []);
  const found = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(smoke\.mjs|test\.m?js)$/.test(e.name)) found.push(path.relative(REPO, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(REPO, 'test'));
  const orphans = found.filter((f) => !cur.has(f) && !allowed.has(f));
  expectNoDiff(orphans.map((f) => `orphan test: ${f}`), 'orphans');
});

console.log(`\nregression surface: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
