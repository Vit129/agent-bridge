# agent-bridge — System Architecture

> Status: **active** (v2.8.3). Companion docs: [README.md](README.md) · [PRODUCT.md](PRODUCT.md) · [DESIGN.md](DESIGN.md) · [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md)

For the repository folder tree, module inventory, role-to-path mapping, entry points, and structure deviations, see [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md).

## Constraints & Objectives

- **Ecosystem Bridging:** Bridges Google Antigravity (agy) CLI and IDE developer workflows into Claude Code and OpenAI Codex CLI from one plugin tree, without modifying either host's internals.
- **Bridge, not engine:** heavy work (reading documents, browsing, transcription, image generation) belongs to agy. New capabilities start as a command `.md` plus prompt; runtime code is added only when the companion must do something itself (job tracking, test gates, usage).
- **Job Lifecycle & Tracking:** Long-running background jobs executed via `agy` must be tracked with robust status recovery and stdout/stderr logging.
- **Graceful Degradation:** Fails gracefully with actionable setup instructions if the local `agy` binary is unauthenticated or not installed on PATH.

## Subsystems

1. **Host manifests & surfaces:**
   - Claude Code: `plugins/agy/.claude-plugin/plugin.json`, slash commands in `commands/`, the `agy-rescue` agent, hooks in `hooks/hooks.json`. Marketplace: `.claude-plugin/marketplace.json` at the repo root.
   - Codex: `plugins/agy/.codex-plugin/plugin.json`, the `$agy` skill in `codex/skills/agy/`, hooks in `plugins/agy/hooks.json`. Marketplace: `.agents/plugins/marketplace.json`.
   - The host is detected at runtime from `CLAUDECODE` (set by Claude Code); `.codex-plugin/` always exists, so it cannot be used for detection.
   - Release scripts bump and check every manifest, including the nested `plugins/agy` ones the marketplaces install from.
2. **Execution Wrapper (`plugins/agy/scripts/`, `plugins/agy/skills/`):**
   - Dispatches one-shot or multi-turn prompt requests to `agy`, capturing output artifacts and providing session resumption.
   - `scripts/agy-companion.mjs` is the entry point only: usage text and the subcommand switch. Hooks and slash commands call it by this path, so it keeps its name.
   - `scripts/features/<feature>.mjs` holds one feature each (`task`, `review`, `handoff`, `jobs`, `setup`, `info`, `update`, `route`, `plan`, `team`); `features/shared.mjs` holds CLI plumbing used by several features (argument parsing, output, job creation, agy option validation).
   - `scripts/lib/` holds logic and adapters with no CLI concerns (agy process, claude adapter, git, state, rendering, hand-off loop, usage parsing, quota routing, split plans, team mode); tests import these directly.
   - A new subcommand gets its own `features/<name>.mjs` and one `case` in the entry switch; do not grow the entry file or `shared.mjs` with feature code.
   - agy is called with `--output-format json`; `lib/usage.mjs` unwraps the reply and records token usage on the job and in `usage.jsonl` in the state dir.
