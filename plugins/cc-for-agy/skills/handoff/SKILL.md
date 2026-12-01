---
name: handoff
description: Hand a test-covered implementation task to Claude Code CLI with automatic verification, bounded fixup rounds, and SHA-256 test-file tamper detection.
---

# Claude Test-Verified Handoff

Run on a feature branch with a clean git working tree. Before sending, check that Claude has room for the job: estimate `--sessions <n>` (one session is about `--cost` %, default 5) from the task text and the workspace's open AODD task, then run `"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" route --sessions <n> --from claude --json` and read `job.decision`. `stay` runs in Claude, `alternate` recommends agy, `split` means do not send the whole job: propose a plan with `"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" plan --from claude --sessions <n> [--parts <k> | --tasks-file <json>] --json`, show the tasks and the proposal file, let the user edit it (text, sessions, provider), and send only after the user confirms with `split <proposal-file> --confirm`, and `none` means ask the user first. Use the user's number if they give one.

```bash
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" handoff \
  --tests tests/example.test.mjs \
  --verify "npm test" \
  --fixups 1 \
  "Implement the requirement without modifying the test files."
```

Exit codes: `0 PASS`, `4 FAIL`, `5 CLAUDE FAILED`, `6 TEST FILES MODIFIED`.
Add `--background` for long-running tasks and monitor with `status`.
