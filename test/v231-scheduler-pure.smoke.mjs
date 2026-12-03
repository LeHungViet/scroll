// SCROLL 2.31 -- Pure Zero-I/O Global Timezone & DST-Aware Scheduler Kernel Smoke Suite.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as edge from '../lib/edge/index.js';
import * as schedPure from '../lib/scheduler-pure.js';
import * as rootScroll from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..');

test('v2.31: lib/scheduler-pure.js has literally ZERO external or node:* imports', () => {
  const src = fs.readFileSync(path.join(REPO, 'lib', 'scheduler-pure.js'), 'utf8');
  const importMatches = [...src.matchAll(/^\s*(?:import|export)\s+.*?\s+from\s+['"]([^'"]+)['"]/gm)];
  assert.deepEqual(importMatches, [], 'scheduler-pure.js must have zero imports');
  assert.ok(!/\brequire\s*\(/.test(src), 'scheduler-pure.js must not call require()');
});

test('v2.31: @agentpro/scroll/edge and root re-export all scheduler-pure primitives', () => {
  const required = [
    'SCHEDULER_PURE_VERSION',
    'SCHEDULE_KINDS',
    'SCHEDULE_EXECUTION_MODES',
    'SCHEDULE_TARGET_KINDS',
    'isValidIanaTimeZone',
    'validateTimeZoneRequirement',
    'zonedParts',
    'formatInstantInTimeZone',
    'resolveWallClockOccurrences',
    'resolveOneShotInstant',
    'parseCronExpression',
    'parseCron',
    'matchesCron',
    'buildOccurrenceKey',
    'estimateMinCronIntervalMs',
    'computeNextOccurrence',
    'evaluateMisfireDecision',
    'evaluateScheduleAuthority',
    'SCROLL_SCHEDULER_TOOL_SCHEMAS',
    'runEdgeSchedulerConformance',
  ];
  for (const k of required) {
    assert.ok(k in edge && edge[k] !== undefined, `Missing edge export: ${k}`);
    assert.ok(k in schedPure && schedPure[k] !== undefined, `Missing scheduler-pure export: ${k}`);
  }
  assert.equal(edge.SCHEDULER_PURE_VERSION, 'scroll-scheduler-pure/1');
  assert.equal(rootScroll.SCHEDULER_PURE_VERSION, 'scroll-scheduler-pure/1');
});

test('v2.31: Golden DST & Conformance Suite passes 100% (NY, London, Lord_Howe, Leap Year, Misfire, Authority)', () => {
  const report = edge.runEdgeSchedulerConformance();
  assert.equal(report.ok, true);
  assert.ok(report.count >= 7);
});

test('v2.31: Multi-country one-shot civil wall-clock resolution (Asia/Ho_Chi_Minh vs America/New_York vs Asia/Tokyo)', () => {
  // Same civil wall clock "2026-12-04T09:00" maps to 3 distinct UTC instants across countries!
  const vn = edge.resolveOneShotInstant({ at: '2026-12-04T09:00', timeZone: 'Asia/Ho_Chi_Minh' });
  const ny = edge.resolveOneShotInstant({ at: '2026-12-04T09:00', timeZone: 'America/New_York' });
  const jp = edge.resolveOneShotInstant({ at: '2026-12-04T09:00', timeZone: 'Asia/Tokyo' });
  assert.equal(vn.ok, true);
  assert.equal(ny.ok, true);
  assert.equal(jp.ok, true);
  assert.equal(vn.fireAtMs, Date.UTC(2026, 11, 4, 2, 0, 0)); // UTC+7 -> 02:00Z
  assert.equal(ny.fireAtMs, Date.UTC(2026, 11, 4, 14, 0, 0)); // EST UTC-5 -> 14:00Z
  assert.equal(jp.fireAtMs, Date.UTC(2026, 11, 4, 0, 0, 0)); // JST UTC+9 -> 00:00Z

  // Anti-storm interval estimator catches 1-minute crons cleanly
  assert.equal(edge.estimateMinCronIntervalMs('* * * * *', 'UTC'), 60_000);
  assert.equal(edge.estimateMinCronIntervalMs('*/15 * * * *', 'UTC'), 15 * 60_000);
  assert.equal(edge.estimateMinCronIntervalMs('0 9 * * 1', 'Asia/Ho_Chi_Minh'), 7 * 24 * 60 * 60_000);

  // Relative offset bypasses wall-clock locality confirmation while still requiring valid IANA display TZ
  const rel = edge.validateTimeZoneRequirement({
    timeZone: 'UTC',
    timeZoneConfirmedByUser: false,
    isRelativeOffset: true,
  });
  assert.equal(rel.ok, true);
});
