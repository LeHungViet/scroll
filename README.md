<!-- This is the PUBLIC, publishable README — the face of the framework devs see. EN by default (global dev audience). VN version available on request. -->

# 📜 SCROLL — a harness for agentic loops

**Build AI agents as folders, not code.** A filesystem-native harness: an agent is a directory of markdown, the LLM does the work, a thin CLI coordinates. No engine, no database, no runtime lock-in. Runs the same locally and in the cloud — and gives you the **outer loop** (loop engineering) so an agent finds its own work, does it, verifies it, and remembers it, without you prompting each turn.

```bash
npm i -g @agentpro/scroll
scroll new researcher                 # scaffold a compliant agent (L1-ready: hard-rules + 3 gold evals)
scroll build researcher               # render it for Cowork / Codex / Gemini / voice
scroll run  researcher --task "…"     # inner loop: one harnessed run — capped, gated, checkpointed
scroll loop LOOP.md                   # outer loop: schedule + find work + stop conditions
```

`MIT` · `Node >= 20` · **Spec v2.23** · **`@agentpro/scroll` 2.23.0** + **`@agentpro/scroll-telegram` 2.23.0** · zero runtime deps · runs on Claude · OpenAI/Codex · Gemini · Grok

> **GitHub topics:** `loop-engineering` · `agent-harness` · `agentic` · `agentic-loops` · `ai-agents` · `autonomous-agents` · `tool-retriever` · `llm` · `mcp`

---

## Why SCROLL

Most agent frameworks make you import a heavy runtime (graphs, schedulers, vector DBs) and lock you to one model vendor. SCROLL bets the opposite way:

| | Heavy frameworks | **SCROLL** |
|---|---|---|
| An agent is… | an object in code | **a folder of markdown** |
| State lives in… | a database / session | **the filesystem + git** |
| Orchestration | the framework runtime | **a declarative DAG you advance deterministically** |
| Safety | hope the model behaves | **risk-tiered gates + grounding, enforced in code** |
| Model | locked to one vendor | **vendor-neutral — one definition, any runtime** |
| The whole framework | a dependency tree | **a convention + one small CLI** |

The thesis in one line: **SCROLL doesn't try to make the model smarter — it makes the model's built-in weaknesses unable to cause harm.** Every mechanism below compensates for a specific model failure mode.

| Mechanism | The model weakness it neutralizes |
|---|---|
| Risk-tiered permission matrix | the model doesn't understand *consequences* |
| Grounding pre-check | *hallucination* (inventing ids / amounts) |
| Tool-boundary enforcement | *sycophancy* — it can't be trusted to stop itself |
| External eval (gold cases) | biased self-assessment |
| Comprehension digest | the *user's* passive over-delegation |

---

## Implementation status (2026-12 · v2.33)

