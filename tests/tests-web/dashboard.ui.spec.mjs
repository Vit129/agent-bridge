import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../../apps/agent-usage/server.mjs';
import { claudeCreditPromptResponse, emptyQuotaResponse, NOW, quotaResponse, settings } from '../fixtures/agent-usage/quotaData.mjs';
import { startFixtureServer } from '../fixtures/agent-usage/fixtureServer.mjs';
import { DashboardPage } from '../pages/dashboardPage.mjs';

let server;
test.beforeAll(async () => { server = await startFixtureServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => { server.setQuota(quotaResponse()); });

async function dashboard(page, hash, quota) {
  if (quota) server.setQuota(quota);
  const view = new DashboardPage(page, server.url);
  await view.open(hash);
  return view;
}

test('[TC-AGU-109][FE-IT][Success] Auto-Route shows saved route thresholds with per-provider overrides', async ({ page }) => {
  const view = await dashboard(page, '', quotaResponse({ settings: { ...settings, routeThresholds: { fiveHour: { critical: 25, low: 55 }, sevenDay: { weeklyFloor: 8 }, providers: { agy: { fiveHour: { critical: 20 } } } } } }));
  await view.openSettings();
  await view.selectTab('route');
  await expect(page.getByTestId('txt_routeCritical_monitorPage')).toHaveValue('25');
  await expect(page.getByTestId('txt_routeLow_monitorPage')).toHaveValue('55');
  await expect(page.getByTestId('txt_routeWeeklyFloor_monitorPage')).toHaveValue('8');
  await expect(page.getByTestId('txt_routeAgyCritical_monitorPage')).toHaveValue('20');
  await expect(page.getByTestId('txt_routeClaudeCritical_monitorPage')).toHaveValue('');
});

test('[TC-AGU-121][FE-IT][Success] saving settings sends the update and closes the dialog', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await page.getByTestId('txt_refreshMinutes_monitorPage').fill('1');
  const update = page.waitForRequest(request => request.url().includes('/api/settings') && request.method() === 'PUT');
  await page.getByTestId('btn_saveAlertSettings_monitorPage').click();
  await update;
  await expect(view.dialog).not.toBeVisible();
  await expect(page.getByTestId('lbl_settingsToast_monitorPage')).toHaveText('Settings saved.');
  await expect(view.formError).toHaveText('');
});

test('[TC-AGU-114][FE-IT][Alternative] rejects a 7d weekly floor at or above critical, naming the window and numbers', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await view.selectTab('route');
  await page.getByTestId('txt_routeWeeklyFloor_monitorPage').fill('55');
  await page.getByTestId('btn_saveAlertSettings_monitorPage').click();
  await expect(view.formError).toContainText('7-day window');
  await expect(view.formError).toContainText('55');
  await expect(view.formError).toContainText('30');
  await expect(view.dialog).toBeVisible();
});

test('[TC-AGU-116][FE-IT][Success] Check job shows each provider usage and the per-job decision', async ({ page }) => {
  await page.route('**/api/route/job**', route => route.fulfill({
    json: {
      sessions: 3, costPerSession: 5, from: 'agy',
      usage: { claude: { fiveHour: 10, sevenDay: 10 }, agy: { fiveHour: 60, sevenDay: null } },
      job: { decision: 'alternate', target: 'claude', checks: [] },
    },
  }));
  const view = await dashboard(page);
  await view.openSettings();
  await view.selectTab('route');
  await page.getByTestId('txt_jobSessions_monitorPage').fill('3');
  await page.getByTestId('btn_checkJob_monitorPage').click();
  await expect(page.getByTestId('lbl_jobUsage_monitorPage')).toContainText('Antigravity: 5h used 60%, 7d used unavailable');
  await expect(page.getByTestId('lbl_jobResult_monitorPage')).toHaveText('Move the job to Claude Code. The current provider would fall below its limits.');
});

test('[TC-AGU-108][FE-IT][Success] shows the package version after the title, visible in light and dark', async ({ page }) => {
  await dashboard(page);
  const label = page.getByTestId('lbl_appVersion_monitorPage');
  await expect(label).toHaveText(/^v\d+\.\d+\.\d+$/);
  await expect(label).toBeVisible();
  await page.getByTestId('btn_toggleTheme_monitorPage').click();
  await expect(label).toBeVisible();
});

