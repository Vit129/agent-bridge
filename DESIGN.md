# Design

> Companion docs: [README.md](README.md) · [PRODUCT.md](PRODUCT.md) · [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

## Real Entry Points

- **Agent Usage web dashboard:** [`apps/agent-usage/ui/index.html`](apps/agent-usage/ui/index.html) and [`apps/agent-usage/ui/dashboard.mjs`](apps/agent-usage/ui/dashboard.mjs) (served on `127.0.0.1:43127` via [`apps/agent-usage/cli.mjs`](apps/agent-usage/cli.mjs) / `npm run dashboard`)
- **Agent Usage macOS menu bar:** [`apps/agent-usage/menubar/AgentUsageBar.swift`](apps/agent-usage/menubar/AgentUsageBar.swift) with [`apps/agent-usage/menubar/UsagePanel.swift`](apps/agent-usage/menubar/UsagePanel.swift) and [`apps/agent-usage/menubar/StatusTitleImage.swift`](apps/agent-usage/menubar/StatusTitleImage.swift)
- **CLI & plugin command surfaces:** [`plugins/agy/commands/`](plugins/agy/commands/) (Claude Code `/agy:*`), [`plugins/agy/codex/skills/agy/`](plugins/agy/codex/skills/agy/) (Codex `$agy`), and [`plugins/cc-for-agy/skills/`](plugins/cc-for-agy/skills/) (Antigravity `cc` skills + `ask_claude` MCP)

## Interaction model

The product is a plugin for two hosts, Claude Code and OpenAI Codex CLI (plus the `cc` counterpart plugin inside Antigravity), with an optional local Agent Usage dashboard and macOS menu bar companion. The design surface is the command vocabulary (`/agy:*` in Claude Code, `$agy ...` in Codex, `cc` skills and `ask_claude` in Antigravity), prompts, status output, lifecycle behavior, and the Agent Usage dashboard and menu bar UI.

## Principles

- Keep the plugin interface explicit about foreground and background execution.
- Keep status and result retrieval available through documented commands; `/agy:status` also shows each job's token usage.
- Return short replies to the host and write long output (research notes, transcripts of agy output, screenshots, images) to files under `docs/agy/` or the state dir, naming the path.
- Let the host verify agy's work: tests for hand-offs, cited pages for research, the images themselves for design reviews.
- Let the user choose models in the agy app; commands ask for a tier and effort, and an explicit `--model` always wins. Warn when no model can be resolved instead of guessing one ([ARCHITECTURE.md](ARCHITECTURE.md#model-selection)).
- Make update checks read-only unless the user explicitly requests a pull (`/agy:update --pull`, `$agy update --pull`).
- Keep runtime review isolated in a separate test Claude Code profile.
- In team mode, keep git ownership in the runner: workers edit only their `owned_files` in their task worktree and never run git; on merge conflicts, workers get one fix turn on conflicted files and any remaining conflict markers abort the merge for human resolution.

## Dashboard & Settings UI

Agent Usage shows quota remaining and reset times for each provider, estimated session capacity, and model totals for 7 or 30 days. Colors and labels distinguish threshold severity and unavailable or stale values. The Claude row shows its probe error reason when a quota read fails. Plan usage lists the allowed or diverted decision and reason for each delegation direction.

Quota rows show the CLI account identity under the provider, and quota and reset-to-100% alerts include the account login when known. Settings uses a left navigation rail and turns it into tabs on narrow screens:

- **General:** controls refresh, monitored providers, and menu bar title visibility; a provider with monitoring off has its title checkbox disabled.
- **Advanced:** holds the session cost and target.
- **Notifications:** holds alert toggles, thresholds, and the Claude Full reset expiry and Used it action. An empty expiry shows a prompt with a link to the provider usage page.
- **Accounts:** shows one row per provider with the detected identity, a Sign in button only while no login is detected, and Terminal sign-in. Its Advanced section holds additional accounts and manual configuration folders. Removing a managed account prompts before deleting its files.
- **Auto-Route:** shows both directions and its own 5h limit (Critical, Low) and 7d limit (Critical, Weekly floor) fields, globally and per provider. Those values are independent of the notification thresholds.

## macOS Menu Bar UI

The macOS status item renders its title to an `NSImage` (`StatusTitleImage`) and gives each selected active provider two lines. A tinted vector mark or two-letter monogram and the five-hour session go on the first line, and the weekly or monthly window goes on the second. Known resets show a local 24-hour time and include the date for other days. Below Warning, the percentage text is orange. Below Critical, it is red. There is no background pill. At or above Warning, it uses the default label color. When the title reaches 360 points, the windows reduce to percentages before the least recently active providers are hidden. At idle the title shows the selected provider with the lowest known quota. The tooltip lists every monitored window and its full reset time.

The popover opens on Overview, with a tab for each monitored provider only (a selected provider that gets switched off returns to Overview), with an account heading, update age and provider-colored bars for each quota window. Provider tabs add the reset time, reserve, a linear exhaustion estimate and weekly capacity based on the dashboard's configured session cost. Session windows left count five-hour intervals, including a partial interval. Green and red ticks mark the expected remaining quota at an even pace. Auto-Route, reset credits and the dashboard, refresh and quit actions stay at the bottom. When the server is unavailable, the item shows a dash and offers to start it.

## UI & Surface Terms

- **Monitored provider**: A CLI whose configured accounts Agent Usage tracks when its Settings → General switch is on (disabled providers have no popover tab and their menu bar title checkbox is disabled).
- **Named account**: A CLI configuration directory with a stable ID for quota observations and alerts configured in Settings → Accounts → Advanced; a populated manual list replaces the implicit account for that provider.
- **Managed account**: A signed-in CLI home created by Agent Usage under its state directory via Terminal sign-in and monitored automatically; removing it prompts before deleting files.
- **Active provider**: An enabled CLI or desktop app (Claude Code, Antigravity) with a transcript write in the past two minutes, rendered in the menu bar status title.
- **Reset credit**: A Claude Code or Codex account entitlement to reset eligible rate-limit windows; displayed in the popover footer and managed in Settings → Notifications (with Claude Full reset expiry, Used it action, and empty-expiry usage link).
- **Reset check**: A scheduled snapshot read based on a projected five-hour interval; displayed separately from provider-reported reset times.
- **Auto-Route (UI)**: Settings → Auto-Route fields (5h Critical/Low, 7d Critical/Weekly floor, globally and per provider, independent of notification thresholds) and the Plan usage table showing allowed or diverted decisions and reasons for both directions.
