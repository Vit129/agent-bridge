import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { accountEnvironment } from '../apps/agent-usage/accounts.mjs';
import { discoverAccounts } from '../apps/agent-usage/account-identity.mjs';
import { clearSnapshots, identityKey, reconcilePreservedAccounts } from '../apps/agent-usage/account-preserve.mjs';
import { managedHomes, readManagedMeta } from '../apps/agent-usage/managed-accounts.mjs';
import { buildMenuModel } from '../apps/agent-usage/menu-model.mjs';
import { defaultSettings, validSettings } from '../apps/agent-usage/quota.mjs';
import { startServer } from '../apps/agent-usage/server.mjs';
import { accountKindLabels, text } from '../apps/agent-usage/ui/strings.mjs';
import { quotaViewModel } from '../apps/agent-usage/view-model.mjs';
import { NOW, quotaResponse, quotaRows } from './fixtures/agent-usage/quotaData.mjs';

const sec = ms => Math.floor(ms / 1000);
const hour = 3_600_000;
const off = { claude: false, agy: false, copilot: false, codex: false };

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

async function writeClaudeCreds(home, { uuid, email, token }) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: uuid, emailAddress: email },
  }), { mode: 0o600 });
  await writeFile(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: token, refreshToken: `ref-${token}`, expiresAt: NOW + hour },
  }), { mode: 0o600 });
}

async function writeCodexCreds(home, { email, token }) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(path.join(home, 'auth.json'), JSON.stringify({
    tokens: { id_token: makeJwt({ email }), access_token: token, refresh_token: `ref-${token}` },
  }), { mode: 0o600 });
}

async function writeCopilotCreds(home, { login }) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(path.join(home, 'config.json'), JSON.stringify({
    lastLoggedInUser: { host: 'https://github.com', login },
    loggedInUsers: [{ host: 'https://github.com', login }],
  }), { mode: 0o600 });
}

async function writeAgyCreds(home, { email, token }) {
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  await mkdir(agyDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(agyDir, 'google_accounts.json'), JSON.stringify({ active: email }), { mode: 0o600 });
  await writeFile(path.join(agyDir, 'antigravity-oauth-token'), JSON.stringify({
    token, auth_method: 'oauth', id_token_email: email, writer_id: 'test',
  }), { mode: 0o600 });
}

async function makeTempEnv(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-preserve-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { HOME: directory, AGENT_USAGE_STATE_DIR: directory, AI_QUOTA_DIR: directory };
  return { directory, env };
}

test('[TC-AGU-134][BE-UT] identityKey extracts stable keys for claude, codex, copilot, agy and null when signed out', () => {
  assert.equal(identityKey('claude', { accountUuid: 'uuid-1', login: 'a@example.com' }), 'uuid-1');
  assert.equal(identityKey('claude', { login: 'a@example.com' }), 'a@example.com');
  assert.equal(identityKey('codex', { login: 'codex@example.com' }), 'codex@example.com');
  assert.equal(identityKey('copilot', { login: 'octocat' }), 'octocat');
  assert.equal(identityKey('agy', { login: 'agy@example.com' }), 'agy@example.com');
  assert.equal(identityKey('claude', {}), null);
  assert.equal(identityKey('codex', null), null);
  assert.equal(identityKey('agy', { login: '' }), null);
});

