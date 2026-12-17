# Product

One plugin that packages the Antigravity `agy` companion for both Claude Code and OpenAI Codex CLI. It provides manifests for each host, commands and skills, hooks, and a local companion that drives the `agy` CLI.

## Users and interface

The users are developers running Claude Code or Codex with Antigravity installed and authenticated. The interface is the plugin's commands (`/agy:*`, `$agy`), skills, hooks, and status messages. Agent Usage is a local web dashboard that can run alongside both CLIs.

## Capabilities

- Delegation: one-shot tasks, rescue, background jobs, resume, `--tier` model levels, test-gated hand-offs, session transfer to agy.
- Quota Auto-Route: divert critical delegations to a provider with fresh headroom and record the decision.
- Sized delegation: before sending, check a job's estimated size against Claude and agy usage; when it does not fit on one side, propose a split plan of any number of tasks (agent estimate, the user's numbers, or a plan the user edits), then send each confirmed task to Claude or agy. Either Claude Code/Codex or agy can be the sender.
- Team mode (`team start|status`): foreground multi-worker execution over a dependency-ordered claimable task list with isolated per-task git worktrees (where the runner owns git commits and merges), a capped delta mailbox, `owned_files` + test-command merge queue, token budget, and stall watch.
- Review: review and adversarial review of the current diff, `--deep`, and an optional stop-time review gate.
- Web and media through agy: image generation, cited web research, page scraping, screenshot-based design review, document-to-Markdown.
- Git-clone installs update themselves at session start when the clone has no local changes (`AGENT_BRIDGE_AUTO_UPDATE=0` turns it off); `/agy:update` checks and pulls by hand.
- On macOS, users can install and start Agent Usage from the clone with the setup command and remove the installed app and login services with the uninstall command.
- Measurement uses per-job token counts and a `usage.jsonl` ledger. Agent Usage displays quota and model usage by account (including Keychain-backed `agy` identity detection and deduplicated managed accounts) and reminds users before Claude Code Full reset and Codex reset credits expire, including the account login in quota and reset-to-100% alerts. The dashboard detects local sign-ins and can open Terminal to sign in to additional accounts. The macOS menu bar shows active providers and their remaining quota alongside routes and credit expiry.

Out of scope by decision: audio/video transcription (the `watch` plugin covers it), multi-round research engines, browser recording, cloud-specific debugging.

## Delivery

`npm test` runs the Node test suite, `npm run check` validates JavaScript syntax and that every manifest carries the package version, and `npm run build` combines those checks with `npm pack --dry-run`. `make start` runs the safe preview gate. Releases go through a release pull request, then a tag and GitHub release. Runtime review requires a separate test Claude Code profile.
