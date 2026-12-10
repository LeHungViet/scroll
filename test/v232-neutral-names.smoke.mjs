// SCROLL 2.32 -- SC4 neutral names in the public core: capability-based Ops tiers, host-loaded
// language lists, host-registered schedule target kinds, the relay channel in its own integration
// package, deprecated aliases until 2.34.0, and the SPEC version tracking the package.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as edge from '../lib/edge/index.js';
import * as root from '../index.js';
import * as coreChannels from '../lib/channels/index.js';
import * as channelPkg from '../packages/scroll-channel-w24/src/index.js';
import {
  OPS_EXECUTION_TIERS,
  OPS_DEPRECATED_TIER_ALIASES,
  canonicalOpsTier,
  negotiateExecutionTier,
  normalizeOpsCartridge,
} from '../lib/ops-agent.js';
import {
  CORE_UI_LOCALES,
  BUILTIN_SUPPORTED_LOCALES,
  W24_CORE_UI_LOCALES,
  W24_SUPPORTED_LOCALES,
  defineSupportedLocales,
  getLocalePatterns,
} from '../lib/job-i18n.js';
import {
  CORE_SCHEDULE_TARGET_KINDS,
  SCHEDULE_TARGET_KINDS,
  defineScheduleTargetKinds,
  validateScheduleTargetKind,
} from '../lib/scheduler-pure.js';
import { listEmittedDeprecations } from '../lib/deprecation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const PRODUCT_TOKENS = /w24|botroom|bot_room|native_ap|dragon|river/i;

function cartridge(priorityOrder) {
  return normalizeOpsCartridge({
    appId: 'catalog',
    appName: 'Catalog',
    baseUrl: 'https://catalog.example.com',
    execution: { priorityOrder, sandbox: { enabled: true } },
  });
}

test('v2.32 SC4: Ops tiers are capability names; old names still route identically and answer in kind', () => {
  assert.deepEqual([...OPS_EXECUTION_TIERS], ['mcp', 'api_bridge', 'browser_sandbox', 'computer_use']);
  assert.ok(!OPS_EXECUTION_TIERS.some((t) => PRODUCT_TOKENS.test(t)));
  assert.equal(canonicalOpsTier('browser_sandbox'), 'browser_sandbox');
  assert.equal(canonicalOpsTier('nonsense'), '');

  const sandboxUp = { sandboxStatus: { ready: true, authenticated: false } };
  const neutral = negotiateExecutionTier({ cartridge: cartridge(['mcp', 'browser_sandbox']), ...sandboxUp });
  assert.equal(neutral.tier, 'browser_sandbox');
  assert.equal(neutral.canonicalTier, 'browser_sandbox');
  assert.equal(neutral.code, 'ROUTE_BROWSER_SANDBOX_NEEDS_LOGIN_HANDOFF');
  assert.ok(!PRODUCT_TOKENS.test(neutral.reason));

  const [legacySandbox, legacyVm] = Object.keys(OPS_DEPRECATED_TIER_ALIASES);
  const legacy = negotiateExecutionTier({ cartridge: cartridge(['mcp', legacySandbox]), ...sandboxUp });
  assert.equal(legacy.tier, legacySandbox, 'a 2.31 caller gets its own naming back');
  assert.equal(legacy.canonicalTier, 'browser_sandbox');
  assert.equal(legacy.needsLoginHandoff, neutral.needsLoginHandoff);
  assert.notEqual(legacy.code, neutral.code);

  const vm = negotiateExecutionTier({ cartridge: cartridge(['computer_use']), companionStatus: { online: true } });
  assert.equal(vm.code, 'ROUTE_COMPUTER_USE');
  const vmLegacy = negotiateExecutionTier({ cartridge: cartridge([legacyVm]), companionStatus: { online: true } });
  assert.equal(vmLegacy.tier, legacyVm);
  assert.equal(vmLegacy.canonicalTier, 'computer_use');

  const dupes = cartridge(['browser_sandbox', legacySandbox, 'mcp']);
  assert.deepEqual(dupes.execution.priorityOrder, ['browser_sandbox', 'mcp'], 'an alias and its canonical name are one tier');
  assert.deepEqual(cartridge(undefined).execution.priorityOrder, [...OPS_EXECUTION_TIERS]);
  assert.ok(listEmittedDeprecations().includes('SCROLL_DEP_OPS_TIER'), 'using an alias warns');
});