test('[TC-AGU-135][BE-BL] first sight stages credentials with 0700/0600, refreshes only on mtime/size change, and keeps staging on sign-out', async t => {
  const { directory, env } = await makeTempEnv(t);
  const claudeHome = path.join(directory, '.claude');
  await writeClaudeCreds(claudeHome, { uuid: 'uuid-a', email: 'a@example.com', token: 'tok-a1' });

  const accounts = await discoverAccounts('claude', [], [], env);
  const first = reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: accounts },
  });
  assert.equal(first.staged.includes('claude'), true);

  const stageDir = path.join(directory, 'account-snapshots', 'claude');
  const stagedCreds = path.join(stageDir, '.credentials.json');
  if (process.platform !== 'win32') {
    assert.equal((await stat(stageDir)).mode & 0o777, 0o700);
    assert.equal((await stat(stagedCreds)).mode & 0o777, 0o600);
  }
  const firstMtime = (await stat(stagedCreds)).mtimeMs;

  // Unchanged identity & unchanged file stats: staging is not rewritten.
  const second = reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: accounts },
  });
  assert.equal(second.staged.includes('claude'), false);
  assert.equal((await stat(stagedCreds)).mtimeMs, firstMtime);

  // Changed credential file mtime/size: staging refreshes.
  await writeClaudeCreds(claudeHome, { uuid: 'uuid-a', email: 'a@example.com', token: 'tok-a2-longer' });
  const third = reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: accounts },
  });
  assert.equal(third.staged.includes('claude'), true);
  assert.match(await readFile(stagedCreds, 'utf8'), /tok-a2-longer/);

  // Sign-out: staging is kept intact.
  await rm(path.join(claudeHome, '.claude.json'), { force: true });
  await rm(path.join(claudeHome, '.credentials.json'), { force: true });
  const signedOut = await discoverAccounts('claude', [], [], env);
  reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: signedOut },
  });
  assert.match(await readFile(stagedCreds, 'utf8'), /tok-a2-longer/);
});

test('[TC-AGU-136][BE-BL] identity switch promotes staging to accounts/<provider>/<uuid>/ with preserved marker and stages new identity', async t => {
  const { directory, env } = await makeTempEnv(t);
  const claudeHome = path.join(directory, '.claude');
  await writeClaudeCreds(claudeHome, { uuid: 'uuid-a', email: 'a@example.com', token: 'tok-a' });
  reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: await discoverAccounts('claude', [], [], env) },
  });

  // Switch to Account B.
  await writeClaudeCreds(claudeHome, { uuid: 'uuid-b', email: 'b@example.com', token: 'tok-b' });
  const switched = reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: await discoverAccounts('claude', [], [], env) },
  });
  assert.equal(switched.promoted.length, 1);
  assert.equal(switched.promoted[0].provider, 'claude');

  const homes = managedHomes(directory, 'claude');
  assert.equal(homes.length, 1);
  const meta = readManagedMeta(homes[0].home);
  assert.equal(meta.origin, 'preserved');
  assert.equal(meta.identityKey, 'uuid-a');
  assert.match(await readFile(path.join(homes[0].home, '.credentials.json'), 'utf8'), /tok-a/);

  // New identity B is now staged.
  const staged = await readFile(path.join(directory, 'account-snapshots', 'claude', '.credentials.json'), 'utf8');
  assert.match(staged, /tok-b/);
});

test('[TC-AGU-137][BE-BL] switching back updates/dedupes preserved home without duplicates and respects cap 5 per provider', async t => {
  const { directory, env } = await makeTempEnv(t);
  const copilotHome = path.join(directory, '.copilot');

  // Preserve 6 distinct accounts -> cap 5 per provider.
  for (let i = 1; i <= 7; i += 1) {
    await writeCopilotCreds(copilotHome, { login: `user-${i}` });
    reconcilePreservedAccounts({
      directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
      accountsByProvider: { copilot: await discoverAccounts('copilot', [], managedHomes(directory, 'copilot'), env) },
    });
  }
  assert.equal(managedHomes(directory, 'copilot').length, 5);

  // Switch back to user-6 (already preserved) -> no duplicate dir created, and re-switching updates same dir.
  await writeCopilotCreds(copilotHome, { login: 'user-6' });
  reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { copilot: await discoverAccounts('copilot', [], managedHomes(directory, 'copilot'), env) },
  });
  await writeCopilotCreds(copilotHome, { login: 'user-8' });
  reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { copilot: await discoverAccounts('copilot', [], managedHomes(directory, 'copilot'), env) },
  });
  assert.equal(managedHomes(directory, 'copilot').length, 5);
});