test('[TC-AGU-69][FE-IT][Success] renders quota rows, alert notice, routes and schedule', async ({ page }) => {
  const view = await dashboard(page);
  await expect(view.rows).toHaveCount(3);
  await expect(view.alertTitle).toHaveText('2 quota alerts');
  await expect(view.row('claude')).toContainText('72%');
  await expect(view.row('agy')).toContainText('Critical');
  await expect(view.routes).toContainText('Claude→agy · Diverted');
  await expect(view.routes).toContainText('agy→Claude · Allowed');
  await expect(view.scheduleRows).toHaveCount(4);
  await expect(view.scheduleRows.first()).toContainText('07:00 GMT+7');
});

test.describe('London viewer', () => {
  test.use({ timezoneId: 'Europe/London' });
  test('[TC-AGU-70][FE-IT][Edge] shows scheduled checks in the viewer time zone with no ICT label', async ({ page }) => {
    const view = await dashboard(page);
    await expect(view.scheduleRows.first()).toContainText('00:00 GMT');
    await expect(view.scheduleRows.first()).not.toContainText('ICT');
  });
});

test('[TC-AGU-71][FE-IT][Success] opens settings with its four tabs and switches between them', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await expect(view.dialog).toBeVisible();
  for (const name of ['general', 'notifications', 'accounts', 'route']) await expect(view.tab(name)).toBeVisible();
  expect(await view.selectedTabs()).toEqual(['General']);
  await view.selectTab('route');
  expect(await view.selectedTabs()).toEqual(['Auto-Route']);
  await expect(view.settingsRouteRows).toHaveCount(2);
});

test('[TC-AGU-72][FE-IT][Alternative] prompts for the Claude credit expiry when none is saved', async ({ page }) => {
  const view = await dashboard(page, '', claudeCreditPromptResponse);
  await view.openSettings();
  await view.selectTab('notifications');
  await expect(view.creditPrompt).toBeVisible();
  await expect(view.creditPrompt).toContainText('claude.ai/settings/usage');
});

test('[TC-AGU-73][FE-IT][Success] offers a Sign in button only for providers without a detected sign-in', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await view.selectTab('accounts');
  await expect(view.signInButton('Claude')).toBeHidden();
  for (const provider of ['Agy', 'Copilot', 'Codex']) await expect(view.signInButton(provider)).toBeVisible();
});

test('[TC-AGU-101][FE-IT][Success] shows Monitored providers on General without Advanced, before Menu bar title', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await expect(view.monitoredLegend()).toBeVisible();
  await expect(view.monitorSwitch('claude')).toBeVisible();
  expect(await view.monitoredBeforeTitle()).toBe(true);
});

test('[TC-AGU-102][FE-IT][Alternative] disables a provider title checkbox while its monitor switch is off, updating live', async ({ page }) => {
  const view = await dashboard(page);
  await view.openSettings();
  await expect(view.titleCheckbox('codex')).toBeDisabled();
  await expect(view.titleCheckbox('claude')).toBeEnabled();
  await view.monitorSwitch('codex').check();
  await expect(view.titleCheckbox('codex')).toBeEnabled();
  await view.monitorSwitch('codex').uncheck();
  await expect(view.titleCheckbox('codex')).toBeDisabled();
  await expect(view.titleCheckbox('codex')).toBeChecked();
});

test('[TC-AGU-74][FE-IT][Alternative] shows an enable-provider note and no rows when nothing is monitored', async ({ page }) => {
  const view = await dashboard(page, '', emptyQuotaResponse);
  await expect(view.alertTitle).toHaveText('No providers enabled');
  await expect(view.rows).toHaveCount(0);
});

test.describe('narrow viewport', () => {
  test.use({ viewport: { width: 390, height: 800 } });
  test('[TC-AGU-75][FE-IT][Edge] keeps the page free of horizontal scroll and lays settings tabs out horizontally', async ({ page }) => {
    const view = await dashboard(page);
    expect(await view.hasHorizontalScroll()).toBe(false);
    await view.openSettings();
    expect(await view.tabOrientation()).toBe('horizontal');
  });
});

test('[TC-AGU-76][FE-IT][Success] #settings opens the settings dialog on the first tab', async ({ page }) => {
  const view = await dashboard(page, '#settings');
  await expect(view.dialog).toBeVisible();
  expect(await view.selectedTabs()).toEqual(['General']);
});

