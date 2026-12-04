import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { PS_ARGS, classifyProcess, collectProviderProcStats } from '../apps/agent-usage/provider-processes.mjs';
import { PROC_STATS_INTERVAL_MS, procStatsLine } from '../apps/agent-usage/view-model.mjs';
import { startServer } from '../apps/agent-usage/server.mjs';

// pid ppid %cpu rss(KiB) args — the shape of `ps -A -o pid=,ppid=,%cpu=,rss=,args=`.
const fixture = [
  '    1     0  0.0   1000 /sbin/launchd',
  // Claude desktop app with helpers, plus a CLI session with a bg child.
  '  100     1  2.0 102400 /Applications/Claude.app/Contents/MacOS/Claude',
  '  101   100  9.8 204800 /Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer) --type=renderer',
  '  102   100  0.2  10240 /Applications/Claude.app/Contents/Helpers/disclaimer',
  '  110     1  1.0  51200 /Users/me/.local/bin/claude',
  '  111   110  0.5  20480 claude bg-pty-host',
  // agy CLI + Antigravity app; Gemini.app must not count anywhere.
  '  200     1  1.5  40960 /Users/me/.local/bin/agy',
  '  210     1  0.5  30720 /Applications/Antigravity.app/Contents/MacOS/Antigravity',
  '  220     1  7.0 409600 /Applications/Gemini.app/Contents/MacOS/Gemini',
  '  221   220  3.0 102400 /Applications/Gemini.app/Contents/Helpers/crashpad_handler',
  // Codex daemon with a codex child (same provider: counted once, not a second root).
  '  300     1  0.3  20480 /Users/me/.codex/packages/app-server-daemon/releases/0.174.0-aarch64-apple-darwin/bin/codex',
  '  301   300  0.1  10240 /Users/me/.codex/packages/app-server-daemon/releases/0.174.0-aarch64-apple-darwin/bin/codex-code-mode-host',
  // Copilot: plain CLI, DeepSeek-model CLI, and the VS Code language server.
  '  400     1  1.2  61440 /Users/me/.volta/tools/image/packages/@github/copilot/lib/node_modules/@github/copilot/node_modules/@github/copilot-darwin-arm64/copilot',
  '  410     1  0.4  30720 /Users/me/.volta/tools/image/packages/@github/copilot/lib/node_modules/@github/copilot/node_modules/@github/copilot-darwin-arm64/copilot --model deepseek --reasoning-effort high',
  '  420   419  3.0 81920 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) /Users/me/.vscode/extensions/github.copilot-chat-0.40.0/dist/copilot-language-server --stdio',
  '  419     1  5.0 307200 /Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  '  500     1 50.0 999999 /usr/bin/unrelated-process',
].join('\n');

const runnerFor = (stdout, calls = []) => (command, args) => {
  calls.push([command, args]);
  return { status: 0, stdout, stderr: '' };
};

const MiB = 1024 * 1024;

test('[TC-AGU-122][BE-UT] PS_ARGS reads pid, ppid, cpu, rss and full args from every process', () => {
  assert.deepEqual(PS_ARGS, ['-A', '-o', 'pid=,ppid=,%cpu=,rss=,args=']);
});

test('[TC-AGU-123][BE-UT] classifyProcess maps each known executable to its provider and ignores Gemini.app', () => {
  const cases = [
    ['/Applications/Claude.app/Contents/MacOS/Claude', 'claude'],
    ['/Users/me/.local/bin/claude', 'claude'],
    ['/Users/me/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude', 'claude'],
    ['/Users/me/.local/bin/agy', 'agy'],
    ['/Applications/Antigravity.app/Contents/MacOS/Antigravity', 'agy'],
    ['/Applications/Gemini.app/Contents/MacOS/Gemini', null],
    ['/Users/me/.codex/packages/app-server-daemon/releases/1/bin/codex', 'codex'],
    ['/Users/me/.volta/x/@github/copilot-darwin-arm64/copilot', 'copilot-cli'],
    ['/Users/me/.volta/x/@github/copilot-darwin-arm64/copilot --model deepseek', 'copilot-deepseek'],
    ['/Users/me/.local/bin/copilot-deepseek -p hi', 'copilot-deepseek'],
    ['Code Helper (Plugin) /Users/me/.vscode/extensions/github.copilot-chat-0.40.0/dist/copilot-language-server --stdio', 'copilot-vscode'],
    ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron', null],
    ['/usr/bin/unrelated-process', null],
  ];
  for (const [args, expected] of cases) assert.equal(classifyProcess(args), expected, args);
});

test('[TC-AGU-124][BE-BL] Claude sums the desktop app, its helpers and every CLI session, each process once', async () => {
  const { providers } = await collectProviderProcStats({ run: runnerFor(fixture), now: () => 5 });
  const claude = providers.claude;
  assert.equal(claude.running, true);
  assert.equal(claude.processCount, 5);
  assert.equal(claude.cpuPercent, 13.5);
  assert.equal(claude.rssBytes, (102400 + 204800 + 10240 + 51200 + 20480) * 1024);
  assert.match(claude.top.name, /Claude Helper \(Renderer\)/);
  assert.equal(claude.top.cpuPercent, 9.8);
});

test('[TC-AGU-125][BE-BL] agy counts the CLI and Antigravity.app; Gemini.app is not counted anywhere', async () => {
  const { providers } = await collectProviderProcStats({ run: runnerFor(fixture) });
  assert.equal(providers.agy.processCount, 2);
  assert.equal(providers.agy.cpuPercent, 2);
  const total = Object.values(providers).reduce((sum, p) => sum + (p.processCount ?? 0), 0);
  assert.equal(total, 5 + 2 + 2 + 3, 'Gemini.app, VS Code itself and unrelated processes stay out');
});

