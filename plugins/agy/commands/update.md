---
description: Check whether a newer agent-bridge is available on GitHub and pull it (git-clone installs; session start already pulls a clean clone automatically)
argument-hint: '[--pull|--dismiss]'
allowed-tools: Bash(node:*), AskUserQuestion
---

Raw arguments: `$ARGUMENTS`

1. If the arguments include `--pull` or `--dismiss`, run it directly:
```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/run-node.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" update $ARGUMENTS
```
   and return the output verbatim.
2. Otherwise run `"${CLAUDE_PLUGIN_ROOT}/scripts/run-node.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" update` and show the output.
   - If it reports an update and a clean tree, use `AskUserQuestion` once: `Pull now` or `Not now`. On `Pull now` run `... update --pull`; on `Not now` run `... update --dismiss`.
   - If it reports uncommitted changes, tell the user to commit or stash and pull manually; do not offer to pull.

Session start already fast-forwards a clean git clone on its own (set `AGENT_BRIDGE_AUTO_UPDATE=0` to turn that off), so this command is for a clone with local changes, a failed auto-pull, or auto-update turned off. Marketplace installs update through `/plugin` instead; this command applies to git-clone installs.