test('[TC-AGU-138][BE-UT] security guards reject symlinks, keep secrets out of state, and opt-out clears snapshots', async t => {
  const { directory, env } = await makeTempEnv(t);
  const claudeHome = path.join(directory, '.claude');
  await mkdir(claudeHome, { recursive: true, mode: 0o700 });
  const targetSecret = path.join(directory, 'secret.json');
  await writeFile(targetSecret, JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET-TOK' } }), { mode: 0o600 });
  await writeFile(path.join(claudeHome, '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: 'uuid-sec', emailAddress: 'sec@example.com' },
  }), { mode: 0o600 });
  await symlink(targetSecret, path.join(claudeHome, '.credentials.json'));

  reconcilePreservedAccounts({
    directory, env, settings: { ...defaultSettings, preservePreviousAccounts: true },
    accountsByProvider: { claude: await discoverAccounts('claude', [], [], env) },
  });
  const stageDir = path.join(directory, 'account-snapshots', 'claude');
  const stageFiles = await readdir(stageDir).catch(() => []);
  assert.equal(stageFiles.includes('.credentials.json'), false);

  // State file must never contain token text.
  const stateFile = path.join(directory, 'account-identity-state.json');
  const stateRaw = await readFile(stateFile, 'utf8');
  assert.equal(stateRaw.includes('SECRET-TOK'), false);

  // Opt-out deletes account-snapshots/ and account-identity-state.json.
  clearSnapshots(directory);
  assert.equal(await lstat(path.join(directory, 'account-snapshots')).catch(() => null), null);
  assert.equal(await lstat(stateFile).catch(() => null), null);
});

test('[TC-AGU-139][BE-UT] preservePreviousAccounts defaults true, validates boolean, and empty marker remains owned', async t => {
  assert.equal(defaultSettings.preservePreviousAccounts, true);
  assert.equal(validSettings({ ...defaultSettings, preservePreviousAccounts: false }), true);
  assert.equal(validSettings({ ...defaultSettings, preservePreviousAccounts: 'yes' }), false);

  const { directory } = await makeTempEnv(t);
  const legacyHome = path.join(directory, 'accounts', 'claude', '11111111-1111-4111-8111-111111111111');
  await mkdir(legacyHome, { recursive: true, mode: 0o700 });
  await writeFile(path.join(legacyHome, '.agent-usage-managed'), '', { mode: 0o600 });
  assert.equal(managedHomes(directory, 'claude').length, 1);
  assert.equal(readManagedMeta(legacyHome).origin, 'terminal');
});

