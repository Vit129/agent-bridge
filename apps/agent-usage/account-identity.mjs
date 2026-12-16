import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cliHome, defaultCliHome } from './accounts.mjs';

async function readConfig(file, leadingComments = false) {
  try {
    const text = await readFile(file, 'utf8');
    return JSON.parse(leadingComments ? text.replace(/^(?:[^\S\r\n]*\/\/[^\r\n]*\r?\n)+/, '') : text);
  } catch {
    return undefined;
  }
}

async function modifiedAt(file) {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return 0;
  }
}

function email(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[^\s\p{C}@]+@[^\s\p{C}@]+$/u.test(value) ? value : undefined;
}

const planLabels = new Map(Object.entries({
  free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', max: 'Max', max_5x: 'Max 5×', max_20x: 'Max 20×',
  ultra: 'Ultra', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu',
}));

function claudeIdentity(config) {
  const account = config?.oauthAccount;
  const login = email(account?.emailAddress);
  const organization = account?.organizationType;
  const tier = typeof organization === 'string' && organization.startsWith('claude_') ? organization.slice(7) : undefined;
  const accountUuid = typeof account?.accountUuid === 'string' ? account.accountUuid : undefined;
  return {
    login, plan: planLabels.get(account?.seatTier) ?? planLabels.get(tier),
    accountUuid, resetCache: config?.unusedLimitResetStatusCache,
  };
}

async function readAgyLogLogin(home) {
  try {
    const text = await readFile(path.join(home, 'cli.log'), 'utf8');
    let match;
    let found;
    const pattern = /applyAuthResult:\s*email=([^\s,]+)/g;
    while ((match = pattern.exec(text)) !== null) found = email(match[1]);
    return found;
  } catch {
    return undefined;
  }
}

async function readCliIdentity(provider, home, env) {
  if (provider === 'claude') {
    const scoped = claudeIdentity(await readConfig(path.join(home, '.claude.json')));
    if (home !== defaultCliHome(provider, env)) return scoped;
    const legacy = claudeIdentity(await readConfig(path.join(home, '..', '.claude.json')));
    if (!scoped.accountUuid && !scoped.login) return legacy;
    // Without CLAUDE_CONFIG_DIR, Claude Code writes the home-level file; a scoped copy can be a stale leftover.
    const [scopedTime, legacyTime] = await Promise.all([
      modifiedAt(path.join(home, '.claude.json')), modifiedAt(path.join(home, '..', '.claude.json')),
    ]);
    if ((legacy.accountUuid || legacy.login) && legacyTime > scopedTime) return legacy;
    if (scoped.accountUuid && scoped.accountUuid === legacy.resetCache?.accountUuid && !scoped.resetCache) {
      return { ...scoped, resetCache: legacy.resetCache };
    }
    return scoped;
  }
  if (provider === 'codex') {
    const auth = await readConfig(path.join(home, 'auth.json'));
    if (typeof auth?.tokens?.id_token !== 'string') return {};
    const parts = auth.tokens.id_token.split('.');
    if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return {};
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return {
        login: email(payload?.email),
        plan: planLabels.get(payload?.['https://api.openai.com/auth']?.chatgpt_plan_type),
      };
    } catch {
      return {};
    }
  }
  if (provider === 'copilot') {
    const config = await readConfig(path.join(home, 'config.json'), true);
    const user = config?.lastLoggedInUser ??
      (config?.loggedInUsers?.length === 1 ? config.loggedInUsers[0] : undefined);
    const login = user?.login;
    return { login: typeof login === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(login) ? login : undefined };
  }
  if (provider === 'agy') {
    const readAgyLogin = async dir =>
      email((await readConfig(path.join(dir, 'antigravity-oauth-token')))?.id_token_email) ??
      email((await readConfig(path.join(dir, 'google_accounts.json')))?.active);
    const login = await readAgyLogin(home);
    if (login) return { login };
    if (home !== defaultCliHome(provider, env)) {
      return { login: await readAgyLogin(path.join(home, '.gemini', 'antigravity-cli')) };
    }
    // On macOS, agy CLI stores its token in Keychain when AGY_CLI_FORCE_FILE_TOKEN_STORAGE is unset;
    // prefer the runtime CLI log over ~/.gemini/google_accounts.json, which can hold a stale Google login.
    return { login: await readAgyLogLogin(home) };
  }
  return {};
}

