# Product

> Companion docs: [README.md](README.md) · [DESIGN.md](DESIGN.md) · [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

One plugin that packages the Antigravity `agy` companion for both Claude Code and OpenAI Codex CLI, plus a companion plugin (`cc`) inside Antigravity for calling Claude Code CLI. It provides manifests for each host, commands and skills, hooks, and local companions that drive the underlying CLIs.

## Users and interface

The users are developers running Claude Code, OpenAI Codex CLI, or Antigravity (`agy`) with the companion CLIs installed and authenticated. The interface is the plugin's commands (`/agy:*`, `$agy`), Antigravity skills (`ask`, `handoff`, `status`, `transfer`) and MCP tool (`ask_claude`), hooks, and status messages. Agent Usage is a local web dashboard and macOS menu bar companion that can run alongside the CLIs.

## Capabilities

- Delegation: one-shot tasks, rescue, background jobs, resume, `--tier` model levels, test-gated hand-offs, session transfer to agy (and from agy to Claude Code via `cc`).
- Quota Auto-Route: divert critical delegations to a provider with fresh headroom and record the decision.
- Sized delegation: before sending, check a job's estimated size against Claude and agy usage; when it does not fit on one side, propose a split plan of any number of tasks (agent estimate, the user's numbers, or a plan the user edits), then send each confirmed task to Claude or agy. Either Claude Code/Codex or agy can be the sender.
- Team mode (`team start|status`): foreground multi-worker execution over a dependency-ordered claimable task list with isolated per-task git worktrees (where the runner owns git commits and merges), a capped delta mailbox, `owned_files` + test-command merge queue, token budget, and stall watch.
- Review: review and adversarial review of the current diff, `--deep`, and an optional stop-time review gate.
- Web and media through agy: image generation, cited web research, page scraping, screenshot-based design review, document-to-Markdown.
- Git-clone installs update themselves at session start when the clone has no local changes (`AGENT_BRIDGE_AUTO_UPDATE=0` turns it off); `/agy:update` checks and pulls by hand.
- On macOS, users can install and start Agent Usage from the clone with the setup command and remove the installed app and login services with the uninstall command.
- Measurement uses per-job token counts and a `usage.jsonl` ledger. Agent Usage displays quota and model usage by account (including Keychain-backed `agy` identity detection and deduplicated managed accounts) and reminds users before Claude Code Full reset and Codex reset credits expire, including the account login in quota and reset-to-100% alerts. The dashboard detects local sign-ins and can open Terminal to sign in to additional accounts. The macOS menu bar shows active providers and their remaining quota alongside routes and credit expiry.

Out of scope by decision: audio/video transcription (the `watch` plugin covers it), multi-round research engines, browser recording, cloud-specific debugging.

## Product terms

- **Host**: Claude Code, OpenAI Codex CLI, or Antigravity (`agy`). Claude Code and Codex load the shared `plugins/agy` tree through their own manifests; Antigravity loads `plugins/cc-for-agy` (`cc`).
- **Monitored provider**: A CLI whose configured accounts Agent Usage tracks when its Settings switch is on.
- **Active provider**: An enabled CLI or desktop app (Claude Code, Antigravity) with a transcript write in the past two minutes.
- **Managed account**: A signed-in CLI home created by Agent Usage under its state directory and monitored automatically.
- **Reset credit**: A Claude Code or Codex account entitlement to reset eligible rate-limit windows. Claude Full reset expiry is entered per CLI account; unused credits with an expiry can trigger two reminders (24h and 2h).
- **Hand-off**: A test-gated delegation (`handoff`) where the delegated CLI implements, the companion runs the test command, sends fix-ups, and checks that test files were not edited.
- **Auto-Route**: Advisory pre-delegation quota routing check across Claude and agy using the shared quota cache; `--route off` overrides the advice and records the override in the usage ledger.
- **Job sizing**: Pre-delegation size estimate (`--sessions`, one session ≈ `--cost` %, default 5) checked via `route --sessions` against both providers' fresh 5h and 7d headroom minus running load, returning `stay`, `alternate`, `split`, or `none`.
- **Split plan**: A confirmable task proposal (`plan`) generated from a task list or one job spread over `--parts`; unpinned tasks prefer the source side and fall back to the other provider, while pinned tasks stay on their chosen `provider`. Nothing is sent until confirmed (`--confirm`), and the user may edit the proposal file first.
- **Source side (`--from`)**: The provider a split plan or job check tries first. Either host can create and send a plan (Claude Code/Codex via `agy-companion.mjs`, default `agy`; agy via `claude-companion.mjs`, default `claude`).
- **Usage ledger**: Per-workspace `usage.jsonl` recording token counts for completed jobs and quota diversions with their reason.
- **LaunchAgent**: A per-user macOS login service installed by setup for the dashboard server, menu bar app, or scheduled reset checker.

## Delivery

`npm test` runs the Node test suite, `npm run check` validates JavaScript syntax and that every manifest carries the package version, and `npm run build` combines those checks with `npm pack --dry-run`. `make start` runs the safe preview gate. Releases go through a release pull request, then a tag and GitHub release. Runtime review requires a separate test Claude Code profile.