for (const [id, section, tab] of [[77, 'general', 'General'], [78, 'notifications', 'Notifications'], [79, 'accounts', 'Accounts'], [80, 'auto-route', 'Auto-Route']]) {
  test(`[TC-AGU-${id}][FE-IT][Success] #settings/${section} selects the ${tab} tab`, async ({ page }) => {
    const view = await dashboard(page, `#settings/${section}`);
    await expect(view.dialog).toBeVisible();
    expect(await view.selectedTabs()).toEqual([tab]);
  });
}

test('[TC-AGU-81][FE-IT][Edge] an unknown settings section opens the first tab and other hashes open nothing', async ({ page }) => {
  const view = await dashboard(page, '#settings/bogus');
  await expect(view.dialog).toBeVisible();
  expect(await view.selectedTabs()).toEqual(['General']);
  const other = await dashboard(await page.context().newPage(), '#elsewhere');
  await expect(other.dialog).toBeHidden();
});

test('[TC-AGU-82][FE-IT][Alternative] a hash change while settings is open switches tab, and closing clears the hash', async ({ page }) => {
  const view = await dashboard(page, '#settings');
  await view.setHash('#settings/accounts');
  await expect.poll(() => view.selectedTabs()).toEqual(['Accounts']);
  await view.cancelSettings();
  await expect(view.dialog).toBeHidden();
  expect(await view.hash()).toBe('');
  await view.setHash('#settings/notifications');
  await expect(view.dialog).toBeVisible();
  expect(await view.selectedTabs()).toEqual(['Notifications']);
});

