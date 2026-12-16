import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildQuotaRows, forecastResetChecks, planQuotaAlerts, levelFor, defaultSettings } from '../apps/agent-usage/quota.mjs';
import { aggregateCalls, normalizeAgyCall, normalizeClaudeCall, normalizeCopilotCall, readModelCalls, recentProviderActivity } from '../apps/agent-usage/usage.mjs';
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { jobCheck } from '../apps/agent-usage/job-check.mjs';
import { resolveRouteThresholds } from '../plugins/agy/scripts/lib/quota-route.mjs';
import { startServer } from '../apps/agent-usage/server.mjs';
import { createLiveQuotaReader } from '../apps/agent-usage/live-quota.mjs';
import { parseAgyQuota, parseCodexQuota, parseCopilotQuota } from '../apps/agent-usage/provider-quota.mjs';

const resetAt = 1795791300;
const live = remaining => ({ state: 'live', resetsAt: resetAt, effectiveRemainingPct: remaining });
const sample = (five, week) => buildQuotaRows({
  claude: { pools: { default: { '5h': five, '7d': week } } },
}, defaultSettings);

test('[TC-AGU-12][BE-IT] checks the persisted switch before terminal startup for each provider', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-startup-'));
  const cli = fileURLToPath(new URL('../apps/agent-usage/cli.mjs', import.meta.url));
  const run = promisify(execFile);
  const providers = { claude: false, agy: false, copilot: false, codex: false };
  // This case owns the settings gate. A real HTTP timeout also exercises startup
  // retries, where a second process can probe the same address after EADDRINUSE.
  const fakeHealth = `data:text/javascript,${encodeURIComponent(`
    globalThis.fetch = async url => {
      if (new URL(url).pathname !== '/health') throw new Error('Unexpected URL: ' + url);
      console.log('health probe');
      return { ok: true, json: async () => ({ service: 'agent-usage' }) };
    };
  `)}`;
  const env = { ...process.env, HOME: directory, AGENT_USAGE_STATE_DIR: directory };
  const invoke = (...args) => run(process.execPath, ['--import', fakeHealth, cli, ...args, '--allow-worktree'], { env });
  const save = selected => writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...defaultSettings, providers: selected }));
  try {
    await save(providers);
    for (const provider of Object.keys(providers)) {
      assert.equal((await invoke('on-provider-start', provider)).stdout, '');
    }
    for (const provider of Object.keys(providers)) {
      await save({ ...providers, [provider]: true });
      assert.equal((await invoke('on-provider-start', provider)).stdout, 'health probe\n');
    }
    await assert.rejects(invoke('on-provider-start', 'unrecognized'), /Unknown provider/);
    await save(providers);
    assert.equal((await invoke('ensure-running', '--quiet')).stdout, 'health probe\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('[TC-AGU-01][BE-UT] forecasts the next six five-hour checks across midnight', () => {
  const anchor = Date.parse('2026-11-27T20:55:00+07:00');
  const actual = forecastResetChecks(anchor, 6).map(value => new Date(value).toISOString());
  assert.deepEqual(actual, [1, 2, 3, 4, 5, 6].map(n => new Date(anchor + n * 18_000_000).toISOString()));
  assert.equal(actual[0], '2026-11-27T18:55:00.000Z');
});

test('[TC-AGU-02][BE-BL] labels inclusive quota thresholds and bases capacity on the tighter fresh window', () => {
  assert.deepEqual([81, 80, 61, 60, 31, 30, null].map(value => levelFor(value, defaultSettings)), ['healthy', 'watch', 'watch', 'low', 'low', 'critical', 'unknown']);
  assert.equal(sample(live(72), live(26))[0].capacity, 5);
  assert.equal(sample(live(72), { ...live(26), state: 'aging' })[0].capacity, null);
});

test('[TC-AGU-03][BE-BL] sends one alert for the highest crossed level per confirmed window cycle', () => {
  const baseline = planQuotaAlerts(sample(live(90), live(90)), {});
  assert.equal(baseline.alerts.length, 0);
  const crossing = planQuotaAlerts(sample(live(30), live(60)), baseline.state);
  assert.deepEqual(crossing.alerts.map(alert => alert.level), ['critical', 'low']);
  const duplicate = planQuotaAlerts(sample(live(29), live(59)), crossing.state);
  assert.equal(duplicate.alerts.length, 0);
  const stale = planQuotaAlerts(sample(live(28), { ...live(30), state: 'aging' }), duplicate.state);
  assert.equal(stale.alerts.length, 0);
  const newCycle = planQuotaAlerts(sample({ ...live(95), resetsAt: resetAt + 18_000 }, live(59)), stale.state);
  assert.equal(planQuotaAlerts(sample({ ...live(79), resetsAt: resetAt + 18_000 }, live(59)), newCycle.state).alerts[0].level, 'watch');
});

