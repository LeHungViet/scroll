# Changelog

All notable changes to `@agentpro/scroll` and its workspace packages. Versions move in lockstep.
Releases before 2.32.0 are described in their commit messages and in `SPEC.md`.

## Unreleased — 2.33.0

Work in progress on `release/v2.33`. Everything new in 2.33 is opt-in; without new configuration
a host sees the 2.32.2 behavior.

### Added
- **Regression net (`npm run test:regression`).** Recorded on 2.32.2 before any 2.33 change, so
  later changes can only add to what a host depends on:
  - `test/v233-regression-surface.smoke.mjs` — every entry point and export (kind, arity,
    option names and their defaults), every exported constant/enum/default value, every
    `types/*.d.ts` declaration, every CLI command, and the test files `npm test` / `npm run ci`
    run. Additions pass; removals and changes fail.
  - `test/v233-regression-behavior.smoke.mjs` — ten scripted end-to-end scenarios (managed
    host turns, dedupe, stale epoch, group turn, scheduled tick, pack upgrade/rollback, tool
    loop, circuit breaker, budget cap, audit chain, promotion, scheduler pause, durable job,
    memory gate and dream, eval report) replayed with a fixed clock and compared with the
    recorded results; the system prompt the model receives must stay byte-identical (§13) and
    a host turn may not make more synchronous file-system calls.
  - `test/regression/suite.mjs` — runs every `ci` file and fails when a file loses a passing check.
  - Goldens in `test/golden/`; re-record only on purpose with `node test/regression/record.mjs`.

### Fixed
- `test/v224-runtime-wiring-and-tg-media.test.mjs` existed but was never run by `npm test` or
  `npm run ci`. It is now part of both, and the regression net fails on any future orphan test.

### Added (foundation)
- **One trace id per turn (SPEC §18.5).** `handleTurn`, `runScheduledTick` and `sendTurn` accept
  `traceId`; the host result, host telemetry row, session events, audit rows, every `toolTraces`
  entry (which also gains `ts`), the `cron_tick` row and a durable job's `origin.traceId` carry
  it. A supplied id is kept only when it is 1–128 characters of `[A-Za-z0-9._:-]`; otherwise a
  fresh `tr_` id is used. New exports `newTraceId`, `normalizeTraceId`.
- **One redaction module (SPEC §41.1).** `lib/redact.js` holds every rule as data:
  `REDACTION_PROFILES` (the exact 2.32 rule sets), `createRedactor`, and a strict profile
  (`redactText`, `redactValue`) plus `scanSensitive` for anything 2.33 persists or exports.
  `redactTelemetry`, `redactTelemetryText`, `redactTicketText` and `redactTicketPayload` return
  the same output as 2.32.2.
- **Independent judges (SPEC §29.1).** `runEvals({ judgeCrossVendor })` and
  `scroll eval --judge --judge-cross-vendor` refuse a judge from the graded model's vendor.
  `PROVIDER_VENDORS` / `providerVendor()`; a custom provider may declare `vendor`.
- `runEvals` reports `total` and `passRate` (over graded cases; `null` when none were graded).
- SPEC §52–§56 (packs, workspaces, principals, companion tools, managed host) written down as
  contracts; behavior unchanged.

### Fixed (foundation)
- **A pack switch without an eval report no longer records an invented 100% pass (SPEC §52.4).**
  Without `requireGate` the switch still happens and the gate is recorded `ungraded: true` with
  no `evalSummary`. With `requireGate` and no report the switch is now refused
  (`ERR_PROMOTION_GATE_FAILED: missing_eval_report`); before, the invented report let it pass.
- **A promotion gate now counts ungraded cases as failures (SPEC §29, §52.4).** A report with
  `ungraded > maxUngradedCases` (default 0) is refused; before, one passing case among many
  ungraded ones passed the gate.
- **A requested judge that cannot run no longer lets rubric cases pass silently (SPEC §29.1).**
  They are reported `ungraded` and the report carries `judgeUnavailable`.

