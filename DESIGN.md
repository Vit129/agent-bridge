---
version: alpha
name: Agent Usage & Bridge Design
description: Design system tokens for the Agent Usage web dashboard and interaction guidelines for the agent-bridge plugins and macOS menu bar companion.
omitted:
  - spacing
  - motion
colors:
  light:
    bg: "#f4f5f1"
    surface: "#fbfcf8"
    inset: "#eef3ec"
    ink: "#182b28"
    muted: "#4f625d"
    line: "#d6dfd6"
    accent: "#176652"
    accent-bg: "#e2efe5"
    mast: "#18352e"
    mast-ink: "#f4fbf5"
    mast-muted: "#c6dacf"
    mast-line: "#486359"
    done: "#256144"
    claude: "#853f27"
    claude-bg: "#f2e4db"
    agy: "#2b527e"
    agy-bg: "#e3ecf8"
    track: "#e3eae3"
    claude-meter: "#a35c3e"
    agy-meter: "#337866"
    mark-bg: "#cbead7"
    mark-ink: "#234d40"
    watch: "#684908"
    watch-bg: "#f8ebbb"
    watch-bar: "#a87409"
    low: "#843b12"
    low-bg: "#f9e3d2"
    low-bar: "#be5422"
    critical: "#90372e"
    critical-bg: "#f8e3df"
    critical-bar: "#ba483c"
    healthy-bar: "#317b65"
  dark:
    bg: "#0b0b0d"
    surface: "#17171a"
    inset: "#202024"
    ink: "#f1f1f4"
    muted: "#b7b7c0"
    line: "#36363c"
    accent: "#93d5b5"
    accent-bg: "#26292a"
    mast: "#08080a"
    mast-ink: "#f4fbf5"
    mast-muted: "#c6dacf"
    mast-line: "#34343a"
    done: "#b0dfb7"
    claude: "#efba9d"
    claude-bg: "#4a362d"
    agy: "#bed7f4"
    agy-bg: "#2a4258"
    track: "#2c2c31"
    claude-meter: "#db9c7b"
    agy-meter: "#83c9a9"
    mark-bg: "#cbead7"
    mark-ink: "#234d40"
    watch: "#f5d98b"
    watch-bg: "#493e23"
    watch-bar: "#e1bc56"
    low: "#ffc2a4"
    low-bg: "#503626"
    low-bar: "#ef955e"
    critical: "#ffc2bb"
    critical-bg: "#52312d"
    critical-bar: "#e8796f"
    healthy-bar: "#81c7a7"
typography:
  nano:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 10px
  micro:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 11px
  caption:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 12px
  body:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 13px
  label:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 14px
  md:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1.5
  subtitle:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 16px
  brand:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 17px
    fontWeight: 700
  stat:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 19px
    lineHeight: 1
  title:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 20px
    lineHeight: 1.2
  heading:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 21px
  heading-lg:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 23px
  display:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: 26px
    fontWeight: 650
    lineHeight: 1
  mono:
    fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
    fontSize: 12px
rounded:
  rail: 4px
  badge: 5px
  mark-sm: 6px
  nav-item: 7px
  control: 8px
  group: 9px
  notice: 10px
  panel: 14px
  switch: 20px