test('[TC-AGU-126][BE-BL] a matched child of a matched parent of the same provider is counted once', async () => {
  const { providers } = await collectProviderProcStats({ run: runnerFor(fixture) });
  assert.equal(providers.codex.processCount, 2);
  assert.equal(providers.codex.cpuPercent, 0.4);
  assert.equal(providers.codex.rssBytes, 30720 * 1024);
});

test('[TC-AGU-127][BE-BL] Copilot shows CLI, VS Code and DeepSeek parts and their total', async () => {
  const { providers } = await collectProviderProcStats({ run: runnerFor(fixture) });
  const { copilot } = providers;
  assert.equal(copilot.processCount, 3);
  assert.equal(copilot.cpuPercent, 4.6);
  assert.equal(copilot.parts.cli.cpuPercent, 1.2);
  assert.equal(copilot.parts.deepseek.cpuPercent, 0.4);
  assert.equal(copilot.parts.vscode.cpuPercent, 3);
  assert.equal(copilot.parts.vscode.rssBytes, 81920 * 1024);
});

test('[TC-AGU-128][BE-BL] a provider with no process is reported as not running', async () => {
  const { providers } = await collectProviderProcStats({ run: runnerFor('    1     0  0.0   1000 /sbin/launchd\n') });
  for (const name of ['claude', 'agy', 'codex', 'copilot']) {
    assert.equal(providers[name].running, false, name);
    assert.equal(providers[name].processCount, 0, name);
  }
  assert.equal(procStatsLine(providers.claude).state, 'off');
});

test('[TC-AGU-129][BE-BL] a failing ps returns an error result instead of throwing', async () => {
  const failing = () => ({ status: 1, stdout: '', stderr: 'boom', error: new Error('ENOENT') });
  const result = await collectProviderProcStats({ run: failing });
  assert.equal(typeof result.error, 'string');
  assert.equal(procStatsLine(undefined, { error: result.error }).state, 'error');
});

test('[TC-AGU-130][BE-UT] procStatsLine formats CPU, RAM and process count, and names the heaviest process', () => {
  const line = procStatsLine({ running: true, cpuPercent: 14.2, rssBytes: 1.8 * 1024 * MiB, processCount: 23, top: { name: 'Claude Helper (Renderer)', cpuPercent: 9.8 } });
  assert.equal(line.state, 'running');
  assert.match(line.text, /CPU 14\.2%/);
  assert.match(line.text, /RAM 1\.8 GB/);
  assert.match(line.text, /23 processes/);
  assert.match(line.title, /Claude Helper \(Renderer\).*9\.8%/);
  const copilot = procStatsLine({ running: true, cpuPercent: 4.6, rssBytes: 168 * MiB, processCount: 3, top: { name: 'copilot', cpuPercent: 3 },
    parts: { cli: { running: true, cpuPercent: 1.2, rssBytes: 60 * MiB, processCount: 1 }, vscode: { running: true, cpuPercent: 3, rssBytes: 80 * MiB, processCount: 1 },
      deepseek: { running: false, cpuPercent: 0, rssBytes: 0, processCount: 0 } } });
  assert.match(copilot.detail, /CLI 1\.2%/);
  assert.match(copilot.detail, /VS Code 3%/);
  assert.match(copilot.detail, /DeepSeek/);
});

test('[TC-AGU-131][BE-IT] GET /api/proc-stats returns all four providers from a single ps call', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agu-proc-'));
  const calls = [];
  const env = { AGENT_USAGE_STATE_DIR: directory, AI_QUOTA_DIR: directory, HOME: directory };
  const server = await startServer({ port: 0, env, procRunner: runnerFor(fixture, calls), probeQuota: async () => null });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/proc-stats`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body.providers).sort(), ['agy', 'claude', 'codex', 'copilot']);
    assert.equal(typeof body.capturedAt, 'number');
    assert.equal(calls.filter(([command]) => command === 'ps').length, 1);
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
    await rm(directory, { recursive: true, force: true });
  }
});

test('[TC-AGU-132][BE-IT] GET /api/proc-stats answers 200 with an error when ps fails', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agu-proc-'));
  const env = { AGENT_USAGE_STATE_DIR: directory, AI_QUOTA_DIR: directory, HOME: directory };
  const server = await startServer({ port: 0, env, procRunner: () => ({ status: 1, stdout: '', error: new Error('no ps') }), probeQuota: async () => null });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/proc-stats`);
    assert.equal(response.status, 200);
    assert.equal(typeof (await response.json()).error, 'string');
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
    await rm(directory, { recursive: true, force: true });
  }
});

test('[TC-AGU-133][FE-UT] the dashboard polls /api/proc-stats every minute and keeps the account email above the CPU/RAM line', () => {
  assert.equal(PROC_STATS_INTERVAL_MS, 60_000);
  const source = readFileSync(new URL('../apps/agent-usage/ui/dashboard.mjs', import.meta.url), 'utf8');
  assert.match(source, /\/api\/proc-stats/);
  assert.match(source, /PROC_STATS_INTERVAL_MS/);
  const row = source.slice(source.indexOf('function renderRow'));
  const body = row.slice(0, row.indexOf('\n}'));
  const html = body.slice(body.indexOf('return'));
  assert.ok(html.indexOf('${login}') !== -1, 'renderRow still renders the login');
  assert.ok(html.indexOf('${login}') < html.indexOf('proc'), 'email comes before the CPU/RAM line');
});
