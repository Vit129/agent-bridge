---
name: claude-status
description: Check shared 5h/7d quota status, route recommendations, and background job results/cancellations across Claude Code and agy.
---

# Shared AI Quota, Jobs & Route

Run:
```bash
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" status [job-id] [--all]
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" result [job-id]
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" cancel [job-id]
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" route
```

Add `--json` for machine-readable output.