3. **Skills (one source, two hosts):**
   - `skills/` is shared and loaded by both hosts; edit shared guidance and the flag list (`agy-companion-reference`) there only.
   - `cc/skills/` is Claude-only (added through the Claude manifest's `skills`, which supplements the default scan); `codex/skills/` is Codex-only (the Codex manifest lists `./skills/` and `./codex/skills/` because its list replaces the default).
   - A skill name must be unique per host; `tests/skills-layout.test.mjs` enforces the layout.
4. **Antigravity (`cc`):** `plugins/cc-for-agy/.antigravity-plugin/plugin.json` (plugin name `cc`; marketplace `agent-bridge`), `hooks.json` and `mcp_config.json` at the plugin root, skills `ask`, `handoff`, `status`, `transfer`. agy loads no plugin commands.
5. **Packaging (`scripts/package-cc-for-agy.mjs`):**
   - `npm run package:cc-for-agy` writes `dist/cc-for-agy-<version>.zip` and the sha256 in `.agy-plugin/marketplace.json`. The zip is reproducible: a pure-JS writer (not the system `zip`, whose bytes differ between macOS and Linux) adds files in sorted order with mtime 1980-01-01 (or `SOURCE_DATE_EPOCH`), modes 0644/0755, no directory entries, no extra fields. Entries are stored (method 0, no compression), so the bytes do not depend on the Node/zlib version. The `zip-sha-match` CI job fails if ubuntu and macOS builds differ.
   - Release step: upload the zip to the GitHub release before removing the release worktree. If it is lost, rebuild from the tag with the same command; the sha256 matches the marketplace entry.
   - `scripts/release.sh <patch|minor|major>` runs from `main` or from a feature branch. On a branch it pushes the branch, merges its PR into `main` and then tags `main`. It stages every file the bump touches (`git add -A` on a clean tree), publishes the GitHub release, and restarts the Agent Usage server so it serves the released version (launchd relaunches it; the script waits for the new version on `127.0.0.1:43127`).
6. **Review & Stop-Time Gate:**
   - Integrates session-aware review gates to verify code changes generated by Antigravity prior to session termination.
7. **Team Mode (`features/team.mjs`, `lib/team-*.mjs`):**
   - `team start|status --id <id>` runs a foreground multi-worker scheduler (`team-runner.mjs`) over a claimable, dependency-ordered task list (`team-store.mjs`: `tasks.json`, `state.json`, `board.jsonl`, `mail/<worker>.jsonl`, all guarded by `withLock`).
   - **Runner owns git (`team-git.mjs`, `team-merge.mjs`):** each claimed task runs in its own git worktree (`team/<id>/<task>`). Workers edit only their `owned_files` and never run git; the runner commits task changes, checks `owned_files` boundaries, merges `done` tasks sequentially into `team/<id>/integration`, and runs `--test` after each merge. On a merge conflict, the runner starts the merge in the task worktree, gives the owner one fix turn to edit conflicted files, and commits—or aborts the merge and stops for human resolution if any conflict markers remain.
   - **Mailbox, budget & stall watch (`team-mail.mjs`, `team-budget.mjs`, `team-stall.mjs`, `team-adapters.mjs`):** delta mailbox with per-message (300 chars), per-task (5 sent), and blocking-wake (2 per task, 30s coalesce) caps; per-worker turn lock so wakes never overlap a running turn; token budget gate across turns (`usage.jsonl`); stall/grace timer; and `team-adapters.mjs` mapping `runClaudePrompt` (with `--strict-mcp-config --setting-sources ""` lean mode) and `runAgyTask`.

## Agent Usage

`apps/agent-usage/` owns the loopback HTTP server, browser assets, quota alerts, and model usage aggregation. `npm run dashboard` starts or reuses the listener. The server reads enabled providers on a shared configurable cadence and skips a CLI probe when all of its status-line windows are live. It publishes Claude and Gemini CLI samples as separate files in the existing shared quota cache and reads only metrics from enabled providers' local transcripts. Provider switches and alert state persist outside the repository. The server can process quota updates with the browser closed. Scheduled checks record fresh or stale evidence separately from provider-reported reset times.

The setup plan delegates launcher and LaunchAgent installation to the Agent Usage CLI and menu bar build. LaunchAgents are rendered with the current clone, home and label prefix. The server and menu bar start at login, and the reset agent checks persisted schedule times. The startup and install entrypoints inspect Git worktree metadata before starting or changing persistent state. The browser renders the shared provider path data directly, and the menu bar build embeds the same data for AppKit template rendering.

The companions use the same pure Auto-Route policy with fresh cached 5h/7d values. Its thresholds are configurable in Settings → Auto-Route: 5h Critical and Low, and 7d Critical and Weekly floor, set globally with optional per-provider overrides stored as `routeThresholds` in `settings.json`. Both plugin copies of `quota-route.mjs` read that file and must stay identical (TC-QAR-08). Split plans use the shared `split-plan.mjs` (plan building, proposal file, send loop with injected runners); `scripts/build-cc-for-agy.mjs` copies it with `agy.mjs`, `agy-models.mjs`, `process.mjs` and `usage.mjs` to `cc-for-agy`, and copies `cc-for-agy`'s `claude.mjs` back so each side can run both providers. Alert levels never change routing. Claude-side routing runs before agy discovery or job creation. The dashboard reads both directions from the shared cache and updates the shared `route-off` marker. The CLI probe reports Claude panel parsing failures as explicit row errors and logs changes to the failure reason.

Named profiles scope native samples, transcript reads, and alerts by provider and account. The account inventory reads each provider's CLI identity file first. For `agy` on macOS when Keychain holds the token, `account-identity.mjs` prefers the active email from `cli.log` (`applyAuthResult: email=...`) over `google_accounts.json`. When the default CLI home has no login, `account-identity.mjs` falls back to the desktop app's sign-in on macOS and Windows: Antigravity's `app_storage.json`, Claude's agent-session `.claude.json` matched by `lastKnownAccountUuid`, and VS Code's `state.vscdb` GitHub key for Copilot (read only when `node:sqlite` is available), and finally `google_accounts.json` for `agy`. Preserved `agy` accounts key on the CLI token, managed accounts dedupe to one row per identity, and dropped accounts clear their alert state. The Sign in button is hidden once a login is detected. Terminal sign-in creates private CLI homes under the state directory and a marker identifies homes Agent Usage can remove. Signed-in managed homes join the monitored profiles automatically. The inherited CLI environment feeds the shared Auto-Route cache. Quota and reset-to-100% alerts include the account login when present (`Provider (login)`).

The serialized refresh checks Codex credit status at reminder boundaries and saves delivery markers in the local alerts file. Claude Full reset expiry and manual used state are stored in Agent Usage settings by CLI account UUID. A fresh matching entry in the read-only Claude CLI status cache overrides the manual state. Both credits use the same 24-hour and 2-hour reminder planner. Recent transcript modification times report provider activity without parsing the logs. The loopback quota API supplies both clients with quota rows, active providers and account identities. Claude and Codex plan labels come from their existing local account metadata when recognized. The AppKit status item renders the title directly to an `NSImage` (`StatusTitleImage.swift`) rather than hosting SwiftUI inside `NSStatusItem` (which avoided an AppKit replicant CPU loop), using the quota thresholds and title-provider preferences from the snapshot. The SwiftUI popover uses the Foundation-only pace calculation. Older servers can omit title preferences and plan metadata.

The Claude Code and Antigravity plugin startup hooks check the saved provider switch through `agent-usage on-provider-start` before starting the server. Manual startup and scheduled checks use their own entry points.

The `/api/quota` route decisions carry `routeStatus` (Off, Allowed, Diverted). The dashboard and menu bar derive it themselves when an older server omits it. `GET /api/proc-stats` reads a single `ps` snapshot via `provider-processes.mjs` to report per-provider CPU, RAM, and process counts.

## Layers (Dev + QA pattern)

Standard: `dev-qa-pattern` (BE = logic and data with no UI; FE = what the user sees or touches). Tags are `[BE|FE-BL|UT|IT]`, test ids `[TC-<AREA>-NN]` and unique.

| Layer | Folder / file | Notes |
|---|---|---|
| BE core (pure rules) | `apps/agent-usage/quota.mjs`, `provider-quota.mjs`, `reset-credits.mjs`, `view-model.mjs`, `plugins/agy/scripts/lib/quota-route.mjs`, `menubar/QuotaPace.swift`, `StatusTitle.swift`, `UsageSnapshot.swift` | No DOM. `view-model.mjs` owns every dashboard rule (alerts, levels, route status, target, schedule time zone, settings deep-link parsing). |
| BE service / adapters | `apps/agent-usage/server.mjs`, `state.mjs`, `usage.mjs`, `live-quota.mjs`, `launch-agents.mjs`, `scripts/`, `plugins/*/scripts` | HTTP, files, launchd, CLIs. `launch-agents.mjs` spawns `launchctl` only through an injectable runner. |
| Strings | `apps/agent-usage/ui/strings.mjs` | One dictionary for all dashboard text: `text`, parameterised `format`, `levelLabels`, `routeLabels` and `text.domLabels` for `data-label` elements. Thai labels live only here; TC-AGU-111 fails on Thai or a missing `data-label` key elsewhere. |
| Design tokens | `apps/agent-usage/ui/styles.css` `:root` blocks | Colours and the `--text-*` type scale. No hex or `font-size` outside them. |
| FE presentation | `apps/agent-usage/ui/dashboard.mjs`, `index.html`, `menubar/UsagePanel.swift`, `AgentUsageBar.swift`, `StatusTitleImage.swift`, `DashboardLink.swift` | Renders the view-model; no rules. The menu bar Settings button opens `#settings` (or `#settings/<general\|notifications\|accounts\|auto-route>`). |
| QA | `tests/*.test.mjs` (node:test, BE/FE-UT/BL/IT), `tests/fixtures/agent-usage/` (scenario data and fixture server), `tests/pages/` (page object), `tests/tests-web/` (Playwright), `tests/architecture-guard.test.mjs` | `npm test`, `npx playwright test`. The guard fails on rogue hex, raw font sizes, rules or fixed time zones in the dashboard, untagged or duplicate test ids, and a test that spawns `launchctl`. |

## Model selection

Code and docs name a tier (`big`, `middle`, `small`) and an effort, never a model release. `plugins/agy/scripts/lib/agy-models.mjs` turns them into a model id when a job starts. Precedence:

1. `--model` given by the user
2. `AGY_MODEL_SMALL` / `_MEDIUM` / `_HIGH` / `_LARGE` (automatic selection only)
3. The model selected in the agy app (`~/.gemini/antigravity-cli/settings.json`)
4. Nothing resolved: one warning on stderr and no `--model`

- **Tier to model:** with an Orchestrator selected, `big` uses its planner and `middle`/`small` its executor. With a single model selected, every tier uses it and only the effort differs.
- **Job to tier:** `selectAgyModel` in `lib/agy.mjs` maps the job kind, `--deep` and prompt length to a tier.
- **Label to id:** the app's label is matched against `agy models`, ignoring version numbers. Ids already carry the effort, so `--effort` is not sent with them, and they are never built from parts.
- **Cache:** the model list is kept for 24 hours in `~/.local/state/agent-usage/agy-models.json`, shared with the Python resolver in `aodd-aisdlc` (`scripts/agy_model.py`). Both implement the same contract; change both.
- **Claude side:** aliases only (`opus`, `sonnet`, `haiku`).

What a vendor change requires:

| Change | Action |
|---|---|
| New or renamed model family (for example a "Krypton" planner and a "Cobalt" executor) | Select it in the agy app. No code change |
| Different id shape or version number | None |
| Selected model retired | Select another one; until then jobs run without `--model` |
| New model missing from the list | Delete the cache file, or wait up to 24 hours |
| The `Orchestrator` prefix, the `(Low/Medium/High/XHigh)` label suffix, the `agy models` output or the settings keys change | Update both resolvers and their tests |

## Domain Language

Technical and system terms across `plugins/agy/`, `plugins/cc-for-agy/`, and `apps/agent-usage/`:

- **Companion (`agy` plugin)** — `plugins/agy/scripts/agy-companion.mjs`, the runtime the slash commands and Codex skills call to drive the Antigravity (`agy`) CLI.
- **Companion (`cc` plugin)** — `plugins/cc-for-agy/scripts/claude-companion.mjs` delegates jobs to the local Claude Code CLI. `ask_claude` (`scripts/ask-claude-mcp.mjs`) exposes bounded delegation through MCP.
- **Job** — one delegated invocation (`agy` or `claude`) tracked in plugin state (`id`, status, `createdAt`/`updatedAt`, `logFile`); newest first, at most 50 kept.
- **Workspace root** — the git root (or cwd) a job belongs to; state is keyed by a slug + hash of its real path.
- **State dir** — `$CLAUDE_PLUGIN_DATA/state/<slug>-<hash>/` (fallback: the OS temp dir) holding `state.json` and `jobs/`.
- **Stop-review gate** — optional hook (`stop-review-gate-hook.mjs`, `config.stopReviewGate`) that runs a review before a session stops.
- **Session lifecycle hook** — `session-lifecycle-hook.mjs`, runs on SessionStart/SessionEnd and checks for plugin updates.
- **Host** — Claude Code or Codex; detected from `CLAUDECODE`. Both load the same `plugins/agy` tree through their own manifest. Antigravity loads `plugins/cc-for-agy` (`cc`).
- **Monitored provider** — A CLI whose configured accounts Agent Usage tracks when its Settings switch is on.
- **Named account** — A CLI configuration directory with a stable ID for quota observations and alerts. A manual list replaces the implicit account for that provider.
- **Managed account** — A signed-in CLI home created by Agent Usage under its state directory and monitored automatically.
- **Active provider** — An enabled CLI or desktop app (Claude Code, Antigravity) with a transcript write in the past two minutes.
- **Reset credit** — A Claude Code or Codex account entitlement to reset eligible rate-limit windows. Claude Full reset expiry is entered per CLI account (stored by CLI account UUID in Agent Usage settings). Unused credits with an expiry can trigger two reminders (24h and 2h).
- **Hand-off** — a test-gated delegation (`handoff`): the delegated CLI implements, the companion runs the test command, sends fix-ups, and checks test files were not edited.
- **Usage ledger** — `usage.jsonl` in the workspace state dir records token counts for finished/completed jobs and quota diversions with their reason (used by both `agy` and `cc-for-agy` plugins).
- **Auto-Route** — a cache-only decision before delegation. In `plugins/agy`, it checks the destination's fresh 5h quota first, then 7d, against routing thresholds (default Critical 30%, Low 60%, weekly floor 10%; set in Agent Usage Settings → Auto-Route, optionally per provider) that are independent of the Agent Usage alert settings: recommend the other side when 5h <= Critical, or 7d <= weekly floor, or 7d <= Critical while 5h < Low; the other side needs 5h above Low. It is advisory: the companion prints the recommendation with the deciding window, numbers and a hand-off brief (the first open task of the workspace's AODD progress file), the agent asks the user, and `--route off` proceeds and is recorded in the usage ledger as an override. In `plugins/cc-for-agy`, Auto-Route uses the same shared-cache policy to divert a critical destination only when the other provider has confirmed headroom in both quota windows; both `claude-companion.mjs` and the `ask_claude` MCP tool support an explicit `off` override. Agent Usage displays both directions.
- **Job sizing** — before delegating, the agent estimates a job as `--sessions` (one session ≈ `--cost` %, default 5) or uses the user's number, and `route --sessions` checks it against both providers' fresh 5h and 7d headroom, minus the load already running on each side (agy tasks and Claude split tasks, from both plugins): `stay`, `alternate`, `split` or `none`.
- **Split plan** — a proposal file of tasks (`plan`), each `{text, sessions, provider, dependsOn}`. Tasks come from a task list or from one job spread over `--parts`. They are assigned in order, each spending quota for the next; an unpinned task prefers `--from` and falls back to the other side, a task with `provider` set is pinned. Both plugins keep plan files in one folder per workspace under the Agent Usage state dir (`plans/<slug>-<hash>/`). Nothing is sent until the user confirms (`--confirm`); the user may edit the file first.
- **Source side (`--from`)** — the provider a split plan or job check tries first. Either host can create and send a plan: Claude Code/Codex through `agy-companion.mjs` (default `agy`), agy through `claude-companion.mjs` (default `claude`). Each task runs on its own provider, claude through `claude -p` (60-minute limit), agy through `agy`, as a tracked job that `status` lists and that reserves its load while running, and is re-checked against quota right before it is sent. `--parallel <n>` runs up to n tasks at once; `dependsOn` orders the rest.
- **LaunchAgent** — a per-user macOS login service for the dashboard server, menu bar app or reset checker. Setup generates its paths from the current clone and home.
- **Reset check** — a scheduled snapshot read based on a projected five-hour interval. A provider-reported reset is separate from the check time.