test('[TC-AGU-152][BE-BL] sends a reset notification once per window (5h, 7d, monthly) when a new cycle starts at 100%', () => {
  const copilotRow = (remaining, resetsAt) => ({
    provider: 'copilot', pool: 'premium', label: 'GitHub Copilot',
    windows: [{ short: 'monthly', state: 'live', remaining, resetsAt, level: levelFor(remaining, defaultSettings) }],
  });
  const rowsBefore = [...sample(live(25), live(40)), copilotRow(50, resetAt)];
  const initial = planQuotaAlerts(rowsBefore, {}, { now: resetAt * 1000 - 1000 });
  assert.equal(initial.alerts.length, 0);

  const afterResetTime = resetAt * 1000 + 5000;
  const rowsReset = [
    ...sample({ ...live(100), resetsAt: resetAt + 18_000 }, { ...live(100), resetsAt: resetAt + 604_800 }),
    copilotRow(100, resetAt + 2_592_000),
  ];
  const resetAlerts = planQuotaAlerts(rowsReset, initial.state, { now: afterResetTime });
  assert.deepEqual(resetAlerts.alerts.map(a => a.message), [
    'Claude Code 5h: reset to 100%.',
    'Claude Code 7d: reset to 100%.',
    'GitHub Copilot monthly: reset to 100%.',
  ]);

  // No duplicate on subsequent poll in same cycle; suppressed when thresholdWarnings is false or baseline is true.
  assert.equal(planQuotaAlerts(rowsReset, resetAlerts.state, { now: afterResetTime + 15_000 }).alerts.length, 0);
  assert.equal(planQuotaAlerts(rowsReset, initial.state, { now: afterResetTime, thresholdWarnings: false }).alerts.length, 0);
  assert.equal(planQuotaAlerts(rowsReset, initial.state, { now: afterResetTime, baseline: true }).alerts.length, 0);
});

test('[TC-AGU-164][BE-BL] reset alerts identify each account by login and fire when resetsAt becomes null at 100%', () => {
  const agyRow = (accountId, login, remaining, resetsAt) => ({
    provider: 'agy',
    pool: 'gemini',
    label: accountId ? 'Antigravity · Gemini · Preserved account' : 'Antigravity · Gemini',
    ...(accountId ? { accountId } : {}),
    login,
    windows: [{ short: '5h', state: 'live', remaining, resetsAt, level: levelFor(remaining, defaultSettings) }],
  });
  const before = [
    agyRow(null, 'active@example.com', 50, resetAt),
    agyRow('acc-2', 'preserved@example.com', 10, resetAt + 60),
  ];
  const initial = planQuotaAlerts(before, {}, { now: resetAt * 1000 - 1000 });
  assert.equal(initial.alerts.length, 0);

  // Active account resets with null resetsAt (100% unused), preserved account resets with a new resetsAt.
  const after = [
    agyRow(null, 'active@example.com', 100, null),
    agyRow('acc-2', 'preserved@example.com', 100, resetAt + 18_060),
  ];
  const resetAlerts = planQuotaAlerts(after, initial.state, { now: resetAt * 1000 + 120_000 });
  assert.deepEqual(resetAlerts.alerts.map(a => a.message), [
    'Antigravity · Gemini (active@example.com) 5h: reset to 100%.',
    'Antigravity · Gemini · Preserved account (preserved@example.com) 5h: reset to 100%.',
  ]);
  // No duplicate when staying at 100% with null resetsAt, and no spurious reset when usage starts later.
  assert.equal(planQuotaAlerts(after, resetAlerts.state, { now: resetAt * 1000 + 180_000 }).alerts.length, 0);
  const started = [
    agyRow(null, 'active@example.com', 98, resetAt + 18_000),
    agyRow('acc-2', 'preserved@example.com', 100, resetAt + 18_060),
  ];
  assert.equal(planQuotaAlerts(started, resetAlerts.state, { now: resetAt * 1000 + 240_000 }).alerts.length, 0);
});

test('[TC-AGU-48][BE-BL] sends an opt-in pace warning once per fresh quota window independently of threshold warnings', () => {
  const now = resetAt * 1000 - 9_000_000;
  const options = { now, thresholdWarnings: false, paceWarnings: true };
  const weekly = { ...live(90), resetsAt: resetAt + 86_400 };
  const baseline = planQuotaAlerts(sample(live(80), weekly), {}, options);
  assert.deepEqual(baseline.alerts, []);
  const stale = planQuotaAlerts(sample({ ...live(49), state: 'aging' }, weekly), baseline.state, options);
  assert.deepEqual(stale.alerts, []);
  const atPace = planQuotaAlerts(sample(live(50), weekly), baseline.state, options);
  assert.deepEqual(atPace.alerts, []);
  const behind = planQuotaAlerts(sample(live(49), weekly), atPace.state, options);
  assert.equal(behind.alerts.length, 1);
  assert.match(behind.alerts[0].message, /running out ahead of reset/);
  assert.deepEqual(planQuotaAlerts(sample(live(20), weekly), behind.state, options).alerts, []);
  assert.deepEqual(planQuotaAlerts(sample(live(20), weekly), baseline.state, { ...options, paceWarnings: false }).alerts, []);
});