test('v2.32 SC4: hosts load their language list; product-named constants are aliases', () => {
  assert.equal(W24_CORE_UI_LOCALES, CORE_UI_LOCALES);
  assert.equal(W24_SUPPORTED_LOCALES, BUILTIN_SUPPORTED_LOCALES);
  assert.deepEqual([...defineSupportedLocales(['vi-VN', 'pt_BR', 'vi', 'in-ID'])], ['vi', 'pt', 'id', 'en']);
  assert.throws(() => defineSupportedLocales([]), TypeError);
  assert.throws(() => defineSupportedLocales(['not a tag']), TypeError);

  const host = getLocalePatterns('*', { supportedLocales: ['vi', 'ko'] });
  assert.deepEqual([...host.locales], ['vi', 'ko', 'en'], 'the host list, not a product list, decides "all"');
  const builtin = getLocalePatterns('*');
  assert.deepEqual([...builtin.locales], [...BUILTIN_SUPPORTED_LOCALES]);
  assert.ok(host.firstPersonPromise.length < builtin.firstPersonPromise.length);
  for (const name of ['CORE_UI_LOCALES', 'BUILTIN_SUPPORTED_LOCALES', 'defineSupportedLocales']) {
    assert.ok(name in edge && name in root, `${name} exported`);
  }
});

test('v2.32 SC4: schedule target kinds are host-registered', () => {
  assert.deepEqual([...CORE_SCHEDULE_TARGET_KINDS], ['direct_message', 'session_binding', 'local_agent']);
  const kinds = defineScheduleTargetKinds(['team_flow', 'crm_queue']);
  assert.deepEqual([...kinds], ['direct_message', 'session_binding', 'local_agent', 'team_flow', 'crm_queue']);
  assert.ok(Object.isFrozen(kinds));
  assert.throws(() => defineScheduleTargetKinds(['Bad Kind']), TypeError);
  assert.equal(validateScheduleTargetKind('team_flow', { targetKinds: kinds }).ok, true);
  assert.equal(validateScheduleTargetKind('other_flow', { targetKinds: kinds }).code, 'SCHEDULE_TARGET_KIND_UNREGISTERED');
  assert.equal(validateScheduleTargetKind('direct_message').ok, true);

  const legacyKinds = SCHEDULE_TARGET_KINDS.filter((k) => !CORE_SCHEDULE_TARGET_KINDS.includes(k));
  assert.equal(legacyKinds.length, 3, '2.31 built-ins remain only as deprecated aliases');
  for (const k of legacyKinds) {
    const unregistered = validateScheduleTargetKind(k);
    assert.equal(unregistered.ok, true, 'a host that has not migrated keeps working until 2.34');
    assert.equal(unregistered.deprecated, true);
    assert.equal(validateScheduleTargetKind(k, { targetKinds: defineScheduleTargetKinds([]) }).ok, false, 'a migrated host must register it');
  }
  assert.equal(validateScheduleTargetKind('made_up').ok, false);
});

