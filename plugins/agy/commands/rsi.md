---
description: Run a metric-driven recursive self-improvement (RSI) loop guarded by verify tests and protected files
argument-hint: '--bench "<cmd>" --goal <min|max> (--metric-regex "<re>" | --metric-json <dot.path>) [--verify "<cmd>"] [--target <n>] [--min-delta <n>] [--runs <n>] [--max-iters <n>] [--max-no-improve <n>] [--budget <tokens>] [--deadline <duration>] [--protect a,b] [--provider <agy|claude>] [--report-out <path>] [--background] [--dry-run] <objective>'
allowed-tools: Bash(node:*), Bash(git:*), AskUserQuestion
---

Run a bounded, metric-gated optimization loop on the current feature branch.

Raw arguments: `$ARGUMENTS`

Steps:
1. Size the run with `route --sessions <n>` before delegating if you are running multiple iterations across providers.
2. Confirm you are on a feature branch (not `main`/`master`) with a clean working tree. The companion refuses both.
3. Run a dry run first when parameters are new or unverified:
```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/run-node.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" rsi --dry-run $ARGUMENTS
```
4. Execute the RSI loop in the background (check `/agy:status` and collect with `/agy:result <id>`):
```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/run-node.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" rsi --background $ARGUMENTS
```
   Then tell the user: "RSI loop started in the background. Check `/agy:status` for progress." Use `/agy:result <id>` to collect the report.
5. Report the morning summary: baseline, best metric, delta %, stop reason, total tokens, start/best SHA, kept commits, and the saved report path.