### Added (halt and spend)
- **Agent halt (SPEC §78).** `host.halt({ scope: 'all' | 'background', reason, actor })`,
  `host.resume()`, `host.getHalt()`. A persisted switch (`runtime/halt.json`, or a shared
  `haltStore`) checked in memory at every entry point: turns, scheduled ticks, every tool call,
  and claims in a wired durable job store (`createScrollAgentHost({ durableJobs, agentId })`).
  Advances the epoch, aborts running turns (`ERR_AGENT_HALTED`), pauses the agent's jobs, and
  returns `ok` only after a read-back confirms nothing can still run. Job stores gain
  `haltAgent`, `resumeAgent`, `countRunnableAgentJobs`. `createHaltState` is exported.
- **Spend windows and loop guard (SPEC §12.1).** `budget.windows` (rolling `1h` / `24h` / …
  caps, persisted) and `budget.loopGuard` (the same failing tool call across turns and jobs).
  `host.setBudgetPolicy()` / `getBudgetPolicy()` apply a policy live, persist it and read it
  back. `budgetOnExceed: 'pause'` halts background work on a cap; a durable job opts in to
  `budget.onExceed: 'pause'`. Defaults are unchanged.
- `toolGate` runtime option: a host gate asked before every tool call (fail-closed).
- `createToolGroupResolver` (introspection).

### Fixed (halt and spend)
- **Disabled tool groups are enforced (G2).** `setToolPolicy({ disabledGroups })` was stored and
  shown but a tool of a disabled group could still be called. It is now refused at call time
  (`tool_group_disabled`).

### Added (outcomes and trajectories)
- **Delayed outcomes (SPEC §76.1).** `host.recordOutcome({ target: { traceId | turnId | jobId },
  verdict, score?, reason?, kpi?, goalId?, actor, idempotencyKey? })`, `host.listOutcomes()`,
  `createOutcomeLedger`, `normalizeDelayedOutcome`. Append-only, hash-chained
  (`runtime/outcomes.jsonl`), idempotent, redacted, read back; unknown fields are refused.
  `exportTelemetry()` gains `outcomes`.
- **Flat trajectories (SPEC §76.2).** `buildFlatTrajectory()` and `host.getTrajectory(traceId)`:
  one time-ordered list of steps for a trace across events, audit rows, host telemetry and
  outcomes, mapped to §18.1 and OpenTelemetry GenAI names (`TRAJECTORY_EVENT_MAP`).
- **Decision audit (SPEC §76.3).** Turn-scoped audit rows add `agentId`, `actingFor`,
  `policyRef` and `verdict`. New runtime option `policyRef`.
- `isSensitiveKey`: the strict redaction profile matches secret key names exactly (it no longer
  treats `passRate` or `outputTokens` as secrets).
- `classifyAuditDecision` (verdict + deciding rule for an audit row); `createAuditChain` options
  `redact` and `append(entry, { dedupe })`.

### Fixed (outcomes and trajectories)
- **`events.jsonl` no longer masks token counts.** The 2.32 telemetry redactor treated every key
  containing "token" as a secret, so `gen_ai.usage.input_tokens` / `output_tokens` were stored as
  `[REDACTED]`. Numbers under keys ending in `tokens` are now kept; credentials stay masked.

### Added (goals)
- **Persistent goals (SPEC §80).** `scroll-goal/v1` + `scroll-goal-observation/v1`: a measurable
  outcome with a target, deadline, review cadence and budget, declared in `USER.md` (`goals:`) or
  with `host.defineGoal()`. Observations from a probe, system or person count; the agent's own
  report never does. `evaluateGoalProgress` (pure) → `on_track | behind | at_risk | achieved |
  stale | no_data`. `host.reviewGoals()` (no model call) reports changes, closes achieved goals
  and opens bounded durable jobs for goals that opt in. A delayed outcome with `goalId` + `kpi`
  becomes an observation. Owners see goal status in Region C. Exports `createGoalStore`,
  `normalizeGoal`, `evaluateGoalProgress`; `scroll user check` validates `goals:`.
- Observation sources are derived by the host (registered probes, `trustedObservationSource`,
  the owner), never taken from the caller; goal changes need an authorized actor
  (`authorizeGoalChange`, default: the owner principal); achieved goals reopen when they
  regress. `withShortFileLockSync` is exported.