export function desktopAppDataDirectory(env = process.env, platform = process.platform) {
  const home = env.HOME || os.homedir();
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA || path.join(env.USERPROFILE || home, 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME || path.join(home, '.config');
}

// Newest-first is not guaranteed, so the first config whose account UUID matches the folder wins.
async function findClaudeSessionAccount(directory, uuid, depth = 0) {
  if (depth > 5) return undefined;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findClaudeSessionAccount(path.join(directory, entry.name), uuid, depth + 1);
    if (found) return found;
  }
  if (path.basename(directory) !== '.claude') return undefined;
  const account = (await readConfig(path.join(directory, '.claude.json')))?.oauthAccount;
  return account?.accountUuid === uuid && email(account.emailAddress) ? account : undefined;
}

// VS Code keeps the signed-in GitHub login as an ItemTable key `github-<login>` (usage keys end in `-usages`).
// node:sqlite exists from Node 22.5; older runtimes skip VS Code detection rather than failing.
async function readVsCodeCopilotLogin(appData) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return undefined;
  }
  const file = path.join(appData, 'Code', 'User', 'globalStorage', 'state.vscdb');
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare("SELECT key FROM ItemTable WHERE key LIKE 'github-%' AND key NOT LIKE 'github-%-usages'").all();
    for (const { key } of rows) {
      const login = key.slice('github-'.length);
      if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(login)) return login;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

// Desktop apps keep their own sign-in, separate from the CLI config homes.
async function readDesktopIdentity(provider, env, platform) {
  const appData = desktopAppDataDirectory(env, platform);
  if (provider === 'copilot') {
    const login = await readVsCodeCopilotLogin(appData);
    return login ? { login } : {};
  }
  if (provider === 'agy') {
    const storage = await readConfig(path.join(appData, 'Antigravity', 'app_storage.json'));
    return { login: email(storage?.['agy.onboarding.lastLoginUsername'] ?? storage?.jetski?.onboarding?.lastLoginUsername) };
  }
  if (provider === 'claude') {
    const claudeDir = path.join(appData, 'Claude');
    const uuid = (await readConfig(path.join(claudeDir, 'config.json')))?.lastKnownAccountUuid;
    if (typeof uuid !== 'string') return {};
    const account = await findClaudeSessionAccount(path.join(claudeDir, 'local-agent-mode-sessions', uuid), uuid);
    return account ? { login: email(account.emailAddress), accountUuid: uuid } : {};
  }
  return {};
}

async function readAccountIdentity(provider, home, env, platform) {
  const identity = await readCliIdentity(provider, home, env);
  if (identity.login || home !== defaultCliHome(provider, env)) return identity;
  const desktop = await readDesktopIdentity(provider, env, platform);
  if (desktop.login) return { ...identity, ...desktop };
  if (provider === 'agy') {
    return { ...identity, login: email((await readConfig(path.join(home, '..', 'google_accounts.json')))?.active) };
  }
  return identity;
}

export async function discoverAccounts(provider, manual, managed, env, platform = process.platform) {
  const currentHome = cliHome(provider, env);
  const defaultHome = defaultCliHome(provider, env);
  const local = [{ kind: 'current', home: currentHome }];
  if (defaultHome !== currentHome) local.push({ kind: 'default', home: defaultHome });
  const profiles = [
    ...local,
    ...manual.map(account => ({ ...account, kind: 'manual' })),
    ...managed.map(account => ({ ...account, kind: 'managed' })),
  ];
  const homes = new Set(profiles.map(profile => profile.home));
  const identities = new Map(await Promise.all([...homes].map(async home => {
    return [home, await readAccountIdentity(provider, home, env, platform)];
  })));
  return {
    current: identities.get(currentHome),
    profiles: profiles.map(profile => ({ ...profile, ...identities.get(profile.home) }))
      .filter(profile => profile.login || profile.accountUuid || profile.kind === 'manual' || profile.kind === 'managed'),
  };
}