test('[TC-AGU-140][BE-IT] agy preserved home probes with HOME=<dir> while claude/codex/copilot use their *_HOME vars', () => {
  const baseEnv = { HOME: '/Users/base', AGY_HOME: '/ignored/agy', CLAUDE_CONFIG_DIR: '/base/claude' };
  const agyEnv = accountEnvironment('agy', { id: 'id-agy', home: '/state/accounts/agy/id-agy' }, baseEnv);
  assert.equal(agyEnv.HOME, '/state/accounts/agy/id-agy');
  assert.equal(agyEnv.AGY_HOME, undefined);
  assert.equal(agyEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');

  const defaultAgyEnv = accountEnvironment('agy', null, baseEnv);
  assert.equal(defaultAgyEnv, baseEnv);
  assert.equal(defaultAgyEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);

  const claudeEnv = accountEnvironment('claude', { id: 'id-c', home: '/state/accounts/claude/id-c' }, baseEnv);
  assert.equal(claudeEnv.CLAUDE_CONFIG_DIR, '/state/accounts/claude/id-c');
  assert.equal(claudeEnv.HOME, '/Users/base');
  assert.equal(claudeEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);

  const codexEnv = accountEnvironment('codex', { id: 'id-x', home: '/state/accounts/codex/id-x' }, baseEnv);
  assert.equal(codexEnv.CODEX_HOME, '/state/accounts/codex/id-x');
  assert.equal(codexEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);

  const copilotEnv = accountEnvironment('copilot', { id: 'id-g', home: '/state/accounts/copilot/id-g' }, baseEnv);
  assert.equal(copilotEnv.COPILOT_HOME, '/state/accounts/copilot/id-g');
  assert.equal(copilotEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
});

test('[TC-AGU-141][BE-UT] Antigravity.app flat key agy.onboarding.lastLoginUsername is read with legacy nested fallback', async t => {
  const { directory, env } = await makeTempEnv(t);
  const appDir = path.join(directory, 'Library', 'Application Support', 'Antigravity');
  await mkdir(appDir, { recursive: true });
  await writeFile(path.join(appDir, 'app_storage.json'), JSON.stringify({
    'agy.onboarding.lastLoginUsername': 'flat@example.com',
  }));
  const flat = await discoverAccounts('agy', [], [], env, 'darwin');
  assert.equal(flat.current.login, 'flat@example.com');

  await writeFile(path.join(appDir, 'app_storage.json'), JSON.stringify({
    jetski: { onboarding: { lastLoginUsername: 'nested@example.com' } },
  }));
  const nested = await discoverAccounts('agy', [], [], env, 'darwin');
  assert.equal(nested.current.login, 'nested@example.com');

  // Managed agy home with only antigravity-oauth-token (no google_accounts.json).
  const managedAgyHome = path.join(directory, 'accounts', 'agy', '11111111-1111-4111-8111-111111111111');
  await mkdir(path.join(managedAgyHome, '.gemini', 'antigravity-cli'), { recursive: true });
  await writeFile(path.join(managedAgyHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({
    token: 'tok', id_token_email: 'oauth-only@example.com',
  }));
  const discovered = await discoverAccounts('agy', [], [{ id: '11111111-1111-4111-8111-111111111111', home: managedAgyHome }], env, 'darwin');
  assert.equal(discovered.profiles.find(p => p.kind === 'managed')?.login, 'oauth-only@example.com');
});

test('[TC-AGU-142][BE-IT] server keeps both accounts on login switch for all 4 providers and remove deletes preserved one', async t => {
  const { directory, env } = await makeTempEnv(t);
  const claudeHome = path.join(directory, '.claude');
  const codexHome = path.join(directory, '.codex');
  const copilotHome = path.join(directory, '.copilot');
  await writeClaudeCreds(claudeHome, { uuid: 'u1', email: 'c1@example.com', token: 'tc1' });
  await writeCodexCreds(codexHome, { email: 'x1@example.com', token: 'tx1' });
  await writeCopilotCreds(copilotHome, { login: 'g1' });
  await writeAgyCreds(directory, { email: 'a1@example.com', token: 'ta1' });

  const probedHomes = [];
  let time = NOW;
  const server = await startServer({
    port: 0,
    env,
    now: () => time,
    notify: async () => {},
    probeQuota: async (provider, probeEnv) => {
      probedHomes.push([provider, probeEnv.HOME, probeEnv.CLAUDE_CONFIG_DIR, probeEnv.CODEX_HOME, probeEnv.COPILOT_HOME]);
      const window = { remaining: 88, resetsAt: sec(NOW + hour) };
      return { captured: time, windows: { '5h': window, '7d': window, monthly: window } };
    },
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const putRes = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...defaultSettings,
      providers: { claude: true, agy: true, copilot: true, codex: true },
      preservePreviousAccounts: true,
    }),
  });
  assert.equal(putRes.status, 200);

  // Switch all 4 providers to Account 2.
  await writeClaudeCreds(claudeHome, { uuid: 'u2', email: 'c2@example.com', token: 'tc2' });
  await writeCodexCreds(codexHome, { email: 'x2@example.com', token: 'tx2' });
  await writeCopilotCreds(copilotHome, { login: 'g2' });
  await writeAgyCreds(directory, { email: 'a2@example.com', token: 'ta2' });

  time += 61_000;
  const quotaRes = await fetch(`${base}/api/quota`).then(r => r.json());
  for (const provider of ['claude', 'codex', 'copilot', 'agy']) {
    const rows = quotaRes.quota.filter(row => row.provider === provider);
    assert.equal(rows.length, 2, `expected 2 rows for ${provider}`);
  }
  const agyPreservedRow = quotaRes.quota.find(row => row.provider === 'agy' && row.accountId);
  assert.ok(agyPreservedRow);
  assert.ok(probedHomes.some(([p, h]) => p === 'agy' && h.includes(agyPreservedRow.accountId)));

  // Remove the preserved agy account via existing endpoint.
  const rmRes = await fetch(`${base}/api/accounts/remove`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'agy', id: agyPreservedRow.accountId, confirm: true }),
  });
  assert.equal(rmRes.status, 200);
  const afterRemove = await fetch(`${base}/api/quota`).then(r => r.json());
  assert.equal(afterRemove.quota.filter(row => row.provider === 'agy').length, 1);
});