test('[TC-AGU-04][BE-BL] counts transcript calls once, filters time windows and keeps unavailable timing unknown', () => {
  const now = Date.parse('2026-11-27T21:00:00+07:00');
  const claude = normalizeClaudeCall({ type: 'assistant', timestamp: new Date(now).toISOString(), requestId: 'test', message: { model: 'claude-test', id: 'msg-test', usage: { input_tokens: 3, cache_read_input_tokens: 10, output_tokens: 2 } } });
  const agy = normalizeAgyCall({ type: 'PLANNER_RESPONSE', created_at: new Date(now - 15 * 86_400_000).toISOString(), status: 'DONE', step_index: 10, model: 'gemini-test', input_tokens: 9, output_tokens: 1 }, 'conversation-test');
  assert.equal(aggregateCalls([claude, claude, agy], 7, now)[0].tokens, 15);
  const monthly = aggregateCalls([claude, claude, agy], 30, now);
  assert.equal(monthly.length, 2);
  assert.equal(monthly[0].calls, 1);
  assert.equal(monthly[0].avgMs, null);
});

test('[TC-AGU-05][BE-IT] serves local quota, persists notification state and records a due reset check without a browser', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-test-'));
  const directory = path.join(root, 'state');
  const quotaDirectory = path.join(root, 'quota');
  await mkdir(quotaDirectory);
  await mkdir(directory);
  const time = Date.parse('2026-11-28T01:55:00+07:00');
  const expires = time / 1000 + 18_000;
  const fixture = remaining => writeFile(path.join(quotaDirectory, 'claude.json'), JSON.stringify({
    captured_at: time / 1000,
    pools: { default: { '5h': { remaining_pct: remaining, resets_at: expires }, '7d': { remaining_pct: 84, resets_at: expires + 86_400 } } },
  }));
  const options = {
    port: 0,
    env: { AGENT_USAGE_STATE_DIR: directory, AI_QUOTA_DIR: quotaDirectory },
    now: () => time,
    probeQuota: async () => null,
  };
  const events = [];
  options.notify = async alert => { events.push(alert); };
  let server;
  const close = () => new Promise(resolve => {
    if (!server) { resolve(); return; }
    server.close(resolve);
    server.closeAllConnections?.();
  });
  try {
    await fixture(95);
    await writeFile(path.join(directory, 'schedule.json'), JSON.stringify({ anchor: time - 18_000_000, times: [time] }));
    server = await startServer(options);
    const base = () => `http://127.0.0.1:${server.address().port}`;
    const quota = () => fetch(`${base()}/api/quota`).then(response => response.json());
    assert.equal((await quota()).checks[time].checkedAt, time);
    await fixture(28);
    assert.equal((await quota()).quota[0].windows[0].level, 'critical');
    assert.equal(events.length, 2);
    assert.match(events[0].message, /Scheduled quota check .*Claude Code 5h \d+%/);
    assert.equal(events[1].short, '5h');
    assert.match(events[1].message, /5h: 28% remaining \(critical\)/);
    assert.equal((await fetch(`${base()}/health`, { headers: { Origin: 'https://example.invalid' } })).status, 403);
    await close();
    server = await startServer(options);
    await quota();
    assert.equal(events.length, 2);
    const settings = await fetch(`${base()}/api/settings`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...defaultSettings, target: 9 }),
    });
    assert.equal((await settings.json()).settings.target, 9);
    assert.equal(events.length, 2);
    const notify = await fetch(`${base()}/api/notifications/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    assert.deepEqual(await notify.json(), { sent: true });
    assert.match(events[2].message, /Test notification · Claude Code 5h \d+%/);
    assert.equal(events[2].sound, undefined);
    const putSettings = values => fetch(`${base()}/api/settings`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values),
    });
    const original = (await quota()).settings;
    assert.equal((await putSettings({ ...original, autoRoute: 'off' })).status, 400);
    assert.equal((await putSettings({ ...original, titleProviders: { claude: false } })).status, 400);
    const update = { ...original, titleProviders: { ...original.titleProviders, claude: false },
      thresholdWarnings: false, paceWarnings: true, resetCreditReminders: false, notificationSound: true, autoRoute: false };
    const saved = await putSettings(update).then(response => response.json());
    assert.deepEqual(saved.settings, update);
    assert.equal(saved.quota[0].provider, 'claude', 'title visibility is independent of quota monitoring');
    assert.deepEqual(saved.routes, {
      claudeToAgy: { requested: 'agy', target: 'agy', reason: 'Auto-Route is off.', routeStatus: 'Off' },
      agyToClaude: { requested: 'claude', target: 'claude', reason: 'Auto-Route is off.', routeStatus: 'Off' },
    });
    assert.equal(await readFile(path.join(directory, 'route-off'), 'utf8'), '');
    await close();
    server = await startServer(options);
    assert.deepEqual((await quota()).settings, update);
    const { titleProviders, thresholdWarnings, paceWarnings, resetCreditReminders, notificationSound, autoRoute, ...legacy } = original;
    const legacySaved = await putSettings({ ...legacy, target: 8 }).then(response => response.json());
    assert.deepEqual(legacySaved.settings, { ...update, target: 8 }, 'legacy clients preserve additive preferences');
    await fetch(`${base()}/api/notifications/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    assert.equal(events.at(-1).sound, true);
    const enabled = await putSettings({ ...legacySaved.settings, autoRoute: true }).then(response => response.json());
    assert.equal(enabled.settings.autoRoute, true);
    assert.notEqual(enabled.routes.claudeToAgy.reason, 'Auto-Route is off.');
    await assert.rejects(readFile(path.join(directory, 'route-off')), { code: 'ENOENT' });
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
});