test('v2.32 SC4: the relay channel lives in its own package; the core alias calls through and warns', () => {
  const pkgNames = Object.keys(channelPkg).filter((n) => n !== 'CORE_KIT_SOURCE').sort();
  const coreNames = pkgNames.filter((n) => n in coreChannels);
  assert.deepEqual(coreNames, pkgNames, 'every package export is still reachable from the core until 2.34');
  for (const n of pkgNames) assert.ok(n in root, `root still exports ${n}`);
  assert.equal(channelPkg.CORE_KIT_SOURCE, 'monorepo');

  const constNames = pkgNames.filter((n) => typeof channelPkg[n] !== 'function');
  for (const n of constNames) assert.equal(coreChannels[n], channelPkg[n], `${n} is the same value`);
  const fnName = pkgNames.find((n) => /^sign.*Webhook$/.test(n));
  const args = { secret: 'whsec_test', timestampSec: 1_780_000_000, rawBody: '{"a":1}' };
  assert.deepEqual(coreChannels[fnName](args), channelPkg[fnName](args), 'the alias returns exactly what the package returns');
  assert.notEqual(coreChannels[fnName], channelPkg[fnName], 'the alias is a deprecation wrapper');
  assert.ok(listEmittedDeprecations().includes('SCROLL_DEP_CHANNEL_ALIAS'));

  const alias = fs.readFileSync(path.join(REPO, 'lib', 'channels', 'w24.js'), 'utf8');
  assert.match(alias, /DEPRECATED alias, removed in 2\.34\.0/); // moved from 2.33.0 by decision K1 (2.33 additive only)
  assert.ok(!/node:crypto|node:dns|node:net/.test(alias), 'no channel implementation is left in the core');
  const pj = JSON.parse(fs.readFileSync(path.join(REPO, 'packages', 'scroll-channel-w24', 'package.json'), 'utf8'));
  const rootPj = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pj.version, rootPj.version);
  assert.deepEqual(pj.dependencies, {});
  assert.equal(pj.peerDependencies['@agentpro/scroll'], `^${rootPj.version}`);
});

// Machine gate: the SC4 product identifiers may appear in the core only where the deprecation
// window keeps them, and nowhere else (so they cannot creep back in).
const ALLOWED_PRODUCT_IDENTIFIERS = {
  'lib/ops-agent.js': 4,
  'lib/job-i18n.js': 2,
  'lib/scheduler-pure.js': 1,
  'lib/edge/index.js': 2,
  'types/ops.d.ts': 1,
  'types/edge.d.ts': 2,
};
const SC4_IDENTIFIERS = /\b(?:dragon_docker|river_cua_vm|ROUTE_DRAGON_\w+|ROUTE_RIVER_\w+|botroom_agent|native_ap|w24_flow|W24_CORE_UI_LOCALES|W24_SUPPORTED_LOCALES)\b/;

test('v2.32 SC4: product identifiers survive only inside the deprecation window', () => {
  const files = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) {
      const rel = path.join(d, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(js|mjs|ts)$/.test(ent.name)) files.push(rel.split(path.sep).join('/'));
    }
  };
  walk('lib');
  walk('types');
  files.push('index.js');
  const found = {};
  for (const f of files) {
    const lines = fs.readFileSync(path.join(REPO, f), 'utf8').split('\n').filter((l) => SC4_IDENTIFIERS.test(l));
    if (lines.length) found[f] = lines.length;
  }
  assert.deepEqual(found, ALLOWED_PRODUCT_IDENTIFIERS);
});

test('v2.32 SC4: the SPEC header tracks the package version', () => {
  const spec = fs.readFileSync(path.join(REPO, 'SPEC.md'), 'utf8');
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
  const head = /\*\*Version:\*\* (\d+\.\d+) .*\*\*Reference impl:\*\* `@agentpro\/scroll` (\d+\.\d+\.\d+)/.exec(spec);
  assert.ok(head, 'SPEC header must state Version and Reference impl');
  assert.equal(head[2], version, 'SPEC reference impl == package version');
  assert.equal(head[1], version.split('.').slice(0, 2).join('.'), 'SPEC version == package major.minor');
  assert.ok(spec.includes(`| ${head[1]} | ${version} |`), 'versioning table lists this release');
  for (const dir of ['scroll-telegram', 'scroll-continuity', 'scroll-advisory', 'scroll-channel-w24']) {
    const pj = JSON.parse(fs.readFileSync(path.join(REPO, 'packages', dir, 'package.json'), 'utf8'));
    assert.equal(pj.version, version, `${dir} is in lockstep`);
  }
});