test('[TC-AGU-143][BE-BL] view-model marks inUse, window reset-to-100% status, Reset credit and expired-session state', () => {
  const pastReset = sec(NOW - 60_000);
  const futureReset = sec(NOW + 2 * hour);
  const rows = [
    {
      ...quotaRows[0],
      inUse: true,
      windows: [
        { short: '5h', state: 'live', remaining: 100, level: 'healthy', resetsAt: pastReset },
        { short: '7d', state: 'live', remaining: 80, level: 'watch', resetsAt: futureReset },
      ],
    },
    {
      ...quotaRows[0],
      accountId: 'preserved-1',
      label: 'Claude Code · Preserved account',
      login: 'old@example.com',
      inUse: false,
      state: 'error',
      error: 'Session expired — sign in again',
      windows: [
        { short: '5h', state: 'unknown', remaining: null, level: 'unknown', resetsAt: null },
        { short: '7d', state: 'unknown', remaining: null, level: 'unknown', resetsAt: null },
      ],
    },
  ];
  const vm = quotaViewModel(quotaResponse({ quota: rows }), { now: NOW, timeZone: 'UTC' });
  assert.equal(vm.rows[0].inUse, true);
  assert.equal(vm.rows[0].windows[0].resetStatus, 'Reset to 100% at 04:59');
  assert.match(vm.rows[0].windows[1].resetStatus, /^Resets 07:00/);
  assert.equal(vm.rows[1].inUse, false);
  assert.equal(vm.rows[1].expiredSession, true);
  assert.equal(vm.credits.rows.length, 2);
});

test('[TC-AGU-144][FE-UT] buildMenuModel shows in-use account per provider and counts all accounts in footer', () => {
  const rows = [
    {
      provider: 'claude', label: 'Claude Code', login: 'active@example.com', inUse: true,
      windows: [
        { short: '5h', state: 'live', remaining: 90, resetsAt: sec(NOW + hour), level: 'healthy' },
        { short: '7d', state: 'live', remaining: 70, resetsAt: sec(NOW + 24 * hour), level: 'watch' },
      ],
    },
    {
      provider: 'claude', accountId: 'p1', label: 'Claude Code · Preserved account', login: 'old@example.com', inUse: false,
      windows: [
        { short: '5h', state: 'live', remaining: 50, resetsAt: sec(NOW + hour), level: 'low' },
        { short: '7d', state: 'live', remaining: 40, resetsAt: sec(NOW + 24 * hour), level: 'low' },
      ],
    },
  ];
  const menu = buildMenuModel(rows, [{ provider: 'claude' }]);
  assert.equal(menu.groups.length, 1);
  assert.equal(menu.groups[0].secondary, ' — active@example.com');
  assert.equal(menu.totalAccounts, 2);
});