test('[TC-AGU-06][BE-UT] selects native Gemini windows and derives the Copilot reset from its monthly cycle despite observation time in resetDate', () => {
  const now = Date.parse('2026-11-27T21:00:00+07:00');
  const reset = new Date(now + 60_000).toISOString();
  const report = { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets: [
    { id: 'gemini-5h', remaining_fraction: 0.8, reset_time: reset },
    { id: 'gemini-weekly', remaining_fraction: 0.49, reset_time: reset },
    { id: '3p-5h', remaining_fraction: 1 },
  ] }] } } };
  assert.equal(parseAgyQuota(report, now).windows['5h'].remaining, 80);
  assert.equal(parseAgyQuota(report, now).windows['7d'].remaining, 49);
  const copilot = parseCopilotQuota({ quotaSnapshots: { premium_interactions: { remainingPercentage: 21.2, resetDate: new Date(now).toISOString() } } }, now);
  assert.equal(copilot.windows.monthly.remaining, 21.2);
  assert.equal(copilot.windows.monthly.resetsAt, 1796083200);
  assert.equal(copilot.windows.monthly.cycle, '2026-11');
});

test('[TC-AGU-07][BE-IT] uses one configurable refresh interval for all providers and preserves the latest measured data', async () => {
  let now = Date.parse('2026-11-27T21:00:00+07:00');
  const attempts = [];
  const read = createLiveQuotaReader({ now: () => now, env: { AI_QUOTA_DIR: '/path-that-does-not-exist-for-agent-usage-test' }, probe: async provider => {
    attempts.push(provider);
    const resetsAt = (now + 600_000) / 1000;
    const windows = provider === 'copilot' ? { monthly: { remaining: 21, resetsAt: null } } : { '5h': { remaining: 80, resetsAt }, '7d': { remaining: 50, resetsAt } };
    return { captured: now, windows };
  } });
  const initial = await read({ ...defaultSettings, refreshMinutes: 30 });
  assert.equal(initial[0].windows[0].remaining, 80);
  assert.equal(initial[0].windows[1].source, 'claude-cli');
  assert.equal(initial[2].windows[0].remaining, 21);
  assert.equal(initial[0].capacity, 10);
  assert.deepEqual(attempts, ['claude', 'agy', 'copilot']);
  now += 90_000;
  await read({ ...defaultSettings, refreshMinutes: 30 });
  assert.equal(attempts.length, 3);
  await read({ ...defaultSettings, refreshMinutes: 1 });
  assert.deepEqual(attempts.slice(3), ['claude', 'agy', 'copilot']);
});

test('[TC-AGU-08][BE-UT] includes Copilot transcript model calls and recorded duration', () => {
  const now = Date.parse('2026-11-27T21:00:00+07:00');
  const record = { type: 'session.usage_record', timestamp: new Date(now).toISOString(), id: 'copilot-test', data: { usage: {
    model: 'claude-haiku-5.5', inputTokens: 10, outputTokens: 3, cacheReadTokens: 8, duration: 1200,
  } } };
  const models = aggregateCalls([normalizeCopilotCall(record)], 7, now);
  assert.deepEqual(models[0], { provider: 'copilot', model: 'claude-haiku-5.5', calls: 1, tokens: 13, okPct: null, avgMs: 1200 });
});