components:
  masthead:
    backgroundColor: "{colors.light.mast}"
    textColor: "{colors.light.mast-ink}"
  masthead-dark:
    backgroundColor: "{colors.dark.mast}"
    textColor: "{colors.dark.mast-ink}"
  masthead-version:
    backgroundColor: "{colors.light.mast}"
    textColor: "{colors.light.mast-muted}"
    typography: "{typography.caption}"
  masthead-version-dark:
    backgroundColor: "{colors.dark.mast}"
    textColor: "{colors.dark.mast-muted}"
    typography: "{typography.caption}"
  page-body:
    backgroundColor: "{colors.light.bg}"
    textColor: "{colors.light.ink}"
    typography: "{typography.md}"
  page-body-dark:
    backgroundColor: "{colors.dark.bg}"
    textColor: "{colors.dark.ink}"
    typography: "{typography.md}"
  muted-on-bg:
    backgroundColor: "{colors.light.bg}"
    textColor: "{colors.light.muted}"
    typography: "{typography.caption}"
  muted-on-bg-dark:
    backgroundColor: "{colors.dark.bg}"
    textColor: "{colors.dark.muted}"
    typography: "{typography.caption}"
  muted-on-surface:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.muted}"
    typography: "{typography.caption}"
  muted-on-surface-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.muted}"
    typography: "{typography.caption}"
  plan-columns:
    backgroundColor: "{colors.light.inset}"
    textColor: "{colors.light.muted}"
    typography: "{typography.micro}"
  plan-columns-dark:
    backgroundColor: "{colors.dark.inset}"
    textColor: "{colors.dark.muted}"
    typography: "{typography.micro}"
  action:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.control}"
    typography: "{typography.body}"
  action-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.ink}"
    rounded: "{rounded.control}"
    typography: "{typography.body}"
  action-success:
    backgroundColor: "{colors.light.healthy-bar}"
    textColor: "{colors.light.mast-ink}"
    rounded: "{rounded.control}"
    typography: "{typography.body}"
  action-success-dark:
    backgroundColor: "{colors.dark.healthy-bar}"
    textColor: "{colors.dark.mast}"
    rounded: "{rounded.control}"
    typography: "{typography.body}"
  notice-healthy:
    backgroundColor: "{colors.light.inset}"
    textColor: "{colors.light.accent}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-healthy-dark:
    backgroundColor: "{colors.dark.inset}"
    textColor: "{colors.dark.accent}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-watch:
    backgroundColor: "{colors.light.watch-bg}"
    textColor: "{colors.light.watch}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-watch-dark:
    backgroundColor: "{colors.dark.watch-bg}"
    textColor: "{colors.dark.watch}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-low:
    backgroundColor: "{colors.light.low-bg}"
    textColor: "{colors.light.low}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-low-dark:
    backgroundColor: "{colors.dark.low-bg}"
    textColor: "{colors.dark.low}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-critical:
    backgroundColor: "{colors.light.critical-bg}"
    textColor: "{colors.light.critical}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  notice-critical-dark:
    backgroundColor: "{colors.dark.critical-bg}"
    textColor: "{colors.dark.critical}"
    rounded: "{rounded.notice}"
    typography: "{typography.body}"
  level-healthy:
    backgroundColor: "{colors.light.accent-bg}"
    textColor: "{colors.light.accent}"
    rounded: "{rounded.badge}"
    typography: "{typography.micro}"
  level-healthy-dark:
    backgroundColor: "{colors.dark.accent-bg}"
    textColor: "{colors.dark.accent}"
    rounded: "{rounded.badge}"
    typography: "{typography.micro}"
  provider-mark-claude:
    backgroundColor: "{colors.light.claude-bg}"
    textColor: "{colors.light.claude}"
    rounded: "{rounded.mark-sm}"
    typography: "{typography.body}"
  provider-mark-claude-dark:
    backgroundColor: "{colors.dark.claude-bg}"
    textColor: "{colors.dark.claude}"
    rounded: "{rounded.mark-sm}"
    typography: "{typography.body}"
  provider-mark-agy:
    backgroundColor: "{colors.light.agy-bg}"
    textColor: "{colors.light.agy}"
    rounded: "{rounded.mark-sm}"
    typography: "{typography.body}"
  provider-mark-agy-dark:
    backgroundColor: "{colors.dark.agy-bg}"
    textColor: "{colors.dark.agy}"
    rounded: "{rounded.mark-sm}"
    typography: "{typography.body}"
---

# Design

> Companion docs: [README.md](README.md) · [PRODUCT.md](PRODUCT.md) · [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) · [ARCHITECTURE.md](ARCHITECTURE.md)

## Overview

The YAML tokens above describe the Agent Usage web dashboard (`apps/agent-usage/ui/styles.css`). The macOS menu bar companion is implemented in SwiftUI and is described in prose under Components rather than with YAML tokens.

### Interaction model

The product is a plugin for two hosts, Claude Code and OpenAI Codex CLI (plus the `cc` counterpart plugin inside Antigravity), with an optional local Agent Usage dashboard and macOS menu bar companion. The design surface is the command vocabulary (`/agy:*` in Claude Code, `$agy ...` in Codex, `cc` skills and `ask_claude` in Antigravity), prompts, status output, lifecycle behavior, and the Agent Usage dashboard and menu bar UI.