test('[TC-AGU-96][FE-IT][Alternative] Escape closes settings and clears the hash', async ({ page }) => {
  const view = await dashboard(page, '#settings/accounts');
  await expect(view.dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(view.dialog).toBeHidden();
  expect(await view.hash()).toBe('');
});

test('[TC-AGU-147][FE-IT][Success] preservePreviousAccounts defaults on and Save sends valid accounts without agy', async ({ page }) => {
  const view = await dashboard(page, '#settings/accounts');
  const toggle = page.getByTestId('chk_preserveAccounts_monitorPage');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  const [request] = await Promise.all([
    page.waitForRequest(req => req.url().includes('/api/settings') && req.method() === 'PUT'),
    page.getByTestId('btn_saveAlertSettings_monitorPage').click(),
  ]);
  const payload = request.postDataJSON();
  expect(payload.preservePreviousAccounts).toBe(false);
  expect(Object.keys(payload.accounts).sort()).toEqual(['claude', 'codex', 'copilot']);
  await expect(view.dialog).toBeHidden();
});

test('[TC-AGU-148][FE-IT][Success] offers Sign in another only for signed-in providers and calls /api/accounts/sign-in', async ({ page }) => {
  await page.route('**/api/accounts/sign-in', route => route.fulfill({ status: 201, json: { id: 'new-id' } }));
  const view = await dashboard(page, '#settings/accounts');
  await expect(view.signInAnotherButton('Claude')).toBeVisible();
  for (const provider of ['Agy', 'Copilot', 'Codex']) await expect(view.signInAnotherButton(provider)).toBeHidden();
  const [request] = await Promise.all([
    page.waitForRequest(req => req.url().endsWith('/api/accounts/sign-in') && req.method() === 'POST'),
    view.signInAnotherButton('Claude').click(),
  ]);
  expect(request.postDataJSON()).toEqual({ provider: 'claude' });
});

test('[TC-AGU-149][FE-IT][Success] shows all account names, keeps Configurations open with agy, hides codex until signed in, and removes preserved accounts', async ({ page }) => {
  const multiAccounts = {
    claude: [{ id: 'cli', login: 'dev@example.com', kind: 'current' }],
    agy: [
      { id: 'cli', login: 'primary@example.com', kind: 'current' },
      { id: '11111111-1111-4111-8111-111111111111', login: 'second@example.com', kind: 'managed', origin: 'preserved' },
    ],
    copilot: [],
    codex: [],
  };
  const view = await dashboard(page, '#settings/accounts', quotaResponse({ accounts: multiAccounts }));
  await expect(page.locator('[data-account-provider="agy"] .account-login')).toHaveText('primary@example.com, second@example.com');
  await expect(page.getByTestId('sec_accountConfigurations_monitorPage')).toBeVisible();
  await expect(page.getByTestId('btn_advancedAgyAccounts_monitorPage')).toBeVisible();
  await expect(page.locator('[data-manual-provider="codex"]')).toBeHidden();

  await page.getByTestId('btn_advancedAgyAccounts_monitorPage').click();
  await expect(page.locator('[data-manual-provider="agy"] .detected-accounts')).toContainText('Preserved account');
  await page.route('**/api/accounts/remove', route => route.fulfill({ status: 200, json: { removed: true } }));
  page.once('dialog', dialog => dialog.accept());
  const [removeReq] = await Promise.all([
    page.waitForRequest(req => req.url().endsWith('/api/accounts/remove') && req.method() === 'POST'),
    page.getByTestId('btn_removeManagedAccount-11111111-1111-4111-8111-111111111111_monitorPage').click(),
  ]);
  expect(removeReq.postDataJSON()).toEqual({
    provider: 'agy', id: '11111111-1111-4111-8111-111111111111', confirm: true,
  });
});

test('[TC-AGU-150][FE-IT][Success] General Session estimation and Notifications Watch threshold & test are open by default', async ({ page }) => {
  const view = await dashboard(page, '#settings/general');
  await expect(page.getByTestId('sec_generalSessionEstimation_monitorPage')).toBeVisible();
  await expect(page.getByTestId('txt_sessionCost_monitorPage')).toBeVisible();
  await view.selectTab('notifications');
  await expect(page.getByTestId('sec_notificationWatchAndTest_monitorPage')).toBeVisible();
  await expect(page.getByTestId('txt_watchThreshold_monitorPage')).toBeVisible();
});

test('[TC-AGU-151][FE-IT][Success] real API + UI round-trip for claude, agy, copilot, codex Sign in another, Save, quota, and Remove', async ({ page }) => {
  const makeJwt = payload => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-usage-e2e-'));
  const env = { HOME: dir, AGENT_USAGE_STATE_DIR: dir, AI_QUOTA_DIR: dir };
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({
    providers: { claude: true, agy: true, copilot: true, codex: true },
  }));
  await mkdir(path.join(dir, '.claude'), { recursive: true });
  await writeFile(path.join(dir, '.claude', '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: 'u-c1', emailAddress: 'c1@example.com' },
  }));
  await mkdir(path.join(dir, '.gemini', 'antigravity-cli'), { recursive: true });
  await writeFile(path.join(dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({
    token: 'tok-1', id_token_email: 'agy1@example.com',
  }));
  await mkdir(path.join(dir, '.copilot'), { recursive: true });
  await writeFile(path.join(dir, '.copilot', 'config.json'), JSON.stringify({
    lastLoggedInUser: { host: 'https://github.com', login: 'g1' },
  }));
  await mkdir(path.join(dir, '.codex'), { recursive: true });
  await writeFile(path.join(dir, '.codex', 'auth.json'), JSON.stringify({
    tokens: { id_token: makeJwt({ email: 'x1@example.com' }) },
  }));

  const sec = Math.floor(NOW / 1000);
  const realServer = await startServer({
    port: 0,
    env,
    now: () => NOW,
    notify: async () => {},
    openLogin: async ({ provider, home }) => {
      if (provider === 'claude') {
        await writeFile(path.join(home, '.claude.json'), JSON.stringify({
          oauthAccount: { accountUuid: 'u-c2', emailAddress: 'c2@example.com' },
        }));
      } else if (provider === 'agy') {
        await mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
        await writeFile(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({
          token: 'tok-2', id_token_email: 'agy2@example.com',
        }));
      } else if (provider === 'copilot') {
        await writeFile(path.join(home, 'config.json'), JSON.stringify({
          lastLoggedInUser: { host: 'https://github.com', login: 'g2' },
        }));
      } else if (provider === 'codex') {
        await writeFile(path.join(home, 'auth.json'), JSON.stringify({
          tokens: { id_token: makeJwt({ email: 'x2@example.com' }) },
        }));
      }
    },
    probeQuota: async (provider, probeEnv) => {
      const isSecond = {
        claude: Boolean(probeEnv.CLAUDE_CONFIG_DIR),
        agy: probeEnv.HOME !== dir,
        copilot: Boolean(probeEnv.COPILOT_HOME),
        codex: Boolean(probeEnv.CODEX_HOME),
      }[provider];
      if (provider === 'copilot') {
        return { captured: NOW, windows: { monthly: { remaining: isSecond ? 51 : 81, resetsAt: sec + 3600 } } };
      }
      const base = { claude: [88, 64], agy: [76, 31], codex: [92, 71] }[provider];
      return {
        captured: NOW,
        windows: {
          '5h': { remaining: isSecond ? base[0] - 30 : base[0], resetsAt: sec + 3600 },
          '7d': { remaining: isSecond ? base[1] - 15 : base[1], resetsAt: sec + 7200 },
        },
      };
    },
  });

  try {
    const baseUrl = `http://127.0.0.1:${realServer.address().port}`;
    await page.clock.install({ time: NOW });
    await page.goto(`${baseUrl}#settings/accounts`);
    await expect(page.getByTestId('dlg_alertSettings_monitorPage')).toBeVisible();

    const addedIds = {};
    for (const [label, key] of [['Claude', 'claude'], ['Agy', 'agy'], ['Copilot', 'copilot'], ['Codex', 'codex']]) {
      const [signInRes] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/accounts/sign-in') && res.request().method() === 'POST'),
        page.getByTestId(`btn_signInAnother${label}Account_monitorPage`).click(),
      ]);
      expect(signInRes.status()).toBe(201);
      addedIds[key] = (await signInRes.json()).id;
    }

    // Real Save settings (PUT /api/settings).
    const [saveRes] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/settings') && res.request().method() === 'PUT'),
      page.getByTestId('btn_saveAlertSettings_monitorPage').click(),
    ]);
    expect(saveRes.status()).toBe(200);
    await expect(page.getByTestId('dlg_alertSettings_monitorPage')).toBeHidden();

    // Hit real GET /api/quota and assert UI matches API response for all 4 providers.
    const apiData = await page.request.get(`${baseUrl}/api/quota`).then(r => r.json());
    await page.reload();
    await page.locator('#alert-title').filter({ hasNotText: 'Loading' }).waitFor();

    for (const [provider, expectedLogins] of [
      ['claude', ['c1@example.com', 'c2@example.com']],
      ['agy', ['agy1@example.com', 'agy2@example.com']],
      ['copilot', ['g1', 'g2']],
      ['codex', ['x1@example.com', 'x2@example.com']],
    ]) {
      const apiRows = apiData.quota.filter(r => r.provider === provider);
      expect(apiRows.map(r => r.login)).toEqual(expectedLogins);
      const uiRows = page.locator(`#quota-rows .plan-row[data-provider="${provider}"]`);
      await expect(uiRows).toHaveCount(apiRows.length);
      for (let i = 0; i < apiRows.length; i += 1) {
        await expect(uiRows.nth(i)).toContainText(apiRows[i].login);
        for (const win of apiRows[i].windows) {
          await expect(uiRows.nth(i)).toContainText(`${Math.floor(win.remaining)}%`);
        }
      }
    }

    // Open Settings -> Accounts, verify all 4 show both names, and remove the managed agy account via real API.
    await page.getByTestId('btn_openAlertSettings_monitorPage').click();
    await page.getByTestId('tab_settingsAccounts_monitorPage').click();
    await expect(page.locator('[data-account-provider="claude"] .account-login')).toHaveText('c1@example.com, c2@example.com');
    await expect(page.locator('[data-account-provider="agy"] .account-login')).toHaveText('agy1@example.com, agy2@example.com');
    await expect(page.locator('[data-account-provider="copilot"] .account-login')).toHaveText('g1, g2');
    await expect(page.locator('[data-account-provider="codex"] .account-login')).toHaveText('x1@example.com, x2@example.com');
    await expect(page.locator('[data-manual-provider="codex"]')).toBeVisible();

    await page.getByTestId('btn_advancedAgyAccounts_monitorPage').click();
    page.once('dialog', dialog => dialog.accept());
    const [rmRes] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/accounts/remove') && res.request().method() === 'POST'),
      page.getByTestId(`btn_removeManagedAccount-${addedIds.agy}_monitorPage`).click(),
    ]);
    expect(rmRes.status()).toBe(200);

    const afterApi = await page.request.get(`${baseUrl}/api/quota`).then(r => r.json());
    expect(afterApi.quota.filter(r => r.provider === 'agy').length).toBe(1);
  } finally {
    await new Promise(resolve => realServer.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