test('[TC-AGU-145][FE-UT] Settings accounts UI exposes preservePreviousAccounts toggle and preserved account label', async () => {
  const html = await readFile(new URL('../apps/agent-usage/ui/index.html', import.meta.url), 'utf8');
  const dashboard = await readFile(new URL('../apps/agent-usage/ui/dashboard.mjs', import.meta.url), 'utf8');
  const css = await readFile(new URL('../apps/agent-usage/ui/styles.css', import.meta.url), 'utf8');
  assert.match(html, /data-testid="chk_preserveAccounts_monitorPage"/);
  assert.match(html, /data-testid="sec_accountConfigurations_monitorPage"/);
  assert.match(html, /data-testid="sec_generalSessionEstimation_monitorPage"/);
  assert.match(html, /data-testid="sec_notificationWatchAndTest_monitorPage"/);
  assert.equal(text.domLabels['general.sessionEstimation'], 'Session estimation');
  assert.equal(text.domLabels['notify.thresholdAndTest'], 'Watch threshold & test');
  assert.match(html, /data-manual-provider="agy"/);
  assert.match(html, /data-manual-provider="codex" hidden/);
  assert.equal(text.domLabels['accounts.configurations'], 'Configurations');
  assert.equal(accountKindLabels.preserved, 'Preserved account');
  assert.ok(text.domLabels['accounts.preservePrevious']);
  assert.match(dashboard, /preservePreviousAccounts/);
  assert.match(html, /data-testid="btn_signInAnotherClaudeAccount_monitorPage"/);
  assert.match(html, /data-testid="btn_signInAnotherAgyAccount_monitorPage"/);
  assert.match(html, /data-testid="btn_signInAnotherCopilotAccount_monitorPage"/);
  assert.match(html, /data-testid="btn_signInAnotherCodexAccount_monitorPage"/);
  assert.equal(text.domLabels['account.addAnother'], 'Sign in another');
  assert.match(dashboard, /provider === 'codex'/);
  assert.match(dashboard, /data-sign-in-another/);
  assert.match(dashboard, /manualGroups\.filter\(group => group\.querySelector\('\.account-rows'\)\)/);
  assert.equal(dashboard.includes('accountMore'), false);
  assert.match(css, /\.settings-dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(css, /\.settings-dialog::backdrop\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*contain/);
});

test('[TC-AGU-158][BE-BL] agy preserve keys on the CLI token, not the shared ~/.gemini/google_accounts.json', async t => {
  const { directory, env } = await makeTempEnv(t);
  const agyDir = path.join(directory, '.gemini', 'antigravity-cli');
  await mkdir(agyDir, { recursive: true, mode: 0o700 });
  // ~/.gemini/google_accounts.json belongs to another Google login (Gemini CLI / desktop app).
  await writeFile(path.join(directory, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'other@example.com' }), { mode: 0o600 });
  const writeToken = (email, token) => writeFile(path.join(agyDir, 'antigravity-oauth-token'), JSON.stringify({
    token, auth_method: 'oauth', id_token_email: email, writer_id: 'test',
  }), { mode: 0o600 });
  const settings = { ...defaultSettings, preservePreviousAccounts: true };
  const reconcile = async () => reconcilePreservedAccounts({
    directory, env, settings, accountsByProvider: { agy: await discoverAccounts('agy', [], [], env, 'linux') },
  });

  await writeToken('a@example.com', 'tok-a');
  await reconcile();
  assert.deepEqual(await readdir(path.join(directory, 'account-snapshots', 'agy')), ['antigravity-oauth-token']);
  await writeToken('b@example.com', 'tok-b');
  const switched = await reconcile();
  assert.equal(switched.promoted.length, 1);

  const managed = managedHomes(directory, 'agy');
  const discovered = await discoverAccounts('agy', [], managed, env, 'linux');
  const preserved = discovered.profiles.find(profile => profile.kind === 'managed');
  assert.equal(preserved.login, 'a@example.com');
  assert.equal(readManagedMeta(preserved.home).identityKey, 'a@example.com');
});