- **Persistent agents (v2.33.0, all off by default)** — an agent that runs for weeks needs more than a chat loop. §78 `host.halt()` / `resume()`: a real stop for turns, ticks, jobs and tool calls, verified by read-back and kept across restarts. §12.1 rolling spend windows, a cross-turn loop guard and a live `setBudgetPolicy()`. §76 delayed outcomes on the original trace, flat trajectories and decision audit. §80 measurable goals (`scroll-goal/v1`) whose progress only counts machine- or person-verified observations — the agent cannot report its own success. §31.7 learning from real outcomes: lessons must cite outcomes, wait for review, and whole learning batches can be reverted. §77 online evaluation on real traces with a cross-vendor judge, drift attributed to a pack version or a learning batch, and a one-way rollback with quarantine. §79 a real trace becomes a redacted, ungraded eval case. A regression net (L1–L7: suites, API surface, constants, behaviour, prompt-cache prefix, per-turn file calls, consumer apps) was recorded on 2.32.2 before any change; `test/v233-persistent-agent-e2e.smoke.mjs` runs the whole loop.
- **§45.1 Turn usage per round (v2.32.1)** — a chat turn's `usage` keeps its token totals and adds `rounds`: one row per provider call (tool round, final synthesis, group self-review) with the model that served it, its tokens and the cost the provider reported (`usdMicros`). `usage.usdMicros` is the sum only when every round reported a cost, so a fallback round is never billed at the primary model's price. `ScrollAgentHost` passes it through; the budget governor prices each round at its served model. See `CHANGELOG.md`.
- **§73–§75 Multi-agent chains and one approval (v2.32.0)** — `scroll-approval-proof/v1`: a signed decision receipt any host verifies with the pure `verifyApprovalProof` (caller supplies trust keys, clock, policy and replay guard; L3 hard-locked work is never satisfied externally), one RFC 8785 + `sha256:` hashing rule, Ops receipts recorded as satisfied by an external proof without a second ticket, and shared vectors in `vectors/`. `scroll-task/v1` + `scroll-task-result/v1`: one envelope, result and six lifecycle messages (`offer · claim · progress · blocked · submit · release`) on the existing `scroll-remote-job/v1` ledger, with claims capped by host-declared capacity. §9.2 lets a rule-based host engine orchestrate (agents still never assign work to each other). §75 moves the core to capability names; 2.31 names are deprecated aliases until 2.33.0. Both new protocols are experimental until two hosts run them. See `CHANGELOG.md`.
- **§71 Multi-Channel Policy Lattice & Signed Receipts (`@agentpro/scroll/policy` · `scroll-policy/v1`, v2.23.0)** — zero-dep pure-function policy compliance engine (`lib/policy.js`, `types/policy.d.ts`) evaluating $E = C \sqcap F \sqcap R$ across `access`, `knowledge`, `tools`, `memory` (group sharing permanently `'isolated'`), and `behavior` (`sanitizeDisplayName`, closed-enum `buildReplyLanguageDirective`), with fail-closed empty `allowlist` -> `owner-only`, fail-closed `crit: true` extensions & obligations (`ERR_POLICY_UNSUPPORTED_CRITICAL`), transparent `ignored[]` advisory tracking, asymmetric host transition guard (`canTransitionFromHost`, `ERR_POLICY_WIDENING_FORBIDDEN`), RFC 8785 JCS `canonicalizeJson`/`computePolicyHash`, and workspace/binding-scoped HKDF-SHA256 signed policy receipts (`signPolicyReceipt`/`verifyPolicyReceipt` with constant-time `timingSafeEqual` and monotonic `policyRev`).
- **BYOA Zero-Bleed Memory, Owner-Proof Gate, OTP Linking & SSRF-Hardened W24 Control Plane (v2.22.0)** — 4-layer workspace-scoped Unified Memory isolation, strict owner-proof & non-owner OTP identity linking, SSRF-hardened media URL guards, and HKDF-signed `w24-control/v2` replay-protected control plane.
- **§70 Global Proactive Attention Engine (v2.21.0)** — domain-agnostic, zero-dep coordination kernel (`lib/proactive.js`, `lib/proactive-store.js`, `@agentpro/scroll/proactive`) uniting Smart Alerts, Calendar, Email, Crons, Group Mentions, and Durable Jobs under `scroll-signal/v2` + `scroll-outbox/v1`: strict `AudienceLattice` one-way ACL (`room_scoped -> owner_dm`, cross-agent default DENY), structured versioned deduplication (`claimOutboxSlot` + 2-phase real `providerMessageId` receipts, `unknown` anti-retry), 4-axis read-time correlation without lifecycle merge, `FocusGuard` deferral + escalation bypass, 0-LLM Calendar JIT triggers, Cron tool side-effect fence (`deliveryMode`, `probeRuns` vs `llmRuns`), LLM `P0`/`P1` veto immunity in `alerts-controller.js`, cross-host `alerts.lock` TTL recovery + retention pruning in `lib/alerts.js`, and pure `importLegacyAlertCasesV1` migration preserving `sa:<caseId>:<verb>`.
- **§57–§63 Durable Multi-Day Execution, Fair-Share Async 202 & Zero-Exposure `SecretProvider` (v2.16.1–v2.20.0)** — 8-state CAS `DurableJob` kernel (`lib/durable-jobs.js`, 15 min to 30 days, DM & Group) with `Ticket` `specHash` immutability, fail-closed token-bound `TurnContextRegistry` (`lib/turn-context.js`), Dual-Speed 0-LLM Probe Wake Bus (`lib/job-wake-bus.js`, anti-SSRF named probes, `MIN(nextDueAt)` + 20s sweep), 3-principal Group/Requester authority (`effectiveScope = snapshot ∩ live`, `inlineWaitSec = 0` non-blocking asks, `intentRev` steering), opt-in `IDENTITY.autonomy` + 4-branch error dispositions + Re-Observe First + Morning Digest + candidate-only Wake Cues (`lib/autonomy.js`), Companion Fair-Share DRR + post-`DesktopMutex` `resourceFence` + Async `202 Accepted` (`scroll-remote-job/v1`, 31-day receipt reconciliation), Owner-DM-only `SecretProvider` (`lib/secret-provider.js`, `secret_args`, HTTPS `secret_destination`, `step_up`, 2-way reverse redaction), and the deterministic 72-hour fault-injection eval (`npm run eval:multiday`, 10/10 Go/No-Go gates).
- **§47.2 Portable Tool Retriever & Room-Sticky Group Cache (v2.5)** — zero-dep `lib/tool-retriever.js` (`C/V/E` 3-set architecture, multi-field BM25F + batch `queries[]`, host JSON Schema argument validator, Transparent Unwrap `tool_invoke`, `<available_tools>` capped `<= 1,500` tok compressing 226+ tools to `< 5K` tok across all 4 providers), Room-Sticky group posture (`prefixHash` 100% invariant across alternating Owner/Teammate/Guest turns), `.scroll/mcp.lock.json` TOFU pinning (`scroll mcp diff|approve`), ASI04 prompt-injection quarantine, and `scroll check` ban on `npx …@latest`.
- **Hardened Security Boundary, OS Sandbox & D16 Production Telemetry (v2.5)** — `lib/sandbox.js` (macOS Seatbelt / Linux Bubblewrap + sanitized env allowlist), `lib/vault.js` (AES-256-GCM encrypted vault + fail-closed `${vault:KEY}`), DNS/IPv6/CGNAT `100.64.0.0/10` + manual-redirect SSRF guard + `egress_allow`, provenance-tagged §22 grounding (anti-laundering) + buffered external streaming, single-use per-call approval tokens + `canApprove()`, fail-closed read-only `confirmEffect` probes, `lib/chat-telemetry.js` (OTel GenAI `events.jsonl`, hash-chained `audit.jsonl` + `scroll audit --verify-chain`, `IDENTITY.budget` + loop/error circuit breakers, single-writer PID lock), per-conversation mutex, per-round JSONL crash recovery, and §34 `openSkills()` wired into live chat.
- **4-Provider Parity, Streamable HTTP MCP, Compaction Recovery & Multi-Turn `pass^k` Evals (v2.5)** — real SSE streaming, parallel function calling, `thinking`/`thoughtSignature` preservation, `images`, and `authStore` failover across OpenAI, Anthropic, Gemini, and Codex App-Server (`base64` vision temp-file bridge + turn-bound RPC callbacks); Streamable HTTP MCP (`Mcp-Session-Id` + HTTP `404` re-init + `Promise.allSettled` isolation); token-aware compaction + `400 context_length_exceeded` auto-recovery; `runChatEvals()` (`scroll eval --chat --trials k`); and lockstep 2-package monorepo (`@agentpro/scroll` with `@agentpro/scroll/chat` + `@agentpro/scroll-telegram`, both `dependencies: {}`).
- **§45–§50 Interactive Chat Runtime, Unified Auth, Live Tools/MCP, Multimodal, Timezone Scheduler & Async Workers (v2.0)** — `lib/chat-session.js`, `lib/memory-tracker.js` (channel-agnostic 3-axis `user` / `group` / `member` memory + L5 lessons + nightly Dream), `lib/auth.js` (file-locked OAuth 2.0 PKCE + localhost loopback callback + Device Flow + 429 failover), `lib/codex-app-server.js`, `lib/scheduler.js`, `createWorkerPool`, and `memoryStore.searchHybrid`.
- **§44 Large deployment knowledge retrieval & source-aware grounding (v1.10)** — deterministic BM25 + heading + bigram + code retrieval over `knowledge/`, conversational deliverable mode, and source-aware grounding.
- **§42–§43 Per-turn internal/external boundary, group wall, `style:` & Voice hooks (v1.9)** — verified-ID audience classifier, group lowest-trust content wall, machine-enforced `style:` block, official Voice plugin hooks with claims-invariant protection.

