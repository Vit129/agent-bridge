# agent-bridge — Context

Domain terms as used in `plugins/agy/scripts/`.

- **Companion** — `agy-companion.mjs`, the runtime the slash commands call to drive the Antigravity (`agy`) CLI.
- **Job** — one agy invocation tracked in plugin state (`id`, status, `createdAt`/`updatedAt`, `logFile`); newest first, at most 50 kept.
- **Workspace root** — the git root (or cwd) a job belongs to; state is keyed by a slug + hash of its real path.
- **State dir** — `$CLAUDE_PLUGIN_DATA/state/<slug>-<hash>/` (fallback: the OS temp dir) holding `state.json` and `jobs/`.
- **Stop-review gate** — optional hook (`stop-review-gate-hook.mjs`, `config.stopReviewGate`) that runs a review before a session stops.
- **Session lifecycle hook** — `session-lifecycle-hook.mjs`, runs on SessionStart/SessionEnd and checks for plugin updates.
- **Host** — Claude Code or Codex; detected from `CLAUDECODE`. Both load the same `plugins/agy` tree through their own manifest.
- **Monitored provider** — A CLI whose configured accounts Agent Usage tracks when its Settings switch is on.
- **Named account** — A CLI configuration directory with a stable ID for quota observations and alerts. A manual list replaces the implicit account for that provider.
- **Managed account** — A signed-in CLI home created by Agent Usage under its state directory and monitored automatically.
- **Active provider** — An enabled CLI or desktop app (Claude Code, Antigravity) with a transcript write in the past two minutes.
- **Reset credit** — A Claude Code or Codex account entitlement to reset eligible rate-limit windows. Claude Full reset expiry is entered per CLI account. Unused credits with an expiry can trigger two reminders.
- **Hand-off** — a test-gated delegation (`handoff`): agy implements, the companion runs the test command, sends fix-ups, and checks test files were not edited.
- **Usage ledger** — `usage.jsonl` in the state dir records token counts for finished jobs and quota diversions with their reason.
- **Auto-Route** — a cache-only decision before delegation. It checks the destination's fresh 5h quota first, then 7d, against routing thresholds (default Critical 30%, Low 60%, weekly floor 10%; set in Agent Usage Settings → Auto-Route, optionally per provider) that are independent of the Agent Usage alert settings: recommend the other side when 5h <= Critical, or 7d <= weekly floor, or 7d <= Critical while 5h < Low; the other side needs 5h above Low. It is advisory: the companion prints the recommendation with the deciding window, numbers and a hand-off brief (first open task of the workspace's AODD progress file), the agent asks the user, and `--route off` proceeds and is recorded in the usage ledger as an override. `--route off` bypasses the decision. Agent Usage displays both directions.

- **Job sizing** — before delegating, the agent estimates a job as `--sessions` (one session ≈ `--cost` %, default 5) or uses the user's number, and `route --sessions` checks it against both providers' fresh 5h and 7d headroom, minus the load already running on each side (agy tasks and Claude split tasks, from both plugins): `stay`, `alternate`, `split` or `none`.
- **Split plan** — a proposal file of tasks (`plan`), each `{text, sessions, provider, dependsOn}`. Tasks come from a task list or from one job spread over `--parts`. They are assigned in order, each spending quota for the next; an unpinned task prefers `--from` and falls back to the other side, a task with `provider` set is pinned. Both plugins keep plan files in one folder per workspace under the Agent Usage state dir (`plans/<slug>-<hash>/`). Nothing is sent until the user confirms (`--confirm`); the user may edit the file first.
- **Source side (`--from`)** — the provider a split plan or job check tries first. Either host can create and send a plan: Claude Code/Codex through `agy-companion.mjs` (default `agy`), agy through `claude-companion.mjs` (default `claude`). Each task runs on its own provider, claude through `claude -p` (60-minute limit), agy through `agy`, as a tracked job that `status` lists and that reserves its load while running, and is re-checked against quota right before it is sent. `--parallel <n>` runs up to n tasks at once; `dependsOn` orders the rest.

- **LaunchAgent** — a per-user macOS login service for the dashboard server, menu bar app or reset checker. Setup generates its paths from the current clone and home.
- **Reset check** — a scheduled snapshot read based on a projected five-hour interval. A provider-reported reset is separate from the check time.