### Principles

- Keep the plugin interface explicit about foreground and background execution.
- Keep status and result retrieval available through documented commands; `/agy:status` also shows each job's token usage.
- Return short replies to the host and write long output (research notes, transcripts of agy output, screenshots, images) to files under `docs/agy/` or the state dir, naming the path.
- Let the host verify agy's work: tests for hand-offs, cited pages for research, the images themselves for design reviews.
- Make update checks read-only unless the user explicitly requests a pull (`/agy:update --pull`, `$agy update --pull`).
- Keep runtime review isolated in a separate test Claude Code profile.
- In team mode, keep git ownership in the runner: workers edit only their `owned_files` in their task worktree and never run git; on merge conflicts, workers get one fix turn on conflicted files and any remaining conflict markers abort the merge for human resolution.

## Colors

The code owns these values (apps/agent-usage/ui/styles.css); the YAML above is a copy, so change the code first and this file in the same commit.

- The CSS declares light tokens on `:root` (`color-scheme: light`) and dark overrides on `:root[data-theme="dark"]` (`color-scheme: dark`). `apps/agent-usage/ui/index.html` initializes with `data-theme="dark"`.
- `mast-ink`, `mast-muted`, `mark-bg`, and `mark-ink` are declared only on `:root` and inherited unchanged in dark mode; they are repeated under `colors.dark` so both themes have complete groups.
- `--backdrop: #08080ab8` is a translucent dialog backdrop overlay and is omitted from the YAML color tokens.
- Copilot and Codex provider marks reuse existing tokens rather than defining provider-specific color variables: `.copilot .provider-mark` uses `--inset` and `--ink` (meter `--muted`), and `.codex .provider-mark` uses `--accent-bg` and `--accent` (meter `--accent`).
- `.action.success` switches text color from `--mast-ink` in light mode to `--mast` in dark mode; both pairs are listed in `components`.

## Typography

The CSS declares two font stacks (`--text` and `--mono`) and sets its fixed font sizes as custom properties in `:root`, except two literals in `font` shorthands: `15px` on `body` and `12px` on `.startup-content code`.

- Fluid sizes using `clamp()` are omitted from the YAML tokens and declared in `apps/agent-usage/ui/styles.css` as:
  - `--text-hero: clamp(2.25rem, 4.5vw, 3.05rem)` on `h1` (`line-height: 1.04`, `letter-spacing: -.045em`, `font-weight: 650`).
  - `--text-tab-narrow: clamp(10px, 3vw, 13px)` on `.settings-nav button` at `max-width: 620px`.
- Numeric quota figures and tables use `font-variant-numeric: tabular-nums` (`.window-head strong`, `.capacity strong`, `.model-table`).
- Inline CLI names inside `.startup-content code` use `--mono` at `12px`.

## Layout

The code has no spacing scale, so `spacing` is listed under `omitted`. The page shell is centred with a maximum width. The quota grid goes from four columns to two at 620px, where the settings rail also becomes a tab strip.

## Elevation & Depth

Surfaces are separated by 1px `line` borders on `surface` or `inset`, not by shadows. Only the toast has a shadow, and the settings dialog sits on the translucent `--backdrop`.

## Shapes

Radii go from 4px (progress rail) to 14px (panels and dialogs), with 20px for the switch track. Dots and the switch knob are circles.

## Components

The YAML `components` entries cover representative real text/background pairs from the Agent Usage web dashboard (`apps/agent-usage/ui/styles.css`). Note that `.notice` applies `--text-body` (`13px`) on `.notice p` while the alert title inherits `15px` (`--text-md`).

### Dashboard & Settings UI

Agent Usage shows quota remaining and reset times for each provider, estimated session capacity, and model totals for 7 or 30 days. Colors and labels distinguish threshold severity and unavailable or stale values. The Claude row shows its probe error reason when a quota read fails. Plan usage lists the allowed or diverted decision and reason for each delegation direction.

Quota rows show the CLI account identity under the provider, and quota and reset-to-100% alerts include the account login when known. Settings uses a left navigation rail and turns it into tabs on narrow screens:

- **General:** controls refresh, monitored providers, and menu bar title visibility; a provider with monitoring off has its title checkbox disabled.
- **Advanced:** holds the session cost and target.
- **Notifications:** holds alert toggles, thresholds, and the Claude Full reset expiry and Used it action. An empty expiry shows a prompt with a link to the provider usage page.
- **Accounts:** shows one row per provider with the detected identity, a Sign in button only while no login is detected, and Terminal sign-in. Its Advanced section holds additional accounts and manual configuration folders. Removing a managed account prompts before deleting its files.
- **Auto-Route:** shows both directions and its own 5h limit (Critical, Low) and 7d limit (Critical, Weekly floor) fields, globally and per provider. Those values are independent of the notification thresholds.

### macOS Menu Bar UI

The macOS status item renders its title to an `NSImage` (`StatusTitleImage`) and gives each selected active provider two lines. A tinted vector mark or two-letter monogram and the five-hour session go on the first line, and the weekly or monthly window goes on the second. Known resets show a local 24-hour time and include the date for other days. Below Warning, the percentage text is orange. Below Critical, it is red. There is no background pill. At or above Warning, it uses the default label color. When the title reaches 360 points, the windows reduce to percentages before the least recently active providers are hidden. At idle the title shows the selected provider with the lowest known quota. The tooltip lists every monitored window and its full reset time.

The popover opens on Overview, with a tab for each monitored provider only (a selected provider that gets switched off returns to Overview), with an account heading, update age and provider-colored bars for each quota window. Provider tabs add the reset time, reserve, a linear exhaustion estimate and weekly capacity based on the dashboard's configured session cost. Session windows left count five-hour intervals, including a partial interval. Green and red ticks mark the expected remaining quota at an even pace. Auto-Route, reset credits and the dashboard, refresh and quit actions stay at the bottom. When the server is unavailable, the item shows a dash and offers to start it.

## Screens

### Real Entry Points

- **Agent Usage web dashboard:** [`apps/agent-usage/ui/index.html`](apps/agent-usage/ui/index.html) and [`apps/agent-usage/ui/dashboard.mjs`](apps/agent-usage/ui/dashboard.mjs) (served on `127.0.0.1:43127` via [`apps/agent-usage/cli.mjs`](apps/agent-usage/cli.mjs) / `npm run dashboard`)
- **Agent Usage macOS menu bar:** [`apps/agent-usage/menubar/AgentUsageBar.swift`](apps/agent-usage/menubar/AgentUsageBar.swift) with [`apps/agent-usage/menubar/UsagePanel.swift`](apps/agent-usage/menubar/UsagePanel.swift) and [`apps/agent-usage/menubar/StatusTitleImage.swift`](apps/agent-usage/menubar/StatusTitleImage.swift)
- **CLI & plugin command surfaces:** [`plugins/agy/commands/`](plugins/agy/commands/) (Claude Code `/agy:*`), [`plugins/agy/codex/skills/agy/`](plugins/agy/codex/skills/agy/) (Codex `$agy`), and [`plugins/cc-for-agy/skills/`](plugins/cc-for-agy/skills/) (Antigravity `cc` skills + `ask_claude` MCP)

### UI & Surface Terms

- **Monitored provider**: A CLI whose configured accounts Agent Usage tracks when its Settings → General switch is on (disabled providers have no popover tab and their menu bar title checkbox is disabled).
- **Named account**: A CLI configuration directory with a stable ID for quota observations and alerts configured in Settings → Accounts → Advanced; a populated manual list replaces the implicit account for that provider.
- **Managed account**: A signed-in CLI home created by Agent Usage under its state directory via Terminal sign-in and monitored automatically; removing it prompts before deleting files.
- **Active provider**: An enabled CLI or desktop app (Claude Code, Antigravity) with a transcript write in the past two minutes, rendered in the menu bar status title.
- **Reset credit**: A Claude Code or Codex account entitlement to reset eligible rate-limit windows; displayed in the popover footer and managed in Settings → Notifications (with Claude Full reset expiry, Used it action, and empty-expiry usage link).
- **Reset check**: A scheduled snapshot read based on a projected five-hour interval; displayed separately from provider-reported reset times.
- **Auto-Route (UI)**: Settings → Auto-Route fields (5h Critical/Low, 7d Critical/Weekly floor, globally and per provider, independent of notification thresholds) and the Plan usage table showing allowed or diverted decisions and reasons for both directions.
