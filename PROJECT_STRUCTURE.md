# Project Structure

> Companion docs: [README.md](README.md) · [PRODUCT.md](PRODUCT.md) · [DESIGN.md](DESIGN.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

## Folder Tree

```text
agent-bridge/
├── README.md, PRODUCT.md, DESIGN.md, PROJECT_STRUCTURE.md, ARCHITECTURE.md
├── AGENTS.md, CLAUDE.md, CHANGELOG.md, SECURITY.md, THIRD-PARTY-NOTICES.md
├── Makefile, package.json, playwright.config.mjs, cliff.toml, version.json
├── .claude-plugin/                  # Claude Code marketplace & plugin root manifests
├── .agents/plugins/                 # Codex marketplace manifest
├── .agy-plugin/                     # Antigravity marketplace manifest (dist zip + sha256)
├── plugins/
│   ├── agy/                         # Shared Claude Code + Codex companion plugin
│   │   ├── .claude-plugin/          # Claude Code plugin.json ("skills": "./cc/skills/")
│   │   ├── .codex-plugin/           # Codex plugin.json ("skills": ["./skills/", "./codex/skills/"])
│   │   ├── agents/                  # Claude subagents (agy-rescue.md)
│   │   ├── commands/                # Claude slash commands (/agy:*)
│   │   ├── hooks/hooks.json         # Claude hooks (SessionStart / SessionEnd / Stop)
│   │   ├── hooks.json               # Codex hooks (SessionStart / Stop)
│   │   ├── prompts/                 # Prompt templates (review, adversarial-review, handoff, stop-review-gate)
│   │   ├── scripts/
│   │   │   ├── agy-companion.mjs    # CLI entry point (usage + subcommand switch)
│   │   │   ├── features/            # One module per subcommand + shared.mjs
│   │   │   └── lib/                 # Pure logic & adapters (no CLI concerns); agy-models.mjs = tier -> model id
│   │   ├── skills/                  # Shared skills (both hosts)
│   │   ├── cc/skills/               # Claude-only skills
│   │   └── codex/skills/            # Codex-only skills ($agy, agy-cli-runtime)
│   └── cc-for-agy/                  # Antigravity-native `cc` plugin (calls Claude Code CLI)
│       ├── .antigravity-plugin/     # Antigravity plugin.json
│       ├── hooks.json, mcp_config.json, rules/AGENTS.md
│       ├── scripts/                 # claude-companion.mjs, ask-claude-mcp.mjs, quota-hook.mjs, lib/
│       └── skills/                  # ask, handoff, status, transfer
├── apps/
│   ├── agent-bridge/                # `agent-bridge` CLI (pr-feedback, quota, proc-stats)
│   └── agent-usage/                 # Local quota dashboard, alerts, launchd services & macOS menu bar
│       ├── *.mjs, claude-usage.py   # Server, view-model, quota/account state, CLI, launch-agents
│       ├── ui/                      # Browser dashboard (index.html, dashboard.mjs, strings.mjs, styles.css)
│       └── menubar/                 # Swift/AppKit macOS menu bar app (AgentUsageBar.swift, build.sh)
├── scripts/                         # Repo tooling: check, test, install, build-cc-for-agy, package, release
├── docs/                            # Supplementary reference notes (docs/README.md)
├── dist/                            # Packaged cc-for-agy-<version>.zip release artifacts
└── tests/                           # Node unit/integration tests, fixtures, Playwright page objects & specs
```

## Module Inventory

| Module | Path | Responsibility |
|---|---|---|
| Agy Companion Plugin | [`plugins/agy/`](plugins/agy/) | Single plugin tree serving Claude Code (`/agy:*`) and OpenAI Codex CLI (`$agy`) via `agy-companion.mjs`, `features/`, `lib/`, hooks, prompts, and host-scoped skills |
| Claude-for-Agy Plugin | [`plugins/cc-for-agy/`](plugins/cc-for-agy/) | Antigravity-native `cc` plugin providing `ask_claude` MCP, `claude-companion.mjs`, quota hook, and `ask`/`handoff`/`status`/`transfer` skills |
| Agent Usage App | [`apps/agent-usage/`](apps/agent-usage/) | Loopback HTTP server (`127.0.0.1:43127`), account/quota aggregation, reset-credit alerts, browser UI (`ui/`), and Swift macOS menu bar app (`menubar/`) |
| Agent Bridge CLI | [`apps/agent-bridge/`](apps/agent-bridge/) | Standalone `agent-bridge` binary exposing `pr-feedback`, `quota`, and `proc-stats` subcommands |
| Repo Tooling | [`scripts/`](scripts/) | Syntax/version checks (`check.mjs`, `check-version.mjs`), test runner (`test.mjs`), interactive installer (`install.mjs`), shared lib sync (`build-cc-for-agy.mjs`), reproducible zip packager (`package-cc-for-agy.mjs`), and release automation (`release.sh`) |
| Test Suite | [`tests/`](tests/) | `node:test` unit/integration/guard suites (`tests/*.test.mjs`), Swift/CLI fixtures (`tests/fixtures/`), Playwright page objects (`tests/pages/`), and browser UI tests (`tests/tests-web/`) |

## Role to path

| Role | Path(s) | Notes |
|---|---|---|
| UI | `apps/agent-usage/ui/index.html`, `apps/agent-usage/ui/dashboard.mjs`, `apps/agent-usage/menubar/*.swift` | Browser dashboard + SwiftUI/AppKit menu bar presentation (no business rules) |
| Strings & Design Tokens | `apps/agent-usage/ui/strings.mjs`, `apps/agent-usage/ui/styles.css` | Single string dictionary (`strings.mjs`) and `:root` color/`--text-*` CSS tokens (`styles.css`) |
| Feature | `plugins/agy/scripts/features/*.mjs`, `plugins/cc-for-agy/scripts/split-commands.mjs` | One file per companion subcommand; `shared.mjs` holds CLI plumbing only |
| Logic | `plugins/agy/scripts/lib/*.mjs`, `plugins/cc-for-agy/scripts/lib/*.mjs`, `apps/agent-usage/quota.mjs`, `provider-quota.mjs`, `reset-credits.mjs`, `view-model.mjs`, `apps/agent-usage/menubar/QuotaPace.swift`, `StatusTitle.swift`, `UsageSnapshot.swift` | Pure domain logic and rules; no DOM or CLI plumbing |
| Integration | `apps/agent-usage/server.mjs`, `state.mjs`, `usage.mjs`, `live-quota.mjs`, `launch-agents.mjs`, `claude-usage.py`, `apps/agent-bridge/*.mjs`, `plugins/agy/scripts/lib/{agy,claude,git,process}.mjs`, `plugins/cc-for-agy/scripts/{ask-claude-mcp,claude-companion,quota-hook}.mjs` | HTTP server, filesystem state, `launchctl`, Python/CLI probes, subprocess runners |
| Config / Manifests | `.claude-plugin/*.json`, `.agents/plugins/marketplace.json`, `.agy-plugin/marketplace.json`, `plugins/agy/.claude-plugin/plugin.json`, `plugins/agy/.codex-plugin/plugin.json`, `plugins/cc-for-agy/.antigravity-plugin/plugin.json`, `version.json`, `package.json` | Package, marketplace, and plugin manifests synchronized by `scripts/set-release-version.mjs` and checked by `scripts/check-version.mjs` |
| Data / Fixtures | `tests/fixtures/` | Fixture HTTP server, quota/panel samples, Swift test harness mains |
| Tests | `tests/*.test.mjs`, `tests/tests-web/*.spec.mjs`, `tests/pages/*.mjs` | All tests sit outside source under `tests/` |

## Structure deviations

- §1 one dir = one role (MUST) — `plugins/agy/` and `plugins/cc-for-agy/` follow the Claude Code, Codex, and Antigravity plugin layouts (commands, agents, hooks, prompts, scripts, skills, rules) mandated by the host plugin systems, not the generic role layout — revisit only if the plugin spec changes.

## Entry points

| Surface | Entry point | Command / Purpose |
|---|---|---|
| `agy` companion CLI | [`plugins/agy/scripts/agy-companion.mjs`](plugins/agy/scripts/agy-companion.mjs) | Usage output and subcommand dispatch (`task`, `review`, `handoff`, `jobs`, `setup`, `info`, `update`, `route`, `plan`, `team`) |
| `agy` hooks | [`plugins/agy/scripts/session-lifecycle-hook.mjs`](plugins/agy/scripts/session-lifecycle-hook.mjs), [`plugins/agy/scripts/stop-review-gate-hook.mjs`](plugins/agy/scripts/stop-review-gate-hook.mjs) | SessionStart/SessionEnd auto-update check and Stop-time review gate |
| `cc` companion CLI & MCP | [`plugins/cc-for-agy/scripts/claude-companion.mjs`](plugins/cc-for-agy/scripts/claude-companion.mjs), [`plugins/cc-for-agy/scripts/ask-claude-mcp.mjs`](plugins/cc-for-agy/scripts/ask-claude-mcp.mjs), [`plugins/cc-for-agy/scripts/quota-hook.mjs`](plugins/cc-for-agy/scripts/quota-hook.mjs) | Antigravity → Claude Code delegation, MCP `ask_claude` tool, and startup quota/server hook |
| `agent-bridge` binary | [`apps/agent-bridge/cli.mjs`](apps/agent-bridge/cli.mjs) | `pr-feedback`, `quota`, and `proc-stats` CLI utilities |
| `agent-usage` server & CLI | [`apps/agent-usage/cli.mjs`](apps/agent-usage/cli.mjs), [`apps/agent-usage/server.mjs`](apps/agent-usage/server.mjs) | Loopback dashboard server (`npm run dashboard`), launcher install, schedule/reset checks, uninstall |
| Agent Usage web UI | [`apps/agent-usage/ui/index.html`](apps/agent-usage/ui/index.html), [`apps/agent-usage/ui/dashboard.mjs`](apps/agent-usage/ui/dashboard.mjs) | Local browser dashboard served on `http://127.0.0.1:43127` |
| Agent Usage macOS menu bar | [`apps/agent-usage/menubar/AgentUsageBar.swift`](apps/agent-usage/menubar/AgentUsageBar.swift) | Built via `npm run menubar:build` / `apps/agent-usage/menubar/build.sh` |
| Repo installer & release | [`scripts/install.mjs`](scripts/install.mjs), [`scripts/release.sh`](scripts/release.sh) | `npm run setup`, `npm run release` |

## Test locations and run commands

- **Unit, integration & architecture guard tests (`tests/*.test.mjs`):**
  ```bash
  npm test            # runs node scripts/test.mjs across all tests/*.test.mjs
  ```
- **Syntax and manifest version checks:**
  ```bash
  npm run check       # runs node scripts/check.mjs (--check on shipped .mjs + scripts/check-version.mjs)
  ```
- **Playwright web UI tests (`tests/tests-web/*.spec.mjs`, using `tests/pages/` and `tests/fixtures/agent-usage/`):**
  ```bash
  npm run test:web    # runs playwright test
  ```
- **Full preview / release gate:**
  ```bash
  npm run build       # or npm start / make start / npm run release:check (check + test + npm pack --dry-run)
  ```