### Changed (found by the persistent-agent dogfood, D1)
- The online-evaluation judge grades the actual request and reply (redacted, from the transcript),
  not only the step names; `judgeTrajectory` takes `request` / `reply`. Exports
  `readTraceTranscripts` (one pass for many traces; ambiguous traces left out; bounded by file
  time and a byte budget). Only text parts are sent (`contentText`), redacted, as escaped JSON data.
- The drift window after an action holds only traces that ran after it (a late outcome on an older
  trace no longer re-enters the window and confuses attribution).
- Lessons are framed as owner-reviewed guidance to follow (with their limits), not as inert data:
  with the old wording a real model ignored an accepted lesson; with the new one it applied it (D2).
  SPEC §31.7 now states the two deployment rules lessons depend on (owner listed in `USER.md`;
  facts in knowledge, lessons for ways of working).
- When the lessons change, a conversation that saw older lessons starts a fresh provider-side
  thread at its next turn (inside its turn queue; other conversations keep theirs): after a learning
  batch was reverted, a reused Codex thread still held the reverted lesson (D2). Only
  person-reviewed lessons are framed as guidance; unreviewed ones stay in a data-only block.
- A goal probe reading that changes within the same minute is recorded (the per-minute idempotency
  key now includes the value); found by the real-model dogfood (D2).
- `PROVIDER_VENDORS` maps the CLI provider names (`claude-cli`, `codex-cli`, `grok-cli`) to their
  vendors: a Claude CLI judge grading an Anthropic API agent was wrongly taken as cross-vendor.
- The deprecated 2.32 aliases stay until **2.34.0** (`SCROLL_ALIAS_REMOVAL_VERSION`), since 2.33
  adds only and removes nothing.
- New end-to-end test `test/v233-persistent-agent-e2e.smoke.mjs`: the nine-step persistent-agent
  loop (measured goal, learning from outcomes, pack and lesson drift, spend cap, halt, promoted
  trace, audit) in CI.

### Added (promote a trace to an eval case)
- **Promote a trace (SPEC §79).** `host.promoteTraceToEval(traceId, { actor })` and
  `scroll eval <agent> --promote-trace <traceId> --state <runtimeDir>` turn one real trace into a
  recorded chat eval case: redacted, leak-checked (refused and not written on any finding), never
  overwriting, and `status: 'ungraded'` until a person writes its checks. Chat transcript rows
  carry `traceId`. `runChatEvals` reports `status: 'ungraded'` cases as ungraded (not run, never a
  pass; `ok` over graded cases). Exports `buildEvalCaseFromTrace`, `readTraceTranscript`.
- `reviewGoals()` evaluates a goal after its probe ran, so a reading taken during the review counts
  in that review (it was stamped a moment after the review started and could be skipped).

### Added (online evaluation and drift guard)
- **Online evaluation and drift guard (SPEC §77).** `onlineEval` + `judgeProvider` host options;
  `runOnlineEval()` samples real traces (deterministic by trace id; failures always), grades the
  whole trajectory (0-token checks first, then a cross-vendor judge; ungraded never averaged),
  compares a rolling window with a baseline and attributes a drop to a pack version or a learning
  batch. Policy `alert_only | require_approval` (default) `| auto_rollback`;
  `approveDriftAction`, `dismissDriftDecision`, `setOnlineEvalBaseline`, `getOnlineEvalStatus`.
- **One-way rollback with quarantine.** `rollbackPackTo({ version })` on host and workspace (never to
  an older state schema); no path activates a quarantined version (`ERR_PACK_QUARANTINED`, also
  `rollbackPack()`) until `releasePackQuarantine` by an authorized person. A refused or failed
  `upgradePack`/`rollbackPack` now leaves the host running on its current pack.
- Exports `normalizeOnlineEvalConfig`, `isTraceSampled`, `checkTrajectory`, `mandatoryReasons`,
  `judgeTrajectory`, `scoreSample`, `detectDrift`, `createOnlineEvalStore`.

