---
name: handoff
description: Hand a test-covered implementation task to Claude Code CLI with automatic verification, bounded fixup rounds, and SHA-256 test-file tamper detection.
---

# Claude Test-Verified Handoff

Run on a feature branch with a clean git working tree. Before sending, check that Claude has room for the job: estimate `--sessions <n>` (one session is about `--cost` %, default 5) from the task text and the workspace's open AODD task, then run `"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" route --sessions <n> --from agy --json` and read `job.decision`. `stay` runs in Claude, `alternate` recommends agy, `split` means propose a two-part plan for the user to confirm, and `none` means ask the user first. Use the user's number if they give one.

```bash
"${PLUGIN_ROOT}/scripts/run-node.sh" "${PLUGIN_ROOT}/scripts/claude-companion.mjs" handoff \
  --tests tests/example.test.mjs \
  --verify "npm test" \
  --fixups 1 \
  "Implement the requirement without modifying the test files."
```

Exit codes: `0 PASS`, `4 FAIL`, `5 CLAUDE FAILED`, `6 TEST FILES MODIFIED`.
Add `--background` for long-running tasks and monitor with `status`.