test('[TC-AGU-09][BE-IT] persists provider switches and skips quota, alerts and history for disabled providers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-providers-test-'));
  const time = Date.parse('2026-11-28T01:55:00+07:00');
  const sessions = path.join(root, 'copilot', 'session-state', 'example');
  await mkdir(sessions, { recursive: true });
  await writeFile(path.join(sessions, 'events.jsonl'), JSON.stringify({
    type: 'session.usage_record', timestamp: new Date(time).toISOString(), id: 'switch-test',
    data: { usage: { model: 'copilot-test', inputTokens: 32, outputTokens: 4 } },
  }));
  const attempts = [];
  const alerts = [];
  let now = time;
  let remaining = 95;
  const options = {
    port: 0,
    env: {
      AGENT_USAGE_STATE_DIR: root, AI_QUOTA_DIR: root, CLAUDE_CONFIG_DIR: root,
      AGY_HOME: root, COPILOT_HOME: path.join(root, 'copilot'), CODEX_HOME: root,
    },
    now: () => now,
    notify: async alert => { alerts.push(alert); },
    probeQuota: async provider => {
      attempts.push(provider);
      if (provider === 'copilot') return { captured: now, windows: { monthly: { remaining, resetsAt: null, cycle: '2026-11' } } };
      const window = { remaining, resetsAt: time / 1000 + 18_000 };
      return { captured: now, windows: { '5h': window, '7d': window } };
    },
  };
  let server;
  const close = async () => {
    if (!server) return;
    const closing = new Promise(resolve => server.close(resolve));
    server.closeAllConnections?.();
    await closing;
    server = undefined;
  };
  const request = (endpoint, data) => fetch(`http://127.0.0.1:${server.address().port}${endpoint}`, data);
  const get = endpoint => request(endpoint).then(response => response.json());
  const save = providers => request('/api/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...defaultSettings, providers }),
  });
  const allOff = { claude: false, agy: false, copilot: false, codex: false };
  const mixed = { ...allOff, copilot: true, codex: true };
  try {
    await writeFile(path.join(root, 'settings.json'), JSON.stringify({ watch: 75, refreshMinutes: 7 }));
    server = await startServer(options);
    const initial = await get('/api/quota');
    assert.equal(initial.settings.watch, 75);
    assert.equal(initial.settings.refreshMinutes, 7);
    assert.deepEqual(initial.quota.map(row => row.provider), ['claude', 'agy', 'copilot']);
    assert.deepEqual((await get('/api/models?days=7')).models.map(row => row.provider), ['copilot']);
    assert.equal((await save({ ...allOff, copilot: 'false' })).status, 400);
    const disabled = await save(allOff);
    assert.equal(disabled.status, 200);
    assert.deepEqual((await disabled.json()).quota, []);
    assert.deepEqual((await get('/api/models?days=7')).models, []);
    remaining = 25;
    now += 600_000;
    await get('/api/quota');
    assert.deepEqual(attempts, ['claude', 'agy', 'copilot']);
    assert.deepEqual(alerts, []);
    assert.deepEqual((await get('/api/quota')).settings.providers, allOff);
    const enabled = await save(mixed);
    assert.equal(enabled.status, 200);
    assert.deepEqual((await enabled.json()).quota.map(row => row.provider), ['copilot', 'codex']);
    assert.deepEqual(attempts.slice(3), ['copilot', 'codex']);
    assert.deepEqual(alerts, []);
    assert.deepEqual((await get('/api/models?days=30')).models.map(row => row.provider), ['copilot']);
    await close();
    server = await startServer(options);
    assert.deepEqual((await get('/api/quota')).settings.providers, mixed);
    assert.deepEqual(attempts.slice(5), ['copilot', 'codex']);
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
});

test('[TC-AGU-10][BE-UT] maps Codex quota windows by duration and rejects unavailable or expired snapshots', () => {
  const now = Date.parse('2026-11-28T01:55:00+07:00');
  const resetsAt = now / 1000 + 1800;
  const windows = parseCodexQuota({ rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: null },
    secondary: { usedPercent: 40, windowDurationMins: 300, resetsAt },
  } } }, now).windows;
  assert.deepEqual(windows, { '5h': { remaining: 60, resetsAt }, '7d': { remaining: 50, resetsAt: null } });
  assert.equal(parseCodexQuota({ rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: now / 1000 } } }, now), null);
  assert.equal(parseCodexQuota(null, now), null);
});

