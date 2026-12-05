# Changelog

All notable changes to `@agentpro/scroll` and its workspace packages. Versions move in lockstep.
Releases before 2.32.0 are described in their commit messages and in `SPEC.md`.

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