test('[TC-AGU-159][BE-UT] agy managed home login prefers the token email over a mismatched google_accounts.json', async t => {
  const { directory, env } = await makeTempEnv(t);
  const home = path.join(directory, 'accounts', 'agy', '22222222-2222-4222-8222-222222222222');
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  await mkdir(agyDir, { recursive: true });
  await writeFile(path.join(agyDir, 'google_accounts.json'), JSON.stringify({ active: 'stale@example.com' }));
  await writeFile(path.join(agyDir, 'antigravity-oauth-token'), JSON.stringify({ token: 't', id_token_email: 'real@example.com' }));
  const discovered = await discoverAccounts('agy', [], [{ id: '22222222-2222-4222-8222-222222222222', home }], env, 'linux');
  assert.equal(discovered.profiles.find(profile => profile.kind === 'managed').login, 'real@example.com');
});

test('[TC-AGU-160][BE-IT] alerts.json drops keys of accounts that are no longer probed (duplicate or removed)', async t => {
  const { directory, env } = await makeTempEnv(t);
  await writeAgyCreds(directory, { email: 'cur@example.com', token: 'tc' });
  // A managed home that resolves to the current account is a duplicate and is not probed.
  const dupId = '33333333-3333-4333-8333-333333333333';
  await writeAgyCreds(path.join(directory, 'accounts', 'agy', dupId), { email: 'cur@example.com', token: 'tc' });
  await writeFile(path.join(directory, 'accounts', 'agy', dupId, '.agent-usage-managed'), '');
  const goneId = '44444444-4444-4444-8444-444444444444';
  const cycle = { cycle: sec(NOW + hour), observed: 0, notified: -1 };
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...defaultSettings, providers: { ...off, agy: true } }));
  await writeFile(path.join(directory, 'alerts.json'), JSON.stringify({
    [`agy:${dupId}:gemini:5h`]: cycle, [`agy:${goneId}:gemini:7d`]: cycle,
  }));
  const server = await startServer({
    port: 0, env, now: () => NOW, notify: async () => {},
    probeQuota: async () => ({ captured: NOW, windows: { '5h': { remaining: 88, resetsAt: sec(NOW + hour) } } }),
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const quota = await fetch(`http://127.0.0.1:${server.address().port}/api/quota`).then(r => r.json());
  assert.equal(quota.quota.filter(row => row.provider === 'agy').length, 1);
  const state = JSON.parse(await readFile(path.join(directory, 'alerts.json'), 'utf8'));
  assert.equal(Object.keys(state).some(key => key.includes(dupId) || key.includes(goneId)), false);
});

test('[TC-AGU-161][BE-IT] managed homes sharing one identity show one stable row (agy and claude)', async t => {
  const { directory, env } = await makeTempEnv(t);
  env.CLAUDE_CONFIG_DIR = path.join(directory, '.claude');
  await writeAgyCreds(directory, { email: 'cur@example.com', token: 'tc' });
  await writeClaudeCreds(env.CLAUDE_CONFIG_DIR, { uuid: 'u-cur', email: 'cur@example.com', token: 'tc' });
  const homes = {
    agy: ['55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'],
    claude: ['77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'],
  };
  for (const [provider, [terminal, preserved]] of Object.entries(homes)) {
    for (const id of [terminal, preserved]) {
      const home = path.join(directory, 'accounts', provider, id);
      if (provider === 'agy') await writeAgyCreds(home, { email: 'old@example.com', token: `t-${id}` });
      else await writeClaudeCreds(home, { uuid: 'u-old', email: 'old@example.com', token: `t-${id}` });
    }
    await writeFile(path.join(directory, 'accounts', provider, terminal, '.agent-usage-managed'), '');
    await writeFile(path.join(directory, 'accounts', provider, preserved, '.agent-usage-managed'),
      JSON.stringify({ origin: 'preserved', identityKey: provider === 'agy' ? 'old@example.com' : 'u-old', preservedAt: NOW }));
  }
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...defaultSettings, providers: { ...off, agy: true, claude: true } }));
  let time = NOW;
  const server = await startServer({
    port: 0, env, now: () => time, notify: async () => {},
    probeQuota: async () => ({ captured: time, windows: { '5h': { remaining: 88, resetsAt: sec(NOW + hour) } } }),
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (let round = 0; round < 2; round += 1) {
    const { quota } = await fetch(`${base}/api/quota`).then(r => r.json());
    for (const provider of ['agy', 'claude']) {
      const managed = quota.filter(row => row.provider === provider && row.accountId);
      assert.deepEqual(managed.map(row => row.accountId), [homes[provider][1]], `${provider} round ${round}`);
    }
    time += 61_000;
  }
});