test('v2.32 SC4: packed core and packed channel package install offline and work both ways', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-sc4-pack-'));
  try {
    const tarballs = path.join(tmp, 'tgz');
    fs.mkdirSync(tarballs);
    for (const dir of [REPO, path.join(REPO, 'packages', 'scroll-channel-w24')]) {
      const r = spawnSync('npm', ['pack', '--pack-destination', tarballs, '--silent'], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
    const tgz = fs.readdirSync(tarballs);
    const coreTgz = tgz.find((f) => /^agentpro-scroll-\d/.test(f));
    const chTgz = tgz.find((f) => f.startsWith('agentpro-scroll-channel-w24-'));
    assert.ok(coreTgz && chTgz, tgz.join(','));
    const listing = spawnSync('tar', ['-tzf', path.join(tarballs, coreTgz)], { encoding: 'utf8' }).stdout;
    assert.ok(listing.includes('package/vectors/scroll-approval-proof-v1.json'), 'shared vectors ship');
    assert.ok(!listing.includes('package/packages/scroll-channel-w24/package.json'), 'only the alias sources are embedded');

    const consumer = path.join(tmp, 'consumer');
    for (const [name, file] of [['scroll', coreTgz], ['scroll-channel-w24', chTgz]]) {
      const dest = path.join(consumer, 'node_modules', '@agentpro', name);
      fs.mkdirSync(dest, { recursive: true });
      assert.equal(spawnSync('tar', ['-xzf', path.join(tarballs, file), '--strip-components=1', '-C', dest]).status, 0);
    }
    fs.writeFileSync(path.join(consumer, 'package.json'), '{"type":"module"}\n');
    fs.writeFileSync(path.join(consumer, 'verify.mjs'), `
import assert from 'node:assert/strict';
import * as pkg from '@agentpro/scroll-channel-w24';
import * as channels from '@agentpro/scroll/channels';
import * as scroll from '@agentpro/scroll';
import * as edge from '@agentpro/scroll/edge';
import * as tasks from '@agentpro/scroll/tasks';
import vectors from '@agentpro/scroll/package.json' with { type: 'json' };
assert.equal(pkg.CORE_KIT_SOURCE, 'peer', 'standalone package resolves the core as a peer');
assert.equal(typeof pkg.createW24Client, 'function');
assert.equal(typeof channels.createW24Client, 'function', 'deprecated core alias still works from the tarball');
assert.equal(typeof scroll.verifyApprovalProof, 'function');
assert.equal(typeof edge.applyTaskMessage, 'function');
assert.equal(typeof tasks.createTaskLedger, 'function');
const fs = await import('node:fs');
const url = await import('node:url');
const vecPath = url.fileURLToPath(new URL('./node_modules/@agentpro/scroll/vectors/scroll-approval-proof-v1.json', import.meta.url));
const report = edge.runApprovalProofVectors(JSON.parse(fs.readFileSync(vecPath, 'utf8')), { hash: edge.computeJcsHash });
assert.equal(report.ok, true, JSON.stringify(report.results.filter((r) => !r.ok)));
console.log('CONSUMER_OK', vectors.version, report.passed);
`);
    const run = spawnSync(process.execPath, ['verify.mjs'], { cwd: consumer, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const packedVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
    assert.match(run.stdout, new RegExp(`CONSUMER_OK ${packedVersion.replace(/\./g, '\\.')} \\d+`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.32 SC4: deprecation helper warns once per code and respects the silence switch', () => {
  const code = `SCROLL_DEP_TEST_${crypto.randomBytes(3).toString('hex')}`;
  const seen = [];
  const onWarn = (w) => { if (w.code === code) seen.push(w); };
  process.on('warning', onWarn);
  return import('../lib/deprecation.js').then(async ({ warnDeprecatedOnce }) => {
    assert.equal(warnDeprecatedOnce(code, 'x'), true);
    assert.equal(warnDeprecatedOnce(code, 'x'), false);
    await new Promise((r) => setImmediate(r));
    process.off('warning', onWarn);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].name, 'DeprecationWarning');
  });
});