## Testing & Invariants

- CLI binary detection must check `command -v agy` before attempting invocation.
- Subprocess exit codes must be captured and parsed; nonzero exits must output formatted stderr diagnostics.
- Hand-off is judged only by the repository's test command, run by the companion, never by agy's own claim; edited `--tests` files fail the run.
- Screenshots and documents produced by agy are checked by the host model (Claude reads the images); agy's own description of a page is not trusted.
- Architecture guard (`tests/architecture-guard.test.mjs`) enforces: no hex colors outside `:root` in `ui/styles.css`, no raw `font-size` outside `--text-*` tokens, no quota rules or fixed `Asia/Bangkok`/`ICT` timezones in `ui/dashboard.mjs`, all visible text and `data-label` strings in `ui/strings.mjs`, byte-identical `routeThresholdProblem` between browser (`ui/route-thresholds.mjs`) and plugin (`quota-route.mjs`), `[TC/TS-...][BE|FE-BL|UT|IT]` unique test IDs, single `launchctl` spawn site in `launch-agents.mjs`, and `route --sessions` sizing instructions in every delegating skill/agent.
- Skill layout test (`tests/skills-layout.test.mjs`) enforces unique per-host skill resolution across shared, Claude-only, and Codex-only directories.
- Run commands: `npm test`, `npm run check`, `npm run test:web`, and `npm run release:check` (see [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md#test-locations-and-run-commands)).

## Decisions & ADRs

No standalone `docs/adr/` directory is maintained in this repo; settled architectural decisions live in this section:

- **Bridge, not engine:** Keep heavy work in `agy` and `claude` CLIs; start new plugin capabilities as `.md` command/skill + prompt and add companion JS only when state, test gates, or usage tracking require it.
- **Single `plugins/agy` tree across Claude Code and Codex:** Host detection uses `CLAUDECODE` at runtime, while skills are partitioned into `skills/` (shared), `cc/skills/` (Claude-only), and `codex/skills/` (Codex-only) to respect each host's manifest semantics.
- **Pure-JS reproducible zip packaging (`scripts/package-cc-for-agy.mjs`):** Uses stored (uncompressed) entries with deterministic timestamps and permissions so Ubuntu and macOS CI produce identical SHA-256 checksums for `.agy-plugin/marketplace.json`.
- **Direct `NSImage` status title rendering (`StatusTitleImage.swift`):** Renders the macOS menu bar title directly to an `NSImage` rather than hosting SwiftUI inside `NSStatusItem`, avoiding an AppKit replicant CPU loop.
- **Single shared routing & split-plan core:** `quota-route.mjs` (mirrored in `ui/route-thresholds.mjs`) and `split-plan.mjs` are synced between `plugins/agy` and `plugins/cc-for-agy` by `scripts/build-cc-for-agy.mjs`, keeping Auto-Route and sizing behavior identical across both directions and the dashboard.
- **Models come from the app selection, not a registry:** a list of model names in the repo would go stale with every release, so `agy-models.mjs` reads the user's current choice. `tests/agy-models.test.mjs` uses invented family names to keep it that way.
- **Runner-owned git in Team Mode:** Workers edit only their `owned_files` inside per-task worktrees and never invoke `git`; the runner (`team-runner.mjs` / `team-git.mjs` / `team-merge.mjs`) handles commits, boundary checks, sequential merges, and `--test` verification.