test('[TC-AGU-162][BE-BL] default Claude home follows the newer home-level config over a stale scoped one', async t => {
  const { directory, env } = await makeTempEnv(t);
  const claudeHome = path.join(directory, '.claude');
  await writeClaudeCreds(claudeHome, { uuid: 'u-stale', email: 'stale@example.com', token: 'tok' });
  const old = new Date(NOW - 180 * 24 * hour);
  await utimes(path.join(claudeHome, '.claude.json'), old, old);
  const liveConfig = path.join(directory, '.claude.json');
  const writeLive = (uuid, email) => writeFile(liveConfig,
    JSON.stringify({ oauthAccount: { accountUuid: uuid, emailAddress: email } }), { mode: 0o600 });
  const settings = { ...defaultSettings, preservePreviousAccounts: true };
  const reconcile = async () => reconcilePreservedAccounts({
    directory, env, settings, accountsByProvider: { claude: await discoverAccounts('claude', [], [], env) },
  });

  await writeLive('u-a', 'a@example.com');
  assert.equal((await discoverAccounts('claude', [], [], env)).current.accountUuid, 'u-a');
  await reconcile();
  assert.match(await readFile(path.join(directory, 'account-snapshots', 'claude', '.claude.json'), 'utf8'), /u-a/);

  await writeLive('u-b', 'b@example.com');
  const switched = await reconcile();
  assert.deepEqual(switched.promoted.map(entry => entry.identityKey), ['u-a']);
  const preserved = (await discoverAccounts('claude', [], managedHomes(directory, 'claude'), env))
    .profiles.find(profile => profile.kind === 'managed');
  assert.equal(preserved.accountUuid, 'u-a');
});

test('[TC-AGU-163][BE-UT] default agy home without token file prefers cli.log and app_storage.json over stale google_accounts.json', async t => {
  const { directory, env } = await makeTempEnv(t);
  const agyDir = path.join(directory, '.gemini', 'antigravity-cli');
  const appDir = path.join(directory, 'Library', 'Application Support', 'Antigravity');
  await mkdir(agyDir, { recursive: true });
  await mkdir(appDir, { recursive: true });
  await writeFile(path.join(directory, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'stale@example.com' }));

  // Without cli.log, desktop app_storage.json beats stale google_accounts.json.
  await writeFile(path.join(appDir, 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'desktop@example.com' }));
  assert.equal((await discoverAccounts('agy', [], [], env, 'darwin')).current.login, 'desktop@example.com');

  // When cli.log records the runtime Keychain auth email, it wins over both.
  await writeFile(path.join(agyDir, 'cli.log'), 'I1216 14:56:15.839122 1 server_oauth.go:382] applyAuthResult: email=keychain@example.com, authMethod=consumer\n');
  assert.equal((await discoverAccounts('agy', [], [], env, 'darwin')).current.login, 'keychain@example.com');
});
