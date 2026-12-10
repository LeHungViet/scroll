// Record a regression golden from the CURRENT tree. Run it only on a released baseline, or on
// purpose when a change is meant to alter a recorded contract (and say so in the CHANGELOG).
//   node test/regression/record.mjs surface    → test/golden/surface.json
//   node test/regression/record.mjs behavior   → test/golden/behavior.json
//   node test/regression/record.mjs suite      → test/golden/suite.json (runs the whole ci suite)
import fs from 'node:fs';
import path from 'node:path';
import { captureSurface, REPO } from './surface.mjs';

const what = process.argv[2];
const goldenDir = path.join(REPO, 'test', 'golden');
fs.mkdirSync(goldenDir, { recursive: true });

function write(name, data) {
  const file = path.join(goldenDir, name);
  // Goldens stay pure ASCII (locale data recorded from exported constants is \u-escaped),
  // so the public-repo language gate never has to special-case them.
  const json = JSON.stringify(data, null, 1).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  fs.writeFileSync(file, json + '\n');
  console.log(`recorded ${path.relative(REPO, file)} (${fs.statSync(file).size} bytes)`);
}

if (what === 'surface') {
  const s = await captureSurface(REPO);
  const prev = fs.existsSync(path.join(goldenDir, 'surface.json'))
    ? JSON.parse(fs.readFileSync(path.join(goldenDir, 'surface.json'), 'utf8')) : {};
  s.orphanAllowlist = prev.orphanAllowlist || [];
  write('surface.json', s);
} else if (what === 'behavior') {
  // `record.mjs behavior a,b` re-records only scenarios a and b and keeps every other record,
  // so an intended contract change touches exactly the scenarios it is meant to touch.
  const { runAllScenarios } = await import('./scenarios.mjs');
  const only = process.argv[3] ? process.argv[3].split(',').map((x) => x.trim()).filter(Boolean) : null;
  const fresh = await runAllScenarios(only);
  const file = path.join(goldenDir, 'behavior.json');
  if (only && fs.existsSync(file)) {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const n of only) {
      if (!fresh.scenarios[n]) { console.error(`unknown scenario ${n}`); process.exit(2); }
      prev.scenarios[n] = fresh.scenarios[n];
    }
    write('behavior.json', prev);
  } else {
    write('behavior.json', fresh);
  }
} else if (what === 'suite') {
  const { runSuite } = await import('./suite.mjs');
  const r = await runSuite({ record: true });
  if (!r.ok) { console.error('suite is red; refusing to record a red baseline'); process.exit(1); }
  write('suite.json', r.golden);
} else {
  console.error('usage: node test/regression/record.mjs surface|behavior|suite');
  process.exit(2);
}
