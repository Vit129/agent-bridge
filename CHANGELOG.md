# Changelog

All notable changes to agent-bridge are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and agent-bridge follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).
## [2.10.2] - 2026-12-26

### Added
- Add context pressure indicator ([`5d1b38d`](https://github.com/Vit129/agent-bridge/commit/5d1b38d44fa6af406eaeea8d5b17a23cbd3b9b51))

### Fixed
- Add only commits since the last tag to the changelog ([`dc98766`](https://github.com/Vit129/agent-bridge/commit/dc98766d3b7f6839a12b37056dbd18cbebb33911))

## [2.10.1] - 2026-12-24

### Added
- Add metric-driven RSI optimization loop ([`94d3853`](https://github.com/Vit129/agent-bridge/commit/94d38535bef2c46ff4e0e5d962492b0d4a7fe696))

### Documentation
- Say that Claude Code loads the plugin from this checkout ([`c7d6e3c`](https://github.com/Vit129/agent-bridge/commit/c7d6e3c010988aab4b69cdbaf86b18750919d971))

### Fixed
- Stop cc handoff from cutting Claude off after five minutes ([`f6b7d23`](https://github.com/Vit129/agent-bridge/commit/f6b7d23c4c94b2aa1ffcc47a860bb519954fceec))
- Make rejected iterations leave nothing behind ([`01c3e04`](https://github.com/Vit129/agent-bridge/commit/01c3e04d2cb72cbaf0c00110ab591852359f4333))

## [2.10.0] - 2026-12-19

### Added
- Warn on vanished family in resolveAgyModel and cover model policy tests ([`6f98002`](https://github.com/Vit129/agent-bridge/commit/6f98002429b2eeed62eedeb92b977cffd4702a2c))

### Documentation
- Add monthly drift check, document --work overrides and guard hardcoded models ([`1b49557`](https://github.com/Vit129/agent-bridge/commit/1b495577b2447f4ffa61e5d547bc7ee24bb73aab))
- Port model selection overview from #135 with updated policy ([`6544d88`](https://github.com/Vit129/agent-bridge/commit/6544d886ce8c8b623ef0dd68a4d9fa7015038eff))

### Fixed
- Omit policy effort for baked explicit model id and auto-sync drift monthly ([`ab32dc8`](https://github.com/Vit129/agent-bridge/commit/ab32dc8653a4eab9cfd257aaa7a9d9c21911e13c))

## [2.9.0] - 2026-12-19

### Added
- Update TIER_MODELS to Gemini 4 and route deep coding to Hydrogen high / Neon high ([`540e603`](https://github.com/Vit129/agent-bridge/commit/540e6039b64f63c68c01b4c20b42b1005efa847a))
- Resolve agy models from app selection by tier and effort ([`d3248ff`](https://github.com/Vit129/agent-bridge/commit/d3248ffbdf3e24dd9c2300f586267553ebbf816e))
- Add command/test kinds defaulting to haiku/low ([`8765844`](https://github.com/Vit129/agent-bridge/commit/87658442157b452a6835576b517da6c19aeb3921))

### Fixed
- Allow --effort xhigh and default small tier to medium ([`d94d298`](https://github.com/Vit129/agent-bridge/commit/d94d2985800c2845cb29f134d63fadc0220f2d3b))
- Default small ask tier to medium effort ([`bf839f3`](https://github.com/Vit129/agent-bridge/commit/bf839f3dbedab0ebf929711ddd1cb1d223d306d7))
- Keep app-selected effort for big tier with medium fallback ([`c472146`](https://github.com/Vit129/agent-bridge/commit/c472146ab70767501a0c7a07d999e211f85e8467))
- Match aodd-aisdlc resolver contract and add command/test kinds ([`d731804`](https://github.com/Vit129/agent-bridge/commit/d731804bb71c13ef566dc04e6338737a2fe97a6d))

## [2.8.5] - 2026-12-17

### Added
- Show session quota estimate in menu bar overview ([`b42c452`](https://github.com/Vit129/agent-bridge/commit/b42c452256d2012ddffd90cf1a5edcb2539371e5))

## [2.8.4] - 2026-12-17

### Added
- Team mode first slice (task list, mailbox, merge queue, budget) ([#127](https://github.com/Vit129/agent-bridge/pull/127)) ([`192b13a`](https://github.com/Vit129/agent-bridge/commit/192b13ad90b037b30b7323a92c2dff31345c048e))

### Documentation
- Sync README, architecture, product, and design with current code ([#130](https://github.com/Vit129/agent-bridge/pull/130)) ([`65ab2e5`](https://github.com/Vit129/agent-bridge/commit/65ab2e5fb770491151c684702bebd72fc28e2018))
- Adopt 4-doc model with PROJECT_STRUCTURE.md and retire CONTEXT.md ([#131](https://github.com/Vit129/agent-bridge/pull/131)) ([`a87a6da`](https://github.com/Vit129/agent-bridge/commit/a87a6da8c5efea2dd3f1bdc1714e663914809cbc))

### Fixed
- Detect Keychain agy identity and include account login in reset alerts ([#126](https://github.com/Vit129/agent-bridge/pull/126)) ([`3e46e66`](https://github.com/Vit129/agent-bridge/commit/3e46e66517448d05a48600a73e73ea33ab3c8fe3))
- Runner owns git; never commit unresolved conflict markers ([#128](https://github.com/Vit129/agent-bridge/pull/128)) ([`0e9096e`](https://github.com/Vit129/agent-bridge/commit/0e9096e86b6acabd1ada3c9b4b4f2b3c1eb0df34))
- Render menu bar title to NSImage to stop NSStatusItem replicant CPU loop ([#129](https://github.com/Vit129/agent-bridge/pull/129)) ([`fdb7104`](https://github.com/Vit129/agent-bridge/commit/fdb71042de0d7106ed687f8e00f6967883c3afb1))

## [2.8.3] - 2026-12-10

### Fixed
- Detect Claude login switches from the file Claude writes ([`b08cb65`](https://github.com/Vit129/agent-bridge/commit/b08cb65b6050481f8a75a448f3dfcb4f6b48b90c))

## [2.8.2] - 2026-12-10

### Fixed
- Show one row per identity among managed accounts ([`d9570c1`](https://github.com/Vit129/agent-bridge/commit/d9570c118523fbed570eae4df52a7bde36622cca))

## [2.8.1] - 2026-12-10

### Fixed
- Key preserved agy accounts on the CLI token ([`5099804`](https://github.com/Vit129/agent-bridge/commit/5099804fcd6c7898e1c7ef0c23a7e042d5a7ca18))
- Drop alert state of accounts no longer probed ([`d9673c9`](https://github.com/Vit129/agent-bridge/commit/d9673c9b80d146a2e063739391d28319b70a4296))

## [2.8.0] - 2026-12-09

### Fixed
- Pass prompt via stream-json stdin and block recursive CC_PLUGIN_AGY_ACTIVE calls ([`388971b`](https://github.com/Vit129/agent-bridge/commit/388971bbe203bd0dd08b92c08f1b93a1c1acac5d))
- Harden test tamper detection, verify timeout, and conversation resume ([`b1e9494`](https://github.com/Vit129/agent-bridge/commit/b1e94942976e1dbb1b0ff766f3d37c639ce043dc))
- Address round5 review findings on bridge hardening ([`ce02993`](https://github.com/Vit129/agent-bridge/commit/ce02993cb00b64fe8b84e4187b48a8ca4151533d))
- Verify-timeout tests clean up on Windows ([`b3002fd`](https://github.com/Vit129/agent-bridge/commit/b3002fdbb047ed7b36f2e36b8160250f7e691cbe))
- Handle Windows EBUSY cleanup and POSIX mode check ([`dfce53a`](https://github.com/Vit129/agent-bridge/commit/dfce53a9638ade0fd883a75bd8e71879d2ace7bb))

## [2.7.2] - 2026-12-08

### Fixed
- Prevent dashboard hangs via refresh coalescing, async ps, Standard LaunchAgent, and transcript cache ([`ffe59ce`](https://github.com/Vit129/agent-bridge/commit/ffe59ce1840243f7095064eb53586b561e4d9ca8))
- Resolve auto-update git root from plugin dir and verify origin remote ([`84f0e1d`](https://github.com/Vit129/agent-bridge/commit/84f0e1d039e941055cdf3aa49497c992d0d141ed))
- Detect .agy-plugin/marketplace.json source.url drift in check-version and package during release ([`9b10388`](https://github.com/Vit129/agent-bridge/commit/9b103886c7e18d335f8a0b3127b074dd32a92da7))
- Use unique temp filenames and cleanup on failure in quota-state writeJsonAtomic ([`961e2c4`](https://github.com/Vit129/agent-bridge/commit/961e2c466e515e8003b1bb7769bb89e0c3be6fc1))
- Write background job file before spawning task worker ([`8a01386`](https://github.com/Vit129/agent-bridge/commit/8a01386bc169de6601e0d062a02b87edece70d58))
- Use fileURLToPath, store worker pid, and record task-worker failures in cc-for-agy ([`0225697`](https://github.com/Vit129/agent-bridge/commit/0225697af5fad4022126ef4fd56f6055bf46cdc9))
- Terminate PTY child on SIGTERM in claude-usage.py and escalate timed-out children to SIGKILL ([`a195eea`](https://github.com/Vit129/agent-bridge/commit/a195eeab00fee2571872f57209e5b40c705a851f))
- Release uploads the cc-for-agy zip; marketplace drift is fatal at release, a warning in CI ([`972a855`](https://github.com/Vit129/agent-bridge/commit/972a8557bed6bd36a3049bcc4884e1fa71b65f06))
- Spawner never overwrites a finished job; update check reads the root package.json ([`26d0598`](https://github.com/Vit129/agent-bridge/commit/26d0598d65389d87777db7daf3a6c99614967f0a))
- Only the worker writes its pid; a job cancelled while queued never starts; release checks versions after git-cliff ([`84a82a4`](https://github.com/Vit129/agent-bridge/commit/84a82a434d0043cdcf04361efd2f0f4b3e457334))
- Cancel also marks the job file, so a queued job's worker sees it ([`dfced80`](https://github.com/Vit129/agent-bridge/commit/dfced8091b54e6a35e30112772ca424372546243))
- Repo-name check understands Windows path remotes ([`846624d`](https://github.com/Vit129/agent-bridge/commit/846624d368761903e4b75cf62f6aa45cacfe46d0))

## [2.7.1] - 2026-12-06

### Fixed
- Force file token storage for extra agy accounts ([`6143a0e`](https://github.com/Vit129/agent-bridge/commit/6143a0ebff708a9b3ce87c9551f6c1b7557b944d))

## [2.7.0] - 2026-12-04

### Added
- Preserve previous CLI accounts on sign-in switch ([`910a602`](https://github.com/Vit129/agent-bridge/commit/910a602567fa099b08fbdddf9f8f0dce28b2ca41))
- Show Configurations open with agy and hide codex until signed in ([`181c683`](https://github.com/Vit129/agent-bridge/commit/181c6838eff5bf4e1790b9379945fe0c8b1e60ed))
- Rename and keep General and Notifications sections open ([`c9aebfb`](https://github.com/Vit129/agent-bridge/commit/c9aebfb2338b25240498b70fb5b26cf5ecb26c7f))
- Add Sign in another button for signed-in CLI providers ([`35c550e`](https://github.com/Vit129/agent-bridge/commit/35c550ee300d25eb6a017e4d993a5693969ecb04))
- Support Sign in another with isolated HOME for agy ([`672fc36`](https://github.com/Vit129/agent-bridge/commit/672fc36906244cbe0c9eeda95cafbbc732172973))
- Default preservePreviousAccounts on and show Active/Inactive in menubar ([`66e6187`](https://github.com/Vit129/agent-bridge/commit/66e61873596a601117293bba2c67e8fd58bc3866))
- Show only active account in menu bar title and tab bar ([`ae28d2d`](https://github.com/Vit129/agent-bridge/commit/ae28d2d2704666c32113bc53015651a69e6b8fca))
- Show all signed-in account names in Accounts list ([`03c2748`](https://github.com/Vit129/agent-bridge/commit/03c2748cf4af5a88dcf85930938bbdc86c1b1900))
- Notify when 5h, 7d, or monthly quota resets to 100% ([`de06919`](https://github.com/Vit129/agent-bridge/commit/de06919bb3bbaeba9399bb38dfc361ab9b1f3af3))

### Fixed
- Stop commit scripts sweeping stray untracked files into commits ([`8685a76`](https://github.com/Vit129/agent-bridge/commit/8685a76a2cd9088cf97145394928a0978a57c6f0))
- Prevent background page scroll under settings dialog ([`3025034`](https://github.com/Vit129/agent-bridge/commit/30250341af736de16051bda0e2ee0e0c21a79b3c))
- Add horizontal padding inside Auto-Route setting group ([`135bc1b`](https://github.com/Vit129/agent-bridge/commit/135bc1bc633f9ae18f72acde4beb0a79fcb83bc5))
- Read agy id_token_email from antigravity-oauth-token ([`aeffdc5`](https://github.com/Vit129/agent-bridge/commit/aeffdc55d5b1e6b72e0a2928e24c6a8ab9d88acf))
- Exclude agy from manual accounts payload on settings save ([`7ee6e70`](https://github.com/Vit129/agent-bridge/commit/7ee6e7057bea909018b9417c9bb7ab2efd32493b))
- Preserve only on in-place home switch and isolate job test HOME ([`aba8a83`](https://github.com/Vit129/agent-bridge/commit/aba8a8356e40f1e8c4cb364df3463e4d87d9a5a8))

## [2.6.11] - 2026-12-04

### Added
- Show CPU/RAM per provider so heavy CLI and app sessions are visible on the dashboard ([`f1ead33`](https://github.com/Vit129/agent-bridge/commit/f1ead3304579fb64c09048af381528464fff4bc4))

## [2.6.10] - 2026-12-03

### Added
- Add agent-bridge proc-stats command ([#106](https://github.com/Vit129/agent-bridge/pull/106)) ([`c13e52f`](https://github.com/Vit129/agent-bridge/commit/c13e52ff3040b93b8bed91e69a425393aa22a5f6))

## [2.6.9] - 2026-12-03

### Added
- Add agent-bridge quota command ([#105](https://github.com/Vit129/agent-bridge/pull/105)) ([`f06f9e1`](https://github.com/Vit129/agent-bridge/commit/f06f9e15fdfdaca9fb237b3ce0b40d25983f7a9c))

## [2.6.8] - 2026-12-03

### Added
- Add agent-bridge pr-feedback command ([#104](https://github.com/Vit129/agent-bridge/pull/104)) ([`71101c8`](https://github.com/Vit129/agent-bridge/commit/71101c8c2704a15d3a0059bd8ce0ab9538aff71e))

## [2.6.7] - 2026-12-02

### Fixed
- Derive Copilot reset from its monthly cycle ([`eeb7b60`](https://github.com/Vit129/agent-bridge/commit/eeb7b60dd5f5042b54d188f6947cffc7ef049ea1))
- Restore settings save, toast on success, and 1-minute refresh default ([`a0a8f3c`](https://github.com/Vit129/agent-bridge/commit/a0a8f3cc529801a62e3c69d113cbccdd5d0a0bff))

## [2.6.6] - 2026-12-02

### Added
- Add time remaining and 12-hour clock options ([`2658ce4`](https://github.com/Vit129/agent-bridge/commit/2658ce4284bfb1cec62f1000ed9c1b4b0e2a8be8))

## [2.6.5] - 2026-12-02

### Added
- Include weekday in quota reset timestamps ([`8d30135`](https://github.com/Vit129/agent-bridge/commit/8d301353a0f6b0870b511b29e36bd7f5e695976e))

## [2.6.4] - 2026-12-01

### Fixed
- Name Auto-Route fields by what they do, including Per provider ([`eb45e57`](https://github.com/Vit129/agent-bridge/commit/eb45e5796156a7d63fe7039646990b92e8b46c84))

## [2.6.3] - 2026-12-01

### Added
- Split plans of any number of tasks, sent to Claude or agy from either side ([`9fff5d9`](https://github.com/Vit129/agent-bridge/commit/9fff5d96ef75d4131af176daf3672b1a9abced5d))
- Reserve Claude's running load and track Claude split tasks as jobs ([`8821d29`](https://github.com/Vit129/agent-bridge/commit/8821d2919368e7b85460caae989f15a4be4806e5))
- Job check reserves Claude's running load as well as agy's ([`d060ffe`](https://github.com/Vit129/agent-bridge/commit/d060ffecf1b31684be0134f32777c072ad2b163b))
- Send independent split tasks at once with --parallel <n> ([`c8c48d1`](https://github.com/Vit129/agent-bridge/commit/c8c48d150952a3df38922f1a1a9f9cd64ef34c74))

### Documentation
- Describe automatic pull of a clean git clone at session start ([`33b2a88`](https://github.com/Vit129/agent-bridge/commit/33b2a88b7c85f6ff6446d8b79d5a21672ce9fb51))

### Fixed
- Keep running-jobs.mjs in the cc-for-agy sync so Claude tasks register as claude ([`26f237c`](https://github.com/Vit129/agent-bridge/commit/26f237c5d91d7ccb53926d07ff403f3aeb725658))
- Split tasks carry their own model and effort, and agy tasks skip permission prompts ([`23d8412`](https://github.com/Vit129/agent-bridge/commit/23d841206c723febcdc9c2f20faa9b892fc2a6b6))
- Keep split plans from both plugins in one folder per workspace ([`e30c256`](https://github.com/Vit129/agent-bridge/commit/e30c2563f52c3bb73c151af89876b0b56c316a8d))

## [2.6.2] - 2026-12-01

### Added
- Name the open AODD task in the job route check ([`dffb9d3`](https://github.com/Vit129/agent-bridge/commit/dffb9d3f0a9f3a4988cc7d1d2955fe9e52d6fc5a))
- Count running agy jobs against per-job headroom ([`3282fcf`](https://github.com/Vit129/agent-bridge/commit/3282fcfceab250d6b4b0dbae21bfe921108251c1))
- Split plan with confirm gate and source-side sizing on every delegating skill ([`d57a2a9`](https://github.com/Vit129/agent-bridge/commit/d57a2a9db9c03de3e98a80f870bf1f8742262a06))
- Share running agy jobs across plugins via the Agent Usage state dir ([`fb4d8a4`](https://github.com/Vit129/agent-bridge/commit/fb4d8a4ece1b5525c59a118148dcdf2cd7cbb125))
- Auto-apply clean git-clone plugin updates on session start ([`659ecd3`](https://github.com/Vit129/agent-bridge/commit/659ecd3605171a434e380ecd79d6449415dceab2))

## [2.6.1] - 2026-12-01

### Added
- Per-job route check with dashboard panel and agent sizing ([`90a181f`](https://github.com/Vit129/agent-bridge/commit/90a181f22e2f527b7b717221dc00330496f57dcb))

### Documentation
- Configurable Auto-Route limits, desktop sign-in, release from branch ([`9a241a8`](https://github.com/Vit129/agent-bridge/commit/9a241a8c1a61a054d46773b23704ec19affaf34d))
- Drop Active now badge, describe Auto-Route limits ([`4f86193`](https://github.com/Vit129/agent-bridge/commit/4f861932d9bb3061103d2936e84c7c57272b6970))

## [2.6.0] - 2026-12-01

### Added
- Dev+QA translator for settings, route window labels, version sync ([`f435e3a`](https://github.com/Vit129/agent-bridge/commit/f435e3a6a229e11574cb07294a459f1e48a9ea58))

### Fixed
- Stage every version file the bump touches ([`3efd702`](https://github.com/Vit129/agent-bridge/commit/3efd7027edacf29eb4394fd4f77b7fcd0f20fecb))

## [2.5.1] - 2026-12-01

### Added
- Show version in Agent Usage header ([`527909c`](https://github.com/Vit129/agent-bridge/commit/527909c1e98168bc69a550771ddb15d98e9b102e))
- Add native Windows support for plugin hooks and Claude resolution ([`cdab6c5`](https://github.com/Vit129/agent-bridge/commit/cdab6c53219f2e00ac784b1c2c2c888b42027162))
- Add cross-platform desktop notifications (Windows Toast, Linux notify-send) ([`9190f22`](https://github.com/Vit129/agent-bridge/commit/9190f22c8be9bd27924280cabd373b304e152ecb))
- Make Auto-Route thresholds user-configurable ([`2b48e26`](https://github.com/Vit129/agent-bridge/commit/2b48e2602ecaa85f065941bf39c1974b6f0090ff))
- Per-window Auto-Route thresholds, desktop sign-in detection ([`48a4ce1`](https://github.com/Vit129/agent-bridge/commit/48a4ce1cf00fd934598a71a02f5b98ef8e3e6350))

### Fixed
- Make npm run check cross-platform via scripts/check.mjs ([`cc1b4fe`](https://github.com/Vit129/agent-bridge/commit/cc1b4fe37c7bf10de21e461f376e93c890eb8bfd))
- Use fileURLToPath(import.meta.url) for Windows path resolution ([`15271cc`](https://github.com/Vit129/agent-bridge/commit/15271cc384c6826be0ccdba8ee6c2b15c19a3f49))
- Make npm test cross-platform via scripts/test.mjs ([`c3da1df`](https://github.com/Vit129/agent-bridge/commit/c3da1df86b1242ab15d2b44d61d399351a5e651e))
- Handle Windows paths, CRLF, and POSIX-only test skips ([`41eae2d`](https://github.com/Vit129/agent-bridge/commit/41eae2d5a67add6b42d83574488807c664e749d1))
- Resolve Windows short paths and remaining path separator assertions ([`fc8b12e`](https://github.com/Vit129/agent-bridge/commit/fc8b12ece85a63105acdc29dd882f1d1b161604d))

## [2.4.0] - 2026-12-01

### Fixed
- Count Antigravity desktop app transcripts in Agent Usage ([`a5eeaa3`](https://github.com/Vit129/agent-bridge/commit/a5eeaa3e26885d6d08d3dbd2370907f6d7d972bd))
- Auto-Route checks 5h first, is advisory, and uses fixed thresholds ([`49770a3`](https://github.com/Vit129/agent-bridge/commit/49770a318d228968886414f8ef3c91cda9691517))
- Show fixed Auto-Route thresholds read-only and word the hook message for the user ([`6735f37`](https://github.com/Vit129/agent-bridge/commit/6735f379075795cfaf22f83ac5470e42b76304d2))

## [2.3.6] - 2026-12-01

### Added
- Run hooks and MCP through a node launcher and detect Desktop hosts ([`2b51bed`](https://github.com/Vit129/agent-bridge/commit/2b51bed1edbdd93e74febc7dfe6d73a683e17ad9))
- Name the Antigravity plugin cc so it installs as cc@agent-bridge ([`e7277e6`](https://github.com/Vit129/agent-bridge/commit/e7277e60dc77fa498c4f154b91ac654b9ad2c4fd))

### Fixed
- Route plugin markdown node calls through run-node.sh ([`b5fd8df`](https://github.com/Vit129/agent-bridge/commit/b5fd8df025f6ea6a1a7b7d8dda30a9e746cfa43b))

## [2.3.5] - 2026-11-30

### Fixed
- Keep active jobs through pruning and stop slow quota probes blocking reads ([`fcc7c16`](https://github.com/Vit129/agent-bridge/commit/fcc7c16d19a0b4b49a96a4575c90e51410fffa6b))

## [2.3.4] - 2026-11-29

### Fixed
- Check each hex value in the architecture guard, not whole lines ([`a1817a1`](https://github.com/Vit129/agent-bridge/commit/a1817a1403980bb12fd96bced2133e93a5d9231d))
- Hide unmonitored providers from the popover tabs and menu bar title ([`e993f49`](https://github.com/Vit129/agent-bridge/commit/e993f496d4da408d7255837aa137ab82e704b782))
- Color the status percentage instead of a pill so it reads at menu bar size ([`e0ae659`](https://github.com/Vit129/agent-bridge/commit/e0ae6590422d97b3e858b57663964c9b71db919c))
- Keep the last snapshot when a menu bar refresh fails so the title stays readable ([`abd38fd`](https://github.com/Vit129/agent-bridge/commit/abd38fd495f1539369cc1ab42be909ddc9cc5255))

## [2.3.3] - 2026-11-29

### Fixed
- Refresh and verify the Claude Code plugin during setup ([`d55f67f`](https://github.com/Vit129/agent-bridge/commit/d55f67ffed50ac21b31f66d9223b8148167fdcdd))

## [2.3.2] - 2026-11-29

### Fixed
- Point v2.3.1 marketplace sha256 at the uploaded zip ([`b5239e1`](https://github.com/Vit129/agent-bridge/commit/b5239e16e08999ccc008da7511266df61612fddf))
- Build the cc-for-agy zip reproducibly so a lost release asset can be rebuilt from its tag ([`48791bd`](https://github.com/Vit129/agent-bridge/commit/48791bde537eb92bc2efafea8f4ffcd65c46d2b7))
- Pure-JS reproducible zip, cross-OS sha check in CI, architecture notes ([`753f9ef`](https://github.com/Vit129/agent-bridge/commit/753f9ef0e577ac7cb2cf84eb94408f9286e66f1e))
- Store-only cc-for-agy zip so its sha256 is independent of Node/zlib ([`9be1e73`](https://github.com/Vit129/agent-bridge/commit/9be1e73775f38c1dd4c855bdeebf076644d2f9e6))

## [2.3.1] - 2026-11-28

### Fixed
- Installer ENOBUFS on codex plugin list and settings hash race ([`74f7981`](https://github.com/Vit129/agent-bridge/commit/74f79819daf3cb0a80c61e6cb76d7b8c8f51d33b))

## [2.3.0] - 2026-11-28

### Added
- Add Settings button to the menu bar panel with a #settings deep link ([`6f46d94`](https://github.com/Vit129/agent-bridge/commit/6f46d941a5d2bc6bf09866d3ca6656a568400851))

### Changed
- Move quota rules into a pure view-model, fix viewer time zone, add strings module ([`c56d283`](https://github.com/Vit129/agent-bridge/commit/c56d283223b4625155a8c1adab274e4cbc41f1ff))

### Documentation
- Add Layers table to ARCHITECTURE.md and a Playwright CI job ([`96f6b8a`](https://github.com/Vit129/agent-bridge/commit/96f6b8ae06e73ef712c3ab8644eca2dcd5af7b75))

### Fixed
- Icon-only tabs by default ([`f24aa63`](https://github.com/Vit129/agent-bridge/commit/f24aa63c970db70e5b9e3bc1946cb8484273d12b))
- Inject launchctl, refuse a temporary HOME, and keep versioned dirs out of the LaunchAgent PATH ([`8393018`](https://github.com/Vit129/agent-bridge/commit/83930183f5298611a73eea6a2614f2c277b87d2c))
- Always upgrade the Codex marketplace and verify the installed plugin version ([`631f8be`](https://github.com/Vit129/agent-bridge/commit/631f8bea1a8b265b95f662e5167867d748ea7b2c))
- Address review findings (hex guard, POM locator, unused param) ([`5527a91`](https://github.com/Vit129/agent-bridge/commit/5527a91351474670880e7d9fda72a69277c9a5ba))

## [2.2.0] - 2026-11-28

### Added
- Draw provider icons from SVG geometry instead of extracting CodexBar ([`44a46a4`](https://github.com/Vit129/agent-bridge/commit/44a46a48a6b4214142a7d0a4f058d8d1bad53bb4))
- One-command Agent Usage setup with portable LaunchAgents and macOS CI ([`e73845c`](https://github.com/Vit129/agent-bridge/commit/e73845cbc1f84ce29d4c6331a2d72cb20c53925d))

### Documentation
- Quick start, uninstall and changelog for onboarding ([`3b6adfe`](https://github.com/Vit129/agent-bridge/commit/3b6adfee060a55f33406c89f7e97f44ae825508c))

### Fixed
- Tab underlines show remaining quota; icon-only tab option ([`4a9e740`](https://github.com/Vit129/agent-bridge/commit/4a9e74006a16fc1e7cacb3f05c6273c7dd2bca13))
- Show each window's reset time on the overview tab ([`3973fcf`](https://github.com/Vit129/agent-bridge/commit/3973fcf25ac38405c5c3818ef5e176946e8880e6))
- Keep the global launcher and LaunchAgents off linked worktrees and versioned node paths ([`5dd5431`](https://github.com/Vit129/agent-bridge/commit/5dd5431cda6e242a98dfc6f5571dcb8408bc4039))

## [2.1.0] - 2026-11-28

### Added
- Show quota reset in menu bar title ([`63dba8e`](https://github.com/Vit129/agent-bridge/commit/63dba8eec3053f9bb80d14191483393aebf5da5c))
- Show quota pace in a tabbed menu panel ([`9b5bd5c`](https://github.com/Vit129/agent-bridge/commit/9b5bd5cdd48206eb7c86ab314107b8c9e7e572cd))
- Track Claude full reset credits ([`cd9bc85`](https://github.com/Vit129/agent-bridge/commit/cd9bc8595b5db08bf557707b3da5fffb5a422933))
- Simplify settings and add quota status badges ([`47b2ef0`](https://github.com/Vit129/agent-bridge/commit/47b2ef0392d71384b69b8a8fa5fd0b80e78024b9))

## [2.0.0] - 2026-11-28

### Added
- Rename plugin marketplaces to Agent Bridge for v2.0.0 ([`f7c0012`](https://github.com/Vit129/agent-bridge/commit/f7c00121e1507be2546f96a6daf8ef47bf55d444)) ⚠️ BREAKING

## [1.9.2] - 2026-11-28

### Fixed
- Report Claude prompt pipe failures ([`27b0e20`](https://github.com/Vit129/agent-bridge/commit/27b0e20781ebb78d5c6bb25899485d1d376c283f))

## [1.9.1] - 2026-11-28

### Fixed
- Server started by ensure-running uses the stable node path ([`6fa2de9`](https://github.com/Vit129/agent-bridge/commit/6fa2de936be2aaf378685a0aa26367e3fae20f61))

## [1.9.0] - 2026-11-28

### Added
- Discover accounts and active providers ([`de84bbd`](https://github.com/Vit129/agent-bridge/commit/de84bbdc65a1394e5ddb5c6e9d003715f06e450d))
- Add account sign-in to dashboard settings ([`ab36e15`](https://github.com/Vit129/agent-bridge/commit/ab36e1524189e5a5ec743fc8d3b2a789c4944dfd))
- Merge cc-plugin-agy into plugins/cc-for-agy ([`bf1adc0`](https://github.com/Vit129/agent-bridge/commit/bf1adc00349df0d1a021d3e677b1a9f46453407e))
- Add interactive multi-select installer for Claude Code, Codex, and agy ([`642db0b`](https://github.com/Vit129/agent-bridge/commit/642db0bce9ab8cd2059733c78998f004894b9079))

### Documentation
- Describe managed accounts and menu bar checks ([`362e343`](https://github.com/Vit129/agent-bridge/commit/362e343a7bae0680bc11ae7fcc5fb65171006d5d))

### Fixed
- Render readable menu groups and active provider marks ([`ed66fc6`](https://github.com/Vit129/agent-bridge/commit/ed66fc60cd4ec82fd331138b61f915a25279e180))
- Write the launcher with a stable node path ([`a1b9e23`](https://github.com/Vit129/agent-bridge/commit/a1b9e2330f9d4d1e7b60250ad08be0f85ad5bc70))

## [1.8.1] - 2026-11-28

### Fixed
- Keep last good Codex reset credits when a re-probe fails ([`d84134f`](https://github.com/Vit129/agent-bridge/commit/d84134fc51f26a60b3b1b8c9f9eef6b9981e227c))
- Validate reset credits and decode them leniently in the menu bar ([`98889a1`](https://github.com/Vit129/agent-bridge/commit/98889a169203f37b5bd120fceac3141edc384c47))

## [1.8.0] - 2026-11-28

### Added
- Named accounts per provider ([`448b965`](https://github.com/Vit129/agent-bridge/commit/448b965e041d47c889330c248615bdcba139f336))
- Codex reset-credit expiry reminders and account settings UI ([`c38220d`](https://github.com/Vit129/agent-bridge/commit/c38220d11b10874fcf94f663711ea84b79c42b11))
- Native macOS menu bar app ([`1842efb`](https://github.com/Vit129/agent-bridge/commit/1842efb4680ac7240530668e2fc1d091834ab118))

### Documentation
- Accounts, reset credits and menu bar ([`fc7667d`](https://github.com/Vit129/agent-bridge/commit/fc7667d0b254b53f0cf1a4b3fdb0b368eed72511))

## [1.7.0] - 2026-11-28

### Added
- Add local quota dashboard ([`b9dd0c2`](https://github.com/Vit129/agent-bridge/commit/b9dd0c2c3e0b434f9d4c24a26ccee25ede0b65d9))
- Complete native quota monitoring ([`3b5c7d1`](https://github.com/Vit129/agent-bridge/commit/3b5c7d1b30f27339c0a9733e0e2513e1b755a026))
- Divert critical delegations using cached quota ([`2c26749`](https://github.com/Vit129/agent-bridge/commit/2c26749cdcc9ec8a90b3241b1a59211af22b5a44))
- Notifications show quota, reset time and route ([`4186ae0`](https://github.com/Vit129/agent-bridge/commit/4186ae03e09ffa016b5b77d193f94f8901a92a9d))

## [1.6.6] - 2026-11-27

### Added
- Auto-select agy model by task size when unspecified ([`d403bee`](https://github.com/Vit129/agent-bridge/commit/d403bee91d01fab3b8d7c973d7721eaf60775ce7))

### Documentation
- Remove codex-plugin-cc derivation notes from README and NOTICE ([`d328df1`](https://github.com/Vit129/agent-bridge/commit/d328df18fa35569c1210a88af754d7a489a3f656))

## [1.6.5] - 2026-11-27

### Added
- Add shared quota state, route command, and cooldown tracking ([`f55bb7e`](https://github.com/Vit129/agent-bridge/commit/f55bb7e1d7a8e8b74fbf5b2c98b328f094c6e3cb))

### Fixed
- Stage the plugin manifests in release commits so hosts see the new version ([`f70ac24`](https://github.com/Vit129/agent-bridge/commit/f70ac24b9f4cd9149eee151d316fab7604e56944))

## [1.6.4] - 2026-11-24

### Added
- Show each tool agy starts as job progress via stream-json ([`31ab9ca`](https://github.com/Vit129/agent-bridge/commit/31ab9cab99dc66d9f82542e6842ceb81a69ca23d))

### Documentation
- Add Codex install and migration steps ([`7e0e79d`](https://github.com/Vit129/agent-bridge/commit/7e0e79d04aa0a01d290251260e68ce93fc8f5c60))
- Complete install, update and uninstall steps for both hosts ([`3bbb3e9`](https://github.com/Vit129/agent-bridge/commit/3bbb3e99854ce36b84c16393a13258c229ecec91))
- Order architecture and changelog sections ([`cbc89dd`](https://github.com/Vit129/agent-bridge/commit/cbc89dd082e580857bc95678c2d967fb6f6280b6))

## [1.6.3] - 2026-11-24

### Added
- Install into Codex from this repo, replacing agy-plugin-codex ([`b0fb188`](https://github.com/Vit129/agent-bridge/commit/b0fb1881c29ae97f68a5f8a1242975da1fb36a4c))

### Changed
- One skills source for both hosts (skills/ shared, cc/ and codex/ per host) ([`36fda4e`](https://github.com/Vit129/agent-bridge/commit/36fda4e647b90ceefc19a472a8f3855e2bce0462))

### Documentation
- Describe the two-host plugin, feature modules and shared skills ([`3c94d7c`](https://github.com/Vit129/agent-bridge/commit/3c94d7c6475d78519ff15945e37921f67580f1f8))

## [1.6.2] - 2026-11-24

### Fixed
- Add the 1.6.2 changelog section git-cliff skipped ([`71cfb3f`](https://github.com/Vit129/agent-bridge/commit/71cfb3f97e756cfacbffcd2ef0bd6287b621c589))

## [1.6.1] - 2026-11-24

### Changed
- Split agy-companion.mjs into feature modules ([`98d0797`](https://github.com/Vit129/agent-bridge/commit/98d0797f4afa115c04e74f13a72d37db3a086b5c))

## [1.6.0] - 2026-11-24

### Added
- Cheaper agy runs and leaner replies (--tier, output digest, --deep review, doc-to-md, media) ([`a5634dc`](https://github.com/Vit129/agent-bridge/commit/a5634dcb0ac25a08f256a99ef11086b9b2a61216))
- Hand whole test-gated tasks to agy and transfer a session to agy ([`ff720c0`](https://github.com/Vit129/agent-bridge/commit/ff720c0bf4a52e63530802a569b9b7375e12f56f))
- Record agy token usage per job so delegation cost can be measured ([`1bf0568`](https://github.com/Vit129/agent-bridge/commit/1bf0568d3e476716f61c2dc60a6f1cefc178eec1))
- Add /agy:image, /agy:research, /agy:scrape and /agy:design-review ([`c86df2b`](https://github.com/Vit129/agent-bridge/commit/c86df2b0eac568a9ab5146791675be0d323b8380))

### Changed
- Drop /agy:media, the watch plugin already covers audio and video ([`c97a1a9`](https://github.com/Vit129/agent-bridge/commit/c97a1a945296678fe94532fefae4b5f55bf0953a))

### Documentation
- Restore section separator ([`44c6922`](https://github.com/Vit129/agent-bridge/commit/44c692264142203b18fb88b74de3262d5bb2ab44))

### Fixed
- Add the missing 1.5.3 changelog section so release:check passes ([`aaada60`](https://github.com/Vit129/agent-bridge/commit/aaada60c4eca627c50ef8558bc8b79a70bc947ba))

## [1.5.3] - 2026-11-22

### Fixed
- Report signal-killed commands as failures ([`298b2f9`](https://github.com/Vit129/agent-bridge/commit/298b2f9332f2d52e1cb806f96e06826863430329))
- Reconcile stale running jobs when listing ([`343687c`](https://github.com/Vit129/agent-bridge/commit/343687caba6d782356bc932f51127514b4181967))
- Retain stderr from successful agy runs ([`43a2b93`](https://github.com/Vit129/agent-bridge/commit/43a2b931359a0eae47f8809ea29e761a08d33968))
- Surface foreground failure diagnostics ([`105f74e`](https://github.com/Vit129/agent-bridge/commit/105f74eea00907ff2c1caa8545de9926fbe36a65))

## [1.5.2] - 2026-11-22

### Documentation
- Add ARCHITECTURE.md per universal architecture rule ([`cd67fa7`](https://github.com/Vit129/agent-bridge/commit/cd67fa73e3408fca6d48fba41893ea90bfddc6a2))
- Adopt AGENTS.md as canonical instruction file ([`191422c`](https://github.com/Vit129/agent-bridge/commit/191422cd8b06164ddfc9b678620141b8d77c97d5))
- Update agent-memory location to central agent-memory-private ([`4a7c6a5`](https://github.com/Vit129/agent-bridge/commit/4a7c6a5896406430f685cd9a479bd91b806cd1d7))
- Relicense to Apache-2.0 and credit codex-plugin-cc ([`15b9ce2`](https://github.com/Vit129/agent-bridge/commit/15b9ce224e26d4a7929c202d726ae3f1839745e1))
- Credit Claude as co-developer and contributor ([`94b6566`](https://github.com/Vit129/agent-bridge/commit/94b65665f4c570287ab8addf11d825b6d474af01))
- Install and update through the marketplace ([`c823e9d`](https://github.com/Vit129/agent-bridge/commit/c823e9ddcfe03255637d10182d3dc38f75872cf2))
- Unofficial notice, changelog in CHANGELOG.md only ([`f911023`](https://github.com/Vit129/agent-bridge/commit/f911023886d6c4db347d70c68206de9d153a251e))
- Add cross-link to agy-plugin-codex ([`829fd9c`](https://github.com/Vit129/agent-bridge/commit/829fd9cda7731897333944eba2af3a65a2ee1aa8))
- Update copyright notice with co-authors ([`45b6a9e`](https://github.com/Vit129/agent-bridge/commit/45b6a9e1db672706dec101f728141e8216278dab))
- Add docs/ index per project structure standard ([#16](https://github.com/Vit129/agent-bridge/pull/16)) ([`10a9897`](https://github.com/Vit129/agent-bridge/commit/10a98972312ac60c576ab49f2532d8b5af21aa6e))
- Point agent memory path to unified-memory-vault ([#20](https://github.com/Vit129/agent-bridge/pull/20)) ([`45ed22e`](https://github.com/Vit129/agent-bridge/commit/45ed22e843f7d542f896cbdc6708852760616be8))

### Fixed
- Prefer Homebrew for the agy install hint and resolve agy off PATH ([`d2351d8`](https://github.com/Vit129/agent-bridge/commit/d2351d81ad96babf0374e2f2031fc315c2e51b2b))
- Recommend the vendor installer, not the Homebrew cask ([`7c26a7b`](https://github.com/Vit129/agent-bridge/commit/7c26a7bfd6d397774ff2b3fc2074ea6c6d6fa7cd))
- Run delegated agy outside sandbox ([#17](https://github.com/Vit129/agent-bridge/pull/17)) ([`d77b861`](https://github.com/Vit129/agent-bridge/commit/d77b861d9a6038eef1135797c45ef991db627778))
- Agy failures are reported, signal exits count as failures, background runs record their exit ([`740b3ea`](https://github.com/Vit129/agent-bridge/commit/740b3ead51475019962e17fdae1dc80a070b3527))

## [1.5.1] - 2026-09-15

### Fixed
- Add research/audit exception to scope-narrowly rule ([`74cb615`](https://github.com/Vit129/agent-bridge/commit/74cb6151030340d64e0accd33f959e7f4a00a0d7))

## [1.5.0] - 2026-08-23

### Added
- Add npm start as standard release entry point ([`3c3ddc4`](https://github.com/Vit129/agent-bridge/commit/3c3ddc4548710b908b0ecdec58652c77ddf3a1e7))
- Add --model/--effort passthrough to agy rescue/task/review, fix model-id parsing ([`887ca5b`](https://github.com/Vit129/agent-bridge/commit/887ca5b58018da932b0a5125a0adb8ee008d726e))

### Documentation
- Note agent-memory is gitignored + centrally backed up (claude-memory-private) ([`8679179`](https://github.com/Vit129/agent-bridge/commit/8679179f727f8793b6b61cde7bf6fbe2850d33d7))
- Agent-memory-private rename (was claude-memory-private) ([`375a3d1`](https://github.com/Vit129/agent-bridge/commit/375a3d1d8dee49cf67475f815060dc404e69447b))

## [1.4.0] - 2026-07-22

### Added
- Add Claude Code context layer (CLAUDE.md, .ai/, agent-memory/) ([`1fedaa8`](https://github.com/Vit129/agent-bridge/commit/1fedaa885aeda9fb77ac3ac8ae40c54ff53ee0b2))
- Hands-off plugin auto-update via SessionStart hook ([`0db8e60`](https://github.com/Vit129/agent-bridge/commit/0db8e605cfb79d4f83a2b1e64665b7d286f94bf3))
- Add agy doctor/models commands and extend task/review passthrough ([`a4bd31f`](https://github.com/Vit129/agent-bridge/commit/a4bd31f462ffc233912024f13afd43e41d30d643))
- Add --project/--new-project/--dangerously-skip-permissions passthrough and changelog command ([`4efdb57`](https://github.com/Vit129/agent-bridge/commit/4efdb57ecfe7fedddcfa3feea9c78db552aadbda))
- Check for newer git-clone version at session start, confirm before pull ([#3](https://github.com/Vit129/agent-bridge/pull/3)) ([`4e9f59c`](https://github.com/Vit129/agent-bridge/commit/4e9f59ce54ac058f957382cafcd7824617d83925))
- Add --model/--effort validation, --dry-run quota preview, agents/changelog commands to agy plugin ([`34cc2a5`](https://github.com/Vit129/agent-bridge/commit/34cc2a5205c8100780e5a8ff7a94431432d45d1b))

### Documentation
- Add Antigravity keywords and variations for search ([`0b6b863`](https://github.com/Vit129/agent-bridge/commit/0b6b8638c4ce3fff68acd77b61f2108588a14578))
- Add Antigravity search variations to README title and intro ([`60a627a`](https://github.com/Vit129/agent-bridge/commit/60a627aa684bde817b8f0b9bb15354c34e98af6b))
- Add v1.2.0 changelog entry to README ([`e9108f6`](https://github.com/Vit129/agent-bridge/commit/e9108f66bf6d2e8abbf1b5d5f3bdd2a5c5d46fdf))
- Remove Differences from codex-plugin-cc section ([`1db229f`](https://github.com/Vit129/agent-bridge/commit/1db229fe77bc5bbea6d650953f81a0dca6e64cc2))
- Add MIT LICENSE, SECURITY.md, and license section in README ([`9c1c9dc`](https://github.com/Vit129/agent-bridge/commit/9c1c9dcb3def5ff1f5a16230cfccef8948934500))
- Caveman-compress CLAUDE.md to cut input tokens ([`04a5ce7`](https://github.com/Vit129/agent-bridge/commit/04a5ce786af053eed90925375eaa2c1a32e774c5))

## [1.1.0] - 2026-05-28

### Added
- Upgrade agy plugin to v2.0.0 — full feature parity with codex-plugin-cc ([`c9d9c3b`](https://github.com/Vit129/agent-bridge/commit/c9d9c3b09413ddb6820ebf0031c4fa7e26a2147c))

### Documentation
- Update README for v1.1.0 — full command reference and architecture ([`72496f4`](https://github.com/Vit129/agent-bridge/commit/72496f4e8f23a5ea2d66b854bd226e526e190905))
- Add v1.1.0 changelog and release notes to README ([`32bc5bc`](https://github.com/Vit129/agent-bridge/commit/32bc5bc605ebe9114d4d249a86de128e4c031cd0))

## [1.0.0] - 2026-05-27

### Added
- Agy Claude Code plugin with rescue subagent, companion script, and skills ([`8569a2e`](https://github.com/Vit129/agent-bridge/commit/8569a2ee5565b3469243c4cb516ca25e3adf2589))

### Documentation
- Rewrite README for public release — correct install command, all 3 commands documented ([`e48ea01`](https://github.com/Vit129/agent-bridge/commit/e48ea01aed7e52b0cf8127fd5e569f2446ab7594))
- Fix agy CLI install commands — curl script, not npm package ([`da11d59`](https://github.com/Vit129/agent-bridge/commit/da11d59bd5d6468477a455548a8ed07b01153343))
- Improve /agy:agy example to reflect general code use case ([`e851d3d`](https://github.com/Vit129/agent-bridge/commit/e851d3d572187e4c6a633f63a7d9c4003f8427c5))

### Fixed
- Use agy:agy-rescue subagent type (not cc-agy-plugin:agy-rescue) ([`986d9ed`](https://github.com/Vit129/agent-bridge/commit/986d9ed423595ebccf22671e00d96f75eb1dfd16))