### Added (learning from outcomes)
- **Learning from outcomes (SPEC §31.7).** Memory provenance `outcome_derived` (cites delayed
  outcomes the host resolves; `openStore({ resolveOutcomes })`), the `lesson.*` keys that only
  accept it, review-first by default (`policy.learn.require_review`), outcomes passed to
  `dream(sid, { outcomes })`, a `batchId` per dream and `revertDreamBatch(sid, batchId)`.
  Host: `lessons: { memory, subject }`, `learnFromOutcomes({ propose })`, `refreshLessons()`,
  `resolveOutcomes(ids)`; accepted lessons reach owner and internal turns as a Region C block
  (`lessons.shareWithExternal` to show them to external senders). Reverting a batch never displaces
  a newer lesson for the same key; a lesson accepted after review keeps its batch.

## 2.32.2 — 2026-12-07

Group conversations: the agent sees the right recent context and speaks only when invited.
Backward compatible. (Entry added in 2.33; the release itself shipped without one.)

### Changed
- **Group auto-context (SPEC §45, §70).** A sliding hot timeline floor (`minHotEvents` 25,
  `indexMaxEvents` 30, `indexMaxTokens` 1600) with stub and `excludeEventIds` filtering, peer
  attribution of other bots versus this agent, render-time owner display names, a deterministic
  rollup merge, and one group transcript instead of a flattened history when untrusted room data
  is present.
- **When to speak in groups.** A structural "directed at someone else" check runs before burst
  handling; mention patterns count as soft mentions; one canonical `attentionMode`; an
  invited-only active latch with an ambient budget; a Region C group-turn gate with a one-pass
  inline commitment; opt-in, fail-closed unsolicited self-review; voice rollback on `NO_REPLY`.

### Fixed
- `handleTurn` forwards `attentionMode`, `replyToTargetId` and `vetoedReason`.
- Channel policy keeps the `group_off` reason when `groupPolicy` is off or `allowGroups` is false.

### Added
- App Atlas compiler (`scroll-app-atlas` CLI and a reusable GitHub Action), zero dependencies.

## 2.32.1 — 2026-12-05

A multi-round chat turn now reports the model and the cost of every round. Backward compatible.

### Fixed
- **Turn usage lost each round's model and cost (SPEC §45.1).** The chat session summed only token
  counts across tool rounds and dropped the `model` and `usdMicros` each provider call returned.
  A host that prices the turn from `usage` therefore priced every round at the requested model:
  a round served by a fallback model ten times the price was booked ten times too low.
- **Budget governor priced fallback rounds at the requested model.** Each round is now recorded
  with the model that served it, so `pricingByModel` applies the fallback model's rate.

### Added
- `usage.rounds`: one row per metered provider call, in call order —
  `{ round, kind, model, uncachedInputTokens, cachedInputTokens, outputTokens, providerTotalTokens, usdMicros? }`.
  `kind` is `loop`, `synthesis` or `review`; `model` is the served model (`usage.model`, else the
  result's `model`), else the requested model; `usdMicros` only when the provider reported a finite
  cost ≥ 0.
- `usage.usdMicros`: the sum of the rows' costs, present only when every row reported one (a partial
  sum would under-bill; callers then price each row by its own model).
- `usage.model`: present only when every row was served by the same model.
- Types: `TurnUsageMetrics`, `TurnRoundUsage`; `UsageMetrics` gains optional `model` and `usdMicros`.

### Unchanged
- The four token totals keep their meaning and equal the sums over `rounds`; the result's top-level
  `model` is unchanged; `ScrollAgentHost.handleTurn` passes `usage` through as before.
- Calls outside the tool loop, the final synthesis and the group self-review (`spawn_worker`
  sub-calls, the grounding self-heal rewrite, the Response Economy and PlainSpeak rewrites) are still
  not in `usage`.

## 2.32.0 — 2026-12-05

Multi-agent chains led by one orchestrator, and one human approval that every host can accept.
Backward compatible: every 2.31 name keeps working as a deprecated alias until 2.33.0.

