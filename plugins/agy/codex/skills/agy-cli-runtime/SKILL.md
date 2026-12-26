---
name: agy-cli-runtime
description: Internal helper contract for invoking the agy-companion runtime from Codex.
user-invocable: false
---

# Agy Runtime

Use this helper contract only from the `agy` skill.

Primary helper:

```bash
node "<plugin-root>/scripts/agy-companion.mjs" task "<raw task>"
```

Subcommands:

- `setup [--enable-review-gate|--disable-review-gate] [--json]`
- `task [--background] [--continue|--resume|--fresh] [prompt]`
- `task-worker --job-id <id>`
- `task-resume-candidate [--json]`
- `review [--background|--wait] [--scope auto|working-tree|branch] [--base <ref>]`
- `adversarial-review [--background|--wait] [--scope auto|working-tree|branch] [--base <ref>] [focus]`
- `rsi --bench <cmd> --goal <min|max> (--metric-regex <re> | --metric-json <dot.path>) [--background] [--dry-run] [objective]`
- `status [job-id] [--wait] [--all] [--json]`
- `result [job-id] [--json]`
- `cancel [job-id] [--json]`

Rules:

- Use `task` for coding, debugging, diagnosis, planning, and explicit fix delegation.
- Use `setup` only when the user asks to verify installation/readiness.
- Use `task-resume-candidate` before ambiguous rescue continuation.
- Before delegating, estimate the job's size as `--sessions <n>` (one session is one agy turn of about `--cost` %, default 5). Run `node scripts/agy-companion.mjs route --sessions <n> --json` and read `job.decision`: `stay` runs in agy, `alternate` recommends the other provider, `none` means ask the user. Both checks compare the job's estimated usage against remaining quota in the 5h and 7d windows together. When `job.decision` is `split`, propose a plan with `node scripts/agy-companion.mjs plan --sessions <n> --cost <pct> [--parts <k> | --tasks-file <json>] --json`, let the user edit the proposal file, then send it with `task --split <proposal-file> --confirm`.
- Preserve user task text except routing flags.
- If the user explicitly asks for `--continue`, pass `--continue`.
- If the user explicitly asks for `--fresh`, omit `--continue`.
- If the request is a follow-up such as "continue", "keep going", "resume", "apply the top fix", or "dig deeper", prefer `--continue`.

## Subcommands and flags

For the full list of subcommands and flags (task, review, handoff, `--tier`, `--deep`, usage, dry-run, quota), read the `agy-companion-reference` skill. Treat its flags as routing flags: strip them from natural-language prompt text before invoking the helper.
