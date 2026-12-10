// SCROLL regression net — layer L1 (the existing suite, file by file).
//
// Runs every test file listed in the `ci` script, one process each, and counts the passing
// checks each file prints (✔ / PASS lines, or node:test "pass N"). Compared with
// test/golden/suite.json, recorded on the last release, a file must still exit 0 and must not
// report FEWER passing checks than before: a deleted or skipped check is a regression too.
//
//   node test/regression/suite.mjs          → compare with the golden (exit 1 on regression)
//   node test/regression/record.mjs suite   → record the golden (refuses a red suite)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { captureCiFiles, REPO } from './surface.mjs';

const ANSI = /\u001b\[[0-9;]*m/g;

export function countPasses(output) {
  const text = String(output || '').replace(ANSI, '');
  let perLine = 0;
  let summary = 0;
  for (const line of text.split('\n')) {
    if (/^\s*(✔|✓)\s/.test(line) || /^\s*PASS\b/.test(line) || /^\s*(ok|OK)(\s+\d+)?[\s.:-]+\S/.test(line)) perLine++;
    let m = line.match(/^ℹ pass (\d+)/);
    if (m) summary += Number(m[1]);
    m = line.match(/(\d+)\s+passed,\s*0\s+failed/i) || line.match(/\bALL\s+(\d+)(?:\/\d+)?\b.*\bPASS/i);
    if (m) summary = Math.max(summary, Number(m[1]));
    else if (/\bALL\b.*\bPASS(ED)?\b/i.test(line)) summary = Math.max(summary, 1);
  }
  return Math.max(perLine, summary);
}

export async function runSuite({ record = false, files = null } = {}) {
  const list = files || captureCiFiles(REPO, 'ci');
  const results = {};
  let ok = true;
  for (const f of list) {
    const isNodeTest = /\.test\.m?js$/.test(f);
    const args = isNodeTest ? ['--test', f] : [f];
    const t0 = Date.now();
    const r = spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } });
    const passes = countPasses(String(r.stdout || '') + '\n' + String(r.stderr || ''));
    results[f] = { exit: r.status, passes, ms: Date.now() - t0 };
    if (r.status !== 0) ok = false;
  }
  const golden = { schema: 'scroll-regression-suite/v1', files: Object.fromEntries(Object.entries(results).map(([f, v]) => [f, { passes: v.passes }])) };
  return { ok, results, golden };
}

export function compareSuite(golden, results) {
  const problems = [];
  for (const [f, base] of Object.entries(golden.files || {})) {
    const cur = results[f];
    if (!cur) { problems.push(`${f}: no longer runs`); continue; }
    if (cur.exit !== 0) problems.push(`${f}: exit ${cur.exit}`);
    if (cur.passes < base.passes) problems.push(`${f}: ${base.passes} → ${cur.passes} passing checks`);
  }
  for (const [f, cur] of Object.entries(results)) {
    if (!golden.files?.[f] && cur.exit !== 0) problems.push(`${f} (new): exit ${cur.exit}`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const goldenFile = path.join(REPO, 'test', 'golden', 'suite.json');
  const golden = JSON.parse(fs.readFileSync(goldenFile, 'utf8'));
  const { results } = await runSuite();
  const problems = compareSuite(golden, results);
  const total = Object.values(results).reduce((a, r) => a + r.passes, 0);
  const base = Object.values(golden.files).reduce((a, r) => a + r.passes, 0);
  console.log(`L1 suite: ${Object.keys(results).length} files, ${total} passing checks (baseline ${base})`);
  if (problems.length) {
    console.error('L1 regressions:\n  ' + problems.join('\n  '));
    process.exit(1);
  }
  console.log('L1 suite: no file lost a passing check');
}