### Added
- **`scroll-approval-proof/v1` (SPEC §73, experimental).** A signed, portable decision receipt
  (Ed25519) carrying approval levels and approvers, policy version, tenant, action, record version,
  content and command hashes, operation id, expiry and audience. `verifyApprovalProof` is pure: the
  caller supplies trust keys, clock, policy context and replay guard; it refuses L3 hard-locked work
  and is never an execution key. `satisfyOpsApprovalWithProof` records a pending Ops receipt as
  `satisfied_by_external_proof` on the same receipt, without a second ticket.
- **One hashing rule.** `canonicalizeJcs` / `computeJcsHash`: strict RFC 8785 canonical JSON,
  `sha256:` + lowercase hex.
- **Shared vectors** in `vectors/scroll-approval-proof-v1.json` (shipped): public test keys,
  canonicalization cases and 17 verification cases (incl. expired, swapped payload, replay,
  L3-locked). `runApprovalProofVectors` runs them on Node.
- **`scroll-task/v1` + `scroll-task-result/v1` (SPEC §74, experimental).** One envelope (stable task
  id, chain id, hop, parent, capability, four-part contract, hashed data-only inputs, max risk,
  budget, deadline, language), one result (PASS / FAIL / UNGRADED, evidence, output, receipts, cost;
  UNGRADED fails a required gate) and six lifecycle messages (`offer`, `claim`, `progress`,
  `blocked`, `submit`, `release`). `applyTaskMessage` is a pure transition function;
  `createTaskLedger` persists through the existing `scroll-remote-job/v1` ledger (no new queue
  engine). Claims never exceed the host-declared capacity.
- New entry points: `@agentpro/scroll/approval-proof`, `./canonical-json`, `./tasks`,
  `./tasks-pure`; the pure kernels are also on `./edge`.
- **`@agentpro/scroll-channel-w24`**, an opt-in integration package holding the product-specific
  relay channel adapter.
- Host-loaded language lists (`defineSupportedLocales`, `getLocalePatterns(..., { supportedLocales })`)
  and host-registered schedule target kinds (`defineScheduleTargetKinds`,
  `validateScheduleTargetKind`).

### Changed
- **SPEC §9.2:** the single orchestrator of a chain may be an agent or a rule-based host engine
  (`controller: engine:<name>`). Agents still never assign work to each other; a hand-off from
  anyone but the orchestrator is refused (`ERR_TASK_AGENT_CANNOT_ASSIGN`). `parseWork` exposes
  `controllerKind`.
- **SPEC §75 neutral names:** Ops execution tiers are `browser_sandbox` and `computer_use`
  (route codes `ROUTE_BROWSER_SANDBOX`, `ROUTE_BROWSER_SANDBOX_NEEDS_LOGIN_HANDOFF`,
  `ROUTE_COMPUTER_USE`; router results add `canonicalTier`); job languages are `CORE_UI_LOCALES` and
  `BUILTIN_SUPPORTED_LOCALES`; the core schedule target kinds are `direct_message`,
  `session_binding`, `local_agent`.
- The SPEC header now tracks the package version (2.32 / 2.32.0), checked by a test.
- All workspace packages moved to 2.32.0 in lockstep (this also fixes the 2.31.0 lockstep check
  that was red on `main`).

### Deprecated (removed in 2.33.0)
- The tool-named Ops tiers and their route codes (`OPS_DEPRECATED_TIER_ALIASES`): still accepted,
  routed identically, answered in the caller's naming, one `DeprecationWarning`.
- The product-prefixed locale constants (`W24_CORE_UI_LOCALES`, `W24_SUPPORTED_LOCALES`).
- 2.31's product-specific built-in schedule target kinds: accepted only when the host passes no
  registry; register them with `defineScheduleTargetKinds`.
- Importing the relay channel from `@agentpro/scroll` or `@agentpro/scroll/channels`: the same
  exports, wrapped to warn once; import from `@agentpro/scroll-channel-w24` instead.

Silence the warnings with `SCROLL_NO_DEPRECATION=1` or Node's `--no-deprecation`.

### Fixed
- A non-English example string in the scheduler tool schema description (public-repo gate).