**Built & tested** (`npm test` runs all 24 smoke, unit & gate suites with mutation self-tests and isolated `/tmp` tarball verification):

- **§38–41 People in the agent team** — every person gets a **card** (`people/<slug>.md`) they write themselves: how to address them, their roles, what they may approve, which channels reach them, and a short note capped by code. Cards live **outside** `agents/`, so an agent folder stays shareable. Agents bind to **roles** (`serves: [owner]`); the deployment maps roles to people, and every agent of the team — sub-agents included — loads the same card into its cached prefix, so changing how a person is addressed is one edit, not one per agent. A person can **own a step** in `WORK.md`: the run asks them, stops there, and resumes when they (and only they) mark it done. An approval **names its approver**, and the runner checks that person's card — action class, amount, the deployment's ceiling — before the gate opens; every decision goes to a hash-chained audit trail. `scroll audit` fails when a card, a `USER.md` or a `people/` folder travels inside an agent folder, a skill or a plugin. Agents never edit cards: they propose, and the person decides. The suite plants seventeen bugs in the people and runtime code and fails unless each is caught.

- **§34–36 Skills** — use the skills you already have. A SCROLL agent reads skills in the open Agent Skills format (`SKILL.md`) from its own folder, the repo, and any read-only folder you point it at — another agent tool's skills folder included — with clear precedence and no copying. **The model only sees what passed**: every skill is validated and scanned (live credentials, exfiltration, remote-code pipes, destructive commands, hidden text, prompt injection) before it reaches the index, and scanned again at read time if it changed; how strict the scan is depends on how much you trust the source, and there is no flag to force a blocked skill in. Skills built around tools the agent lacks are hidden; the rest get a map from their tool names to the agent's (`AskUserQuestion → ask_owner`) without editing a line of the skill. The index is byte-stable for the prompt cache, capped by count and tokens, and `skill_list` / `skill_view` reach the rest. `scroll skill eval` runs each case **with and without** the skill on every model you name, with a blind judge, and says whether the skill earns its tokens (`keep`, `retire-or-rewrite`, `fix`). The suite plants eight bugs in the loader and fails unless each is caught.