test('[TC-AGU-11][BE-IT] aggregates recorded Codex turns without counting repeated cumulative usage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-codex-history-'));
  try {
    const time = Date.parse('2026-11-28T01:55:00+07:00');
    const timeline = path.join(root, 'sessions', '2026', '11', '28');
    await mkdir(timeline, { recursive: true });
    const timestamp = new Date(time).toISOString();
    const record = (type, payload) => JSON.stringify({ timestamp, type, payload });
    const event = (type, extra) => record('event_msg', { type, ...extra });
    const usage = (total, last) => event('token_count', { info: {
      total_token_usage: { total_tokens: total }, last_token_usage: { total_tokens: last },
    } });
    await writeFile(path.join(timeline, 'rollout-example.jsonl'), [
      usage(100, 20),
      record('turn_context', { turn_id: 'one', model: 'codex-test' }),
      usage(110, 10), usage(110, 10), usage(130, 20),
      event('task_complete', { turn_id: 'one', duration_ms: 400 }),
      record('turn_context', { turn_id: 'two', model: 'codex-test' }),
      usage(135, 5),
      event('turn_aborted', { turn_id: 'two', duration_ms: 100 }),
    ].join('\n'));
    const calls = await readModelCalls({ env: { CODEX_HOME: root }, providers: ['codex'], now: time });
    assert.deepEqual(aggregateCalls(calls, 7, time), [
      { provider: 'codex', model: 'codex-test', calls: 2, tokens: 35, okPct: 50, avgMs: 250 },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[TC-AGU-13][BE-IT] skips fresh cache and rate-limits probes for missing, expired and aging windows', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = 1_800_000_000_000;
  const settings = { ...defaultSettings, providers: { claude: true, agy: false, copilot: false, codex: false } };
  const attempts = [];
  const reader = createLiveQuotaReader({ env: { AI_QUOTA_DIR: directory }, now: () => time, probe: async provider => {
    attempts.push(provider);
    return null;
  } });
  const write = (other = { remaining_pct: 80, resets_at: time / 1000 + 600 }, age = 0) => {
    const windows = { '5h': { remaining_pct: 90, resets_at: time / 1000 + 600 }, '7d': other };
    return writeFile(path.join(directory, 'claude.json'), JSON.stringify({ captured_at: time / 1000 - age, pools: { default: windows } }));
  };
  await write();
  assert.ok((await reader(settings))[0].windows.every(window => window.state === 'live'));
  assert.deepEqual(attempts, []);
  await write(null);
  await reader(settings);
  await reader(settings);
  assert.deepEqual(attempts, ['claude']);
  time += 240_000;
  await write({ remaining_pct: 80, resets_at: time / 1000 });
  assert.equal((await reader(settings))[0].windows[1].state, 'reset_assumed');
  time += 240_000;
  await write(undefined, 301);
  assert.equal((await reader(settings))[0].windows[0].state, 'aging');
  assert.deepEqual(attempts, ['claude', 'claude', 'claude']);
});

test('[TC-AGU-14][BE-IT] parses a captured Claude panel and rejects changed layouts with one or zero windows', { skip: process.platform === 'win32' ? 'POSIX fcntl/pty probe' : false }, async () => {
  const helper = fileURLToPath(new URL('../apps/agent-usage/claude-usage.py', import.meta.url));
  const parse = text => {
    const parsed = spawnSync('python3', [helper, '--parse-panel'], { input: text, encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
    return JSON.parse(parsed.stdout);
  };
  const captured = await readFile(new URL('./fixtures/claude-usage-panel.txt', import.meta.url), 'utf8');
  const changed = await readFile(new URL('./fixtures/claude-usage-changed-panel.txt', import.meta.url), 'utf8');
  const original = parse(captured);
  assert.equal(original['5h'].remaining, 96);
  assert.equal(original['7d'].remaining, 42);
  assert.deepEqual(parse(changed), { error: 'parse-failed' });
  assert.deepEqual(parse(changed.replace('Current session', 'Short-term allowance')), { error: 'parse-failed' });
});

test('[TC-AGU-15][BE-IT] serves Claude probe errors and writes each reason change once to server.log', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-errors-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = 1_800_000_000_000;
  let reason = 'parse-failed';
  const settings = { ...defaultSettings, providers: { claude: true, agy: false, copilot: false, codex: false } };
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify(settings));
  const server = await startServer({
    port: 0, env: { AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory }, now: () => time,
    probeQuota: async () => { throw Object.assign(new Error(reason), { code: reason }); },
  });
  try {
    for (const expected of ['parse-failed', 'parse-failed', 'timeout', 'timeout', 'trust-required']) {
      reason = expected;
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/quota`);
      const { quota: [row] } = await response.json();
      assert.equal(row.state, 'error');
      assert.equal(row.error, expected);
      time += 240_000;
    }
    const logs = (await readFile(path.join(directory, 'server.log'), 'utf8')).trim().split('\n');
    assert.deepEqual(logs, ['parse-failed', 'timeout', 'trust-required'].map(error => `Agent Usage · claude quota probe: ${error}`));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('[TC-AGU-16][BE-IT] dashboard publishes native quota and shows both cache-only delegation decisions', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-route-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const time = 1_800_000_000_000;
  const settings = { ...defaultSettings, providers: { claude: true, agy: true, copilot: false, codex: false } };
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify(settings));
  const server = await startServer({
    port: 0, env: { AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory }, now: () => time,
    probeQuota: async provider => {
      const window = { remaining: provider === 'agy' ? 5 : 90, resetsAt: time / 1000 + 600 };
      return { captured: time, windows: { '5h': window, '7d': window } };
    },
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/quota`);
    assert.equal(response.status, 200);
    const { routes } = await response.json();
    assert.match(routes.claudeToAgy.reason, /agy 5h quota is critical/);
    assert.equal(routes.claudeToAgy.target, 'claude');
    assert.equal(routes.agyToClaude.target, 'claude');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('[TC-AGU-95][BE-IT] alert text names reset time and route', async () => {
  const { alertMessage, quotaSummary } = await import('../apps/agent-usage/server.mjs');
  const alert = { provider: 'Antigravity · Gemini', short: '5h', remaining: 12.7, level: 'critical', resetsAt: 1795849408 };
  const diverted = alertMessage(alert, { claudeToAgy: { requested: 'agy', target: 'claude' } });
  assert.match(diverted, /^Antigravity · Gemini 5h: 12% remaining \(critical\) · resets .+ · route: work goes to claude$/);
  assert.match(alertMessage(alert, { claudeToAgy: { requested: 'agy', target: 'agy' } }), /route: no diversion$/);
  assert.equal(quotaSummary([]), 'No quota data yet.');
  assert.equal(quotaSummary([{ label: 'GitHub Copilot', windows: [{ short: 'monthly', remaining: 21.2 }] }]), 'GitHub Copilot monthly 21%');
});

test('[TC-AGU-104][BE-UT][Edge] detects the Claude trust dialog when its words are laid out with cursor moves', { skip: process.platform === 'win32' ? 'POSIX fcntl/pty probe' : false }, () => {
  const helper = fileURLToPath(new URL('../apps/agent-usage/claude-usage.py', import.meta.url));
  const load = 'import importlib.util, sys; spec = importlib.util.spec_from_file_location("cu", sys.argv[1]); '
    + 'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); print(m.trust_required(sys.stdin.buffer.read()))';
  const check = text => spawnSync('python3', ['-c', load, helper], { input: text, encoding: 'utf8' }).stdout.trim();
  assert.equal(check('Quick safety check: Is this a project you trust?'), 'True');
  assert.equal(check('Quick\x1b[1Csafety\x1b[1Ccheck: Is this a project you trust?\r\n❯No, exit'), 'True');
  assert.equal(check('Do\x1b[1Gyou\x1b[8Gtrust\x1b[14Gthis\x1b[19Gfolder?'), 'True');
  assert.equal(check('❯ Try "/usage"'), 'False');
});

test('[TC-AGU-106][BE-IT] counts Antigravity app and CLI transcripts once and sees app activity', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-agy-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const time = Date.parse('2026-12-01T10:00:00Z');
  const cliHome = path.join(root, '.gemini', 'antigravity-cli');
  const appHome = path.join(root, '.gemini', 'antigravity');
  const step = (index, tokens) => JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: index, model: 'm',
    created_at: new Date(time).toISOString(), input_tokens: tokens, output_tokens: 0, status: 'DONE' });
  const write = async (home, conversation, lines) => {
    const logs = path.join(home, 'brain', conversation, '.system_generated', 'logs');
    await mkdir(logs, { recursive: true });
    const file = path.join(logs, 'transcript.jsonl');
    await writeFile(file, lines.join('\n'));
    await utimes(file, time / 1000, time / 1000);
  };
  await write(cliHome, 'cli-1', [step(1, 10)]);
  await write(appHome, 'app-1', [step(1, 20)]);
  await write(cliHome, 'both', [step(1, 5)]);
  await write(appHome, 'both', [step(1, 5)]);
  const calls = await readModelCalls({ env: { HOME: root }, providers: ['agy'], now: time });
  assert.deepEqual(aggregateCalls(calls, 7, time), [{ provider: 'agy', model: 'm', calls: 3, tokens: 35, okPct: 100, avgMs: null }]);
  assert.equal(await recentProviderActivity('agy', cliHome, time + 1000), time);
  await rm(cliHome, { recursive: true, force: true });
  assert.ok(await recentProviderActivity('agy', cliHome, time + 1000));
  await rm(appHome, { recursive: true, force: true });
  assert.equal(await recentProviderActivity('agy', cliHome, time), undefined);
  assert.deepEqual(await readModelCalls({ env: { HOME: root }, providers: ['agy'], now: time }), []);
});

test('[TC-AGU-115][BE-UT] jobCheck reports used percent per provider and the per-job decision', () => {
  const window = remaining => ({ state: 'live', effectiveRemainingPct: remaining });
  const shared = {
    claude: { pools: { default: { '5h': window(90), '7d': window(90) } } },
    agy: { activePool: 'gemini', pools: { gemini: { '5h': window(40), '7d': window(90) } } },
  };
  const result = jobCheck(shared, { sessions: 1, costPerSession: 5, from: 'agy', thresholds: resolveRouteThresholds(undefined) });
  assert.deepEqual(result.usage, { claude: { fiveHour: 10, sevenDay: 10 }, agy: { fiveHour: 60, sevenDay: 10 } });
  assert.equal(result.job.decision, 'stay');
  const stale = jobCheck({ ...shared, agy: { activePool: 'gemini', pools: { gemini: { '5h': { state: 'aging' }, '7d': window(90) } } } },
    { sessions: 1, costPerSession: 5, thresholds: resolveRouteThresholds(undefined) });
  assert.equal(stale.usage.agy.fiveHour, null, 'a stale window reports no usage instead of a guess');
});

test('[TC-AGU-117][BE-IT] /api/route/job reserves the load of jobs already running', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-job-reserved-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const jobData = path.join(directory, 'plugin-data');
  const workspace = path.join(jobData, 'state', 'ws-a');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'state.json'), JSON.stringify({ jobs: [
    { kind: 'task', status: 'running', sessions: 2, costPerSession: 5 },
    { kind: 'task', status: 'done', sessions: 1, costPerSession: 5 },
    { kind: 'task', status: 'running', provider: 'claude', sessions: 3, costPerSession: 5 },
  ] }));
  const server = await startServer({
    port: 0, env: { HOME: directory, AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory, CLAUDE_PLUGIN_DATA: jobData },
    now: () => 1_800_000_000_000, probeQuota: async () => null,
  });
  try {
    const payload = await (await fetch(`http://127.0.0.1:${server.address().port}/api/route/job?sessions=1`)).json();
    assert.deepEqual(payload.reserved, { agy: 10, claude: 15 }, 'running task load is reserved per provider; the done job is not');
    assert.equal(payload.sessions, 1);
  } finally {
    const closing = new Promise(resolve => server.close(resolve));
    server.closeAllConnections?.();
    await closing;
  }
});

