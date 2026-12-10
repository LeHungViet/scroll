// SCROLL 2.33 regression net — layers L4–L6 (behavior, prompt cache, sync file-system cost).
//
// Replays the scenarios in test/regression/scenarios.mjs (scripted model, fixed clock, temp
// dirs) and compares them with test/golden/behavior.json, recorded on the last release:
//   L4 results, error codes, files, log row shapes: additive comparison (new keys may appear,
//      recorded values may not change);
//   L5 every model call: the normalized system prompt (Region A) hash and size must match exactly;
//   L6 synchronous fs calls during a host turn may not increase.
// A scenario missing from the golden is reported and passes (record it on purpose).
// Re-record only on purpose: node test/regression/record.mjs behavior
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compareAdditive } from './regression/compare.mjs';
import { runAllScenarios } from './regression/scenarios.mjs';
import { REPO } from './regression/surface.mjs';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✔ ${name}`); pass++; } catch (err) { console.error(`  ✖ ${name}\n${err?.message || err}`); fail++; }
}

const golden = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'golden', 'behavior.json'), 'utf8'));
const current = await runAllScenarios();
console.log('SCROLL regression net L4–L6 — behavior vs the recorded release');

const SYNC_FS = 'turn1SyncFs';

for (const [name, base] of Object.entries(golden.scenarios)) {
  const cur = current.scenarios[name];
  await t(`L4 ${name}: same results, codes, files and log shapes (additions allowed)`, () => {
    assert.ok(cur, `scenario ${name} no longer runs`);
    assert.ok(!cur.$scenarioThrew, `scenario ${name} threw: ${cur.$scenarioThrew}`);
    const b = { ...base }; const c = { ...cur };
    delete b[SYNC_FS]; delete c[SYNC_FS];
    delete b.modelCalls; delete c.modelCalls;
    const diffs = compareAdditive(b, c, name);
    assert.equal(diffs.length, 0, `${diffs.length} behavior change(s)\n    ${diffs.slice(0, 30).join('\n    ')}`);
  });
  if (base.modelCalls) {
    await t(`L5 ${name}: the model receives the same system prompt (Region A) on every call`, () => {
      const bc = base.modelCalls; const cc = cur?.modelCalls || [];
      assert.equal(cc.length, bc.length, `model calls: expected ${bc.length}, got ${cc.length}`);
      const diffs = [];
      bc.forEach((x, i) => {
        if (cc[i].systemHash !== x.systemHash || cc[i].systemChars !== x.systemChars) diffs.push(`call ${i}: system prompt changed (${x.systemChars} → ${cc[i].systemChars} chars)`);
        compareAdditive({ messageRoles: x.messageRoles, lastUser: x.lastUser, toolNames: x.toolNames }, { messageRoles: cc[i].messageRoles, lastUser: cc[i].lastUser, toolNames: cc[i].toolNames }, `call ${i}`, diffs);
      });
      assert.equal(diffs.length, 0, diffs.join('\n    '));
    });
  }
  if (base[SYNC_FS]) {
    await t(`L6 ${name}: a host turn makes no more synchronous file-system calls than before`, () => {
      const keys = new Set([...Object.keys(base[SYNC_FS]), ...Object.keys(cur?.[SYNC_FS] || {})]);
      const over = [...keys].filter((k) => (cur?.[SYNC_FS]?.[k] ?? 0) > (base[SYNC_FS][k] ?? 0)).map((k) => `${k}: ${base[SYNC_FS][k] ?? 0} → ${cur[SYNC_FS][k]}`);
      assert.equal(over.length, 0, `more sync fs calls per turn: ${over.join(', ')}`);
    });
  }
}

for (const name of Object.keys(current.scenarios)) {
  if (!golden.scenarios[name]) console.log(`  · ${name}: new scenario, not in the golden yet (record it on purpose)`);
}

console.log(`\nregression behavior: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