- **§31–33 Subject memory** — one memory per person, group, project or agent, shared by every surface that talks to it (voice, chat, messaging, other agents). **The agent proposes; the machine decides**: a fact is accepted only with a verbatim quote from a stored turn **of the person it is about**, through one five-layer gate (taxonomy · evidence · provenance floor · sensitivity + secret scan · instruction-like content). Sessions and day notes give the agent continuity across surfaces; the load contract is built by code, frozen for the session and hashed (cacheable, replayable). Search is deterministic and every read is logged. **Forget reaches every copy** — journal, checkpoints, stored turns, cards, ledgers — and a tombstone stops it from being learned again. Groups share facts by namespace; one member never sees another's. Zero dependencies, no vector DB, files only; the test suite plants six bugs in the memory code and fails unless each is caught.

- **§28 Effect confirmation** — a write is not "done" because the call returned a non-error. `lib/effects.js` re-reads the state with a **separate** probe and checks a declared predicate; a mismatch emits `effect_unconfirmed` and fails the step. `financial`/`destructive` writes with no `confirm` are blocked (fail-closed) and flagged by `scroll audit`. Corollary: an unknown input field is rejected, never dropped — silently dropping input is how a system reports success for work it never did.
- **§29 Ungraded is not pass** — `verdict` is ternary (`pass | fail | ungraded`). "No check ran" is counted separately and never folded into `ok`; a judge that could not run says nothing, so it grades `ungraded` rather than `fail`.
- **§30 Fixture provenance** — gold cases declare `fixture.provenance` (`product-path | recorded | synthetic`); `scroll eval` prints it beside every verdict and `scroll audit` flags a suite built only on hand-made fixtures — the shape where a scheduler's *execute* path is green while its *arm* path was never run once.