test('[TC-AGU-118][BE-IT] /api/route/job accepts from=claude and rejects an unknown source', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-job-from-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const server = await startServer({
    port: 0, env: { HOME: directory, AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory, CLAUDE_PLUGIN_DATA: path.join(directory, 'plugin-data') },
    now: () => 1_800_000_000_000, probeQuota: async () => null,
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/route/job`;
    const ok = await fetch(`${base}?sessions=1&from=claude`);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).from, 'claude');
    assert.equal((await fetch(`${base}?sessions=1&from=codex`)).status, 400);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('[TC-AGU-154][BE-IT] refresh coalesces concurrent /api/quota calls into one in-flight refresh', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-coalesce-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({
    ...defaultSettings,
    providers: { claude: true, codex: false, copilot: false, agy: false },
  }));
  await writeFile(path.join(directory, 'quota.json'), JSON.stringify({
    capturedAt: 1_800_000_000,
    claude: { fiveHourRemaining: 10, fiveHourResetsAt: 1_800_003_600, sevenDayRemaining: 80, sevenDayResetsAt: 1_800_100_000 },
  }));
  let probeCalls = 0;
  let resolveProbe;
  const probeGate = new Promise(resolve => { resolveProbe = resolve; });
  const server = await startServer({
    port: 0,
    env: { AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory },
    now: () => 1_800_000_000_000,
    probeQuota: async () => {
      probeCalls += 1;
      await probeGate;
      return null;
    },
    notify: async () => {},
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const req1 = fetch(`${base}/api/quota`);
    const req2 = fetch(`${base}/api/quota`);
    await new Promise(resolve => setTimeout(resolve, 30));
    resolveProbe();
    const [res1, res2] = await Promise.all([req1, req2]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(probeCalls, 1, `expected coalesced refresh to probe once, got ${probeCalls}`);
  } finally {
    const closing = new Promise(resolve => server.close(resolve));
    server.closeAllConnections?.();
    await closing;
  }
});

test('[TC-AGU-107][BE-IT] /api/quota reports the package version for the dashboard header', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const server = await startServer({
    port: 0, env: { AI_QUOTA_DIR: directory, AGENT_USAGE_STATE_DIR: directory }, now: () => 1_800_000_000_000,
    probeQuota: async () => null,
  });
  try {
    const payload = await (await fetch(`http://127.0.0.1:${server.address().port}/api/quota`)).json();
    assert.equal(payload.version, version);
    assert.match(payload.version, /^\d+\.\d+\.\d+$/);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('[TC-AGU-156][BE-IT] claude-usage.py terminates its PTY child when killed with SIGTERM', { skip: process.platform === 'win32' ? 'POSIX signals/pty' : false }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-usage-sigterm-'));
  let childPid = null;
  t.after(async () => {
    if (childPid) {
      try { process.kill(childPid, 'SIGKILL'); } catch {}
    }
    await rm(dir, { recursive: true, force: true });
  });
  const pidFile = path.join(dir, 'child.pid');
  const stub = path.join(dir, 'claude-stub.sh');
  await writeFile(stub, `#!/bin/sh\ntrap '' HUP\necho $$ > "${pidFile}"\nwhile true; do sleep 1; done\n`, { mode: 0o755 });
  const helper = fileURLToPath(new URL('../apps/agent-usage/claude-usage.py', import.meta.url));
  const { spawn } = await import('node:child_process');
  const proc = spawn('python3', [helper, stub], { stdio: 'ignore' });

  for (let i = 0; i < 50; i += 1) {
    try {
      const raw = await readFile(pidFile, 'utf8');
      if (raw.trim()) { childPid = Number(raw.trim()); break; }
    } catch {}
    await new Promise(r => setTimeout(r, 40));
  }
  assert.ok(Number.isInteger(childPid) && childPid > 0, 'stub child must have started');

  proc.kill('SIGTERM');
  await new Promise(resolve => proc.once('exit', resolve));

  await new Promise(r => setTimeout(r, 100));
  let alive = true;
  try { process.kill(childPid, 0); } catch { alive = false; }
  assert.equal(alive, false, 'PTY child process must not survive SIGTERM to claude-usage.py');
});

test('[TC-AGU-157][BE-UT] provider-quota terminateChild escalates from SIGTERM to SIGKILL after grace period', { skip: process.platform === 'win32' ? 'POSIX SIGTERM trap' : false }, async t => {
  const { terminateChild } = await import('../apps/agent-usage/provider-quota.mjs');
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });

  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', chunk => {
      out += chunk.toString();
      if (out.includes('ready')) resolve();
    });
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`child exited early (${code})`)));
  });

  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  terminateChild(child, 80);

  const result = await exited;
  assert.equal(result.signal, 'SIGKILL');
});