- **Inner loop** `scroll run` — deterministic DAG advance from `WORK.md`, single controller, cost-gate, append-only `blackboard/`, hard caps + circuit breaker, stable-prefix caching, model routing, deterministic non-LLM steps, verify-before-done, per-tick checkpoint, `events.jsonl`.
- **Risk-tiered permissions** — five tiers (`read_only · reversible_write · external_comm · financial · destructive`), enforced at the **action boundary in code** (not the prompt). Risk is declared as data in `.mcp.json` / `IDENTITY.security`, never read from prose.
- **Grounding pre-check** — before a `financial`/`destructive` action, every critical parameter must trace to a real prior source; a fabricated id/amount **never executes**.
- **Outer loop** `scroll loop` + `LOOP.md` — schedule, work-source, and stop conditions for self-directed runs. A loop with no stop condition is refused.
- **Comprehension digest** — every run writes a human-readable `digest.md` from the event stream (no model call), language-aware.
- **`scroll eval`** — gold cases run N times → machine checks + consistency (`pass^k`) + optional LLM-judge + hash-bound record. **(built — earlier docs called this roadmap; it ships.)**
- **Per-language token budgeting** — `scroll cost` / the cost gate scale by language (Vietnamese ≈ 1.8× English).
- **Worktree-lite isolation** — parallel tasks get isolated working dirs (real `git worktree` with `--worktree` on a repo) so two agents never corrupt shared state.
- **Crash-resume** — `scroll run --resume` restores completed tasks from the checkpoint and finishes the rest **without re-billing**.
- **`scroll audit`** — convention scan + hash-bound compliance report (CI; `--verify`).
- **Extension installers** — `scroll mcp add` (wire an MCP server/connector into `.mcp.json`, with `${vault:KEY}` credentials + per-tool risk tiers), `scroll skill add` (install or scaffold a `SKILL.md` skill, attach it to an agent), `scroll plugin add` (unpack an agent-pack bundle: agents + skills + merged `.mcp.json`).

Providers: `mock` (offline) · `codex` · `claude` · `openai` · `anthropic` · `gemini`. On a case-gated live A/B eval the runtime cut billable tokens **50–88%** and latency **50–75%** vs an unstructured baseline, at equal-or-better quality.

**Roadmap:** AG-UI / OpenTelemetry event emission · storage adapters (S3/GCS/repo) · registry-backed discovery for `mcp add`.

---

## Quickstart

**1. Install** — `npm i -g @agentpro/scroll`

**2. Create an agent** — `scroll new` scaffolds a correct, **L1-ready** folder:
```
agents/atlas/
├── IDENTITY.md      # who it is + security (risk tiers) — machine-readable frontmatter
├── SOUL.md          # how it thinks (you write this part)
├── TOOLS.md         # what it can use
├── hard-rules.md    # rules it must never break
├── memory/          # what it remembers
└── evals/           # 3 gold cases — graded by `scroll eval`
```

**3. Build, run, loop:**
```bash
scroll check atlas             # validate structure (pre-commit + CI)
scroll build atlas             # → Cowork / Codex / Gemini / Claude-subagent / A2A
scroll run   atlas --task "…"  # inner loop: deterministic, capped, gated, checkpointed
scroll loop  LOOP.md           # outer loop: scheduled, self-directed, with stop conditions
```

---

## Inner loop vs. outer loop (loop engineering)

The shift the field is naming **loop engineering** is from writing prompts to designing the *system that prompts the agent*. SCROLL gives you both halves explicitly:

- **`scroll run` — the inner loop.** One harnessed execution of a `WORK.md`: advance the DAG, act inside a step, verify, checkpoint.
- **`LOOP.md` + `scroll loop` — the outer loop.** Defines **when** to start an inner loop (`schedule`), **where** it finds work (`work_source`), and **when to stop** (`stop_conditions` — required). It rides your host scheduler (cron / scheduled-tasks); there's no daemon engine.

```yaml
# LOOP.md
id: market-watch-daily
controller: lead
schedule:       { cron: "0 7 * * *" }
work_source:    { type: work_file, query: WORK.md }
stop_conditions:{ max_runs_per_day: 4, budget_usd_per_day: 5, halt_on: [gate_denied, verify_fail] }
digest: required
```

The outer loop **never escalates privilege** — every action inside still passes the permission matrix below — and writes a digest after every run.

---

## Safety: risk tiers + grounding, enforced in code

A model is sycophantic and prompt-injectable, so it can't be trusted to stop before a dangerous action. SCROLL puts the gate in **deterministic code, in front of the action**.

**Five tiers, lowest → highest consequence**, each mapped to a policy:

| tier | default policy |
|---|---|
| `read_only` | auto |
| `reversible_write` | auto + log |
| `external_comm` | soft-hold |
| `financial` | must-approve **+ grounding** |
| `destructive` | must-approve **+ grounding** |

Risk is **data, not prose** — declared per-tool in `.mcp.json` or per-namespace in `IDENTITY.security` (a label a model can read is just another prompt it can be talked out of):

```yaml
# IDENTITY.md
security:
  risk_defaults: { fs.read: read_only, shell.exec: destructive, mcp.*: external_comm }
  approval:      { financial: must-approve, destructive: must-approve }
```

`must-approve` blocks until an approval file appears under `control/approvals/`. With a team configured, that file must say who approved (`scroll people approve <gate> --run <dir> --by <slug>`), and the runner checks that person's card before the gate opens — see [People](#people-in-the-agent-team). **Grounding** runs first for `financial`/`destructive`: every declared parameter (a product code, an amount, a customer id) must trace to a real source seen earlier in the run — otherwise the action is **denied and never runs, even if "approved."** An invented invoice can't be issued.

---

## Multi-agent, the safe way

Agents coordinate through **files**, not a message bus:

- **`WORK.md`** — the task chain as a declarative DAG. One *controller* owns it: an agent or, since 2.32, a rule-based host engine (`controller: engine:<name>`). Agents never hand work to each other (this prevents the #1 multi-agent failure: infinite handoff loops). A deterministic runner advances it; the LLM only acts *inside* a step.
- **`blackboard/`** — a shared space where agents post discoveries (one append-only file each).
- **Worktree-lite isolation** — parallel tasks write to isolated dirs, so two agents never collide.

Default is **single-agent**. Multi-agent is opt-in and only when a task is genuinely parallel — it costs ~15× the tokens, so SCROLL estimates cost (language-aware) *before* it spawns.

---

## People in the agent team

Agents are folders; people are **cards** — one per person, written by that person, kept **outside** `agents/` (and out of git by default):

```yaml
# people/ana-ruiz.md
---
slug: ana-ruiz
name: Ana Ruiz
address: { call_them: "Ana", self: "I" }     # every agent addresses her this way
roles: [owner]
authority: { approve: [send, pay, delete, publish], max_amount: 5000 }   # checked by code at the gate
channels: [email, chat]                        # names only; addresses live in a vault/connector
---
Runs the shop. Reports as three bullets before 9am. Never quote a price she has not confirmed.
```

```yaml
# scroll.config.yaml — the deployment maps roles to people
people:
  roles: { owner: [ana-ruiz], staff: [ben-ode] }
  authority_ceiling: { staff: { approve: [send], max_amount: 100 } }
```

```yaml
# agents/clerk/IDENTITY.md — the agent names a role, never a person
serves: [owner]
reports_to: role:owner
```

- Every agent serving `owner` loads Ana's card (fixed order, frozen for the run, in the cached prefix). Change her address once; every agent follows.
- A `WORK.md` step can be hers: `owner: person:ana-ruiz`. The run asks (request file + a `notify` event naming her channels), stops at that step, and continues after `scroll people done <task> --run <dir> --by ana-ruiz` and `scroll run --resume`.
- Agents never edit a card: `scroll people propose` queues a change; the person (or an admin role) accepts it.
- `scroll check people` validates the cards; `scroll audit` fails if a card or a `USER.md` ships inside an agent, a skill or a plugin.

Spec: [§38–41](./SPEC.md).

---

## Skills you already have

```yaml
# scroll.config.yaml — read-only folders; nothing else on the machine is read
skills:
  external_dirs:
    - { path: ~/.agents/skills, trust: trusted }
    - { path: ~/.claude/plugins, layout: claude-code-plugins, trust: trusted }
    - ~/shared/team-skills            # trust defaults to community: stricter scan
```

```bash
scroll skill sources --detect     # which skill folders of other tools exist here
scroll skill list --agent atlas   # what atlas can use; --all shows hidden / blocked / invalid and why
scroll skill index --agent atlas  # the <available_skills> block for its cached prefix
scroll skill scan --agent atlas   # skills-compat.json: ok · partial · hidden, with your overrides kept
scroll skill eval report-writer --provider codex,claude --judge
```

An agent that declares `skills.read` gets the index plus `skill_list` / `skill_view`; a `WORK.md` step can name `skills: [...]` to load them in full (and does not run if one is refused). Precedence: `agents/<name>/skills/` → `skills/` → `external_dirs` in order. Spec: [§34–36](./SPEC.md).

---

## Watch, control, and read back

```
runs/<id>/events.jsonl   # run_started · permission_decision · grounding_checked · cost_update · completed …
runs/<id>/digest.md      # human-readable summary — what it did, which dangerous tiers it touched, cost
```

- **Stream** the events (tail locally, or SSE/WebSocket in the cloud; types map to **AG-UI**).
- **Control** a live run by writing files: `control/pause`, `control/stop`, `control/steer.md`, or approve a gate under `control/approvals/`.
- **Read the digest** — so the owner understands the run instead of just trusting it (an antidote to passive over-delegation).

---

## Compliance is structural, not trust-based

SCROLL doesn't rely on you reading the docs — the correct path is the only one that works: a **scaffold** that's correct by default, a JSON **schema**, a **linter** (`scroll check`) in CI, a build that **refuses** invalid agents, an [`AGENTS.md`](./AGENTS.md) that teaches AI coding tools the rules, and **`scroll audit`** — a hash-bound report so a "pass" is tied to the exact file state and can't be faked.

---

## CLI reference

| Command | Does | Status |
|---|---|---|
| `scroll new <name>` | Scaffold an L1-ready agent folder | ✅ built |
| `scroll check <name>` | Validate structure (linter; pre-commit + CI) | ✅ built |
| `scroll build <name>` | Render one source → every runtime | ✅ built |
| `scroll run --work <f>` | **Inner loop** over a `WORK.md` (or `run <agent> --task`) | ✅ built |
| `scroll loop <LOOP.md>` | **Outer loop** — schedule + find work + stop conditions | ✅ built |
| `scroll eval <name>` | Gold cases N× → machine checks + consistency + judge | ✅ built |
| `scroll audit [name]` | Conventions + hash-bound report (CI; `--verify`) | ✅ built |
| `scroll registry` | Scan agents → a config/observability view | ✅ built |
| `scroll cost <task> [--language vi]` | Single vs multi token estimate (language-aware) | ✅ built |
| `scroll mcp add <name>` | Wire an MCP server / connector into `.mcp.json` (`${vault:KEY}` creds · per-tool risk) | ✅ built |
| `scroll skill add <ref>` | Install / scaffold a `SKILL.md` skill (`--agent` to attach); a skill the scan blocks is refused | ✅ built |
| `scroll skill list · view · index · scan · check · eval · sources` | Load skills from every source, see why one is hidden or blocked, write the compat sidecar, evaluate with vs without (§34–36) | ✅ built |
| `scroll plugin add <ref>` | Unpack an agent-pack bundle (agents + skills + merged `.mcp.json`) | ✅ built |
| `scroll memory <cmd>` | Subject memory: `new · link · show · snapshot · search · forget · review · member · consolidate · fsck · erase` | ✅ built |
| `scroll people <cmd>` | Person cards: `check · new · list · show · propose · review · approve · done · forget` (`scroll check people` = `scroll people check`) | ✅ built |

Useful `run` flags: `--for <slug>` (the person this step serves) · `--people <dir>` (where the cards are) · `--action <class> --amount <n>` (what an approver must cover), `--skill a,b` (load these skills in full for the task), `--subject <sid|alias> --memory-store <dir>` (load that subject's memory contract), `--resume` (crash-resume), `--worktree` (git-worktree isolation), `--risk <tier>`, `--auto-approve`, `--language <code>`, `--max-usd` / `--max-iterations`.

---

## Packaging & Opt-In Modules

SCROLL keeps the core runtime lightweight and zero-dependency; opt-in packages let you compose only the capabilities each agent needs:

| Package | Audience | What it adds |
|---|---|---|
| **`@agentpro/scroll`** | **Every agent** | Core CLI, loader, 4-provider loop, sandboxed tools, grounding, flat memory, scheduling |
| **`@agentpro/scroll-channel-w24`** | **Hosts that use the W24 relay** | The relay channel adapter that 2.31 shipped inside the core (signed relay events, push webhooks, control plane, SSRF-hardened media, access and hop guard); the core re-exports it as a deprecated alias until 2.33.0 |
| **`@agentpro/scroll-telegram`** | **Telegram bots** | Zero-dep multi-bot Telegram fleet adapter (polling, inline `/admin`, HITL buttons, vision, cron delivery) |
| **`@agentpro/scroll-continuity`** | **Any long-running agent** *(personal assistants, coordinators, ops bots, customer teams)* | Universal cross-session memory & state kernel: 6-table bi-temporal provenance SQLite ledger (`node:sqlite` + `FTS5`), POMR goal & pragmatic backlog parking (`B\|D\|U` + `wake_cues`, `SMR=0%` statutory lock), evidence-backed 5D peer style cards, async Sleep-Time worker (`as_of_seq` CAS), unbounded `continuity_recall`, and time-travel replay harness |
| **`@agentpro/scroll-advisory`** | **Deep vertical specialists only** *(tax/accounting, legal, HR compliance, clinical triage, audit, enterprise software support)* | Layers on top of `@agentpro/scroll-continuity`: Tri-Partite Domain Cortex (`T1` bi-temporal rules · `T2` verified CBR cases with auto-freeze · `T3` TTL Software Reality Atlas), Enabling 5-Step Consulting Lens & Tier `A/B/C/D` Boundary Guard, Anti-Pollution Apprenticeship Promotion Ladder, and 7-Metric Vertical Consulting Bench + 3-Stage Regression Gate |

Your *agents* are never packaged — they're folders you own and version, like `AGENTS.md`.

## Learn more
- [`SPEC.md`](./SPEC.md) — the formal agent-folder + frontmatter spec (incl. §13 prompt caching, §21 permissions, §22 grounding, §23 LOOP, §31–§33 memory, §38–41 people)
- [`docs/prompt-caching.md`](./docs/prompt-caching.md) — practical prompt caching guide across Anthropic, OpenAI, Codex App-Server, Gemini, and Grok
- [`AGENTS.md`](./AGENTS.md) — how AI coding tools follow SCROLL
- [`templates/`](./templates/) — a worked agent + a `WORK.md` + a `LOOP.md`

## License
[MIT](./LICENSE) © 2026 Agent Pro. Use it, fork it, ship it — just keep the copyright notice.

---

*SCROLL — a harness for agentic loops. Turn every AI subscription your team pays for into coordinated, governed, portable agents. Built by Agent Pro.*
