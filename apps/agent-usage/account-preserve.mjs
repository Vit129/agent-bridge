import {
  lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { cliHome, defaultCliHome } from './accounts.mjs';
import { promotePreservedHome } from './managed-accounts.mjs';

const stateFileName = 'account-identity-state.json';
const snapshotsDirName = 'account-snapshots';
const providers = ['claude', 'codex', 'copilot', 'agy'];

const credentialSpecs = {
  claude: [
    { name: '.claude.json', fallbackParent: true },
    { name: '.credentials.json' },
  ],
  codex: [{ name: 'auth.json' }],
  copilot: [{ name: 'config.json' }],
  // ~/.gemini/google_accounts.json is shared with other Google logins; the token names the agy account.
  agy: [{ name: 'antigravity-oauth-token' }],
};

export function identityKey(provider, identity) {
  if (!identity || typeof identity !== 'object') return null;
  if (provider === 'claude') return identity.accountUuid || identity.login || null;
  if (provider === 'codex' || provider === 'copilot' || provider === 'agy') return identity.login || null;
  return null;
}

function safeStatFile(file) {
  try {
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return info;
  } catch {
    return null;
  }
}

function safeIsDir(dir) {
  try {
    const info = lstatSync(dir);
    return !info.isSymbolicLink() && info.isDirectory();
  } catch {
    return false;
  }
}

function readIdentityState(directory) {
  const file = path.join(directory, stateFileName);
  try {
    if (!safeStatFile(file)) return {};
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeIdentityState(directory, state) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, stateFileName);
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

function resolveSourceFiles(provider, home, defaultHome) {
  if (!safeIsDir(home)) return [];
  const specs = credentialSpecs[provider] ?? [];
  const resolved = [];
  for (const spec of specs) {
    let source = path.join(home, spec.name);
    let info = safeStatFile(source);
    if (spec.fallbackParent && home === defaultHome) {
      // Stage whichever copy the CLI wrote last, matching how the identity is read.
      const parentSource = path.join(home, '..', spec.name);
      const parentInfo = safeStatFile(parentSource);
      if (parentInfo && (!info || parentInfo.mtimeMs > info.mtimeMs)) {
        source = parentSource;
        info = parentInfo;
      }
    }
    if (info) resolved.push({ name: spec.name, source, mtimeMs: info.mtimeMs, size: info.size });
  }
  return resolved;
}

function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) return false;
  return true;
}

function stageSnapshot(directory, provider, sourceFiles) {
  const root = path.join(directory, snapshotsDirName);
  if (!ensurePrivateDir(root)) return false;
  const stageDir = path.join(root, provider);
  if (!ensurePrivateDir(stageDir)) return false;
  const keep = new Set(sourceFiles.map(file => file.name));
  for (const name of readdirSync(stageDir)) {
    const stale = path.join(stageDir, name);
    if (!keep.has(name) && safeStatFile(stale)) rmSync(stale, { force: true });
  }
  for (const file of sourceFiles) {
    const dest = path.join(stageDir, file.name);
    const existing = lstatSync(dest, { throwIfNoEntry: false });
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) continue;
    const temp = path.join(stageDir, `.tmp-${file.name}-${process.pid}-${Date.now()}`);
    writeFileSync(temp, readFileSync(file.source), { mode: 0o600, flag: 'wx' });
    renameSync(temp, dest);
  }
  return true;
}

function filesChanged(prevFiles, sourceFiles) {
  if (!prevFiles || Object.keys(prevFiles).length !== sourceFiles.length) return true;
  return sourceFiles.some(file => {
    const prev = prevFiles[file.name];
    return !prev || prev.mtimeMs !== file.mtimeMs || prev.size !== file.size;
  });
}

export function clearSnapshots(directory) {
  for (const target of [path.join(directory, snapshotsDirName), path.join(directory, stateFileName)]) {
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) continue;
    rmSync(target, { recursive: true, force: true });
  }
}

export function reconcilePreservedAccounts({
  directory, env = process.env, settings, accountsByProvider, now = Date.now,
}) {
  if (!settings?.preservePreviousAccounts) {
    clearSnapshots(directory);
    return { staged: [], promoted: [] };
  }
  const state = readIdentityState(directory);
  const staged = [];
  const promoted = [];
  let stateChanged = false;

  for (const provider of providers) {
    const accounts = accountsByProvider?.[provider];
    if (!accounts) continue;
    const key = identityKey(provider, accounts.current);
    if (!key) continue;

    const prev = state[provider];
    const home = cliHome(provider, env);
    const defaultHome = defaultCliHome(provider, env);
    const stageDir = path.join(directory, snapshotsDirName, provider);
    if (prev?.identityKey && prev.identityKey !== key && (!prev.home || prev.home === home) && safeIsDir(stageDir)) {
      const manualOwns = (accounts.profiles ?? []).some(
        profile => profile.kind === 'manual' && identityKey(provider, profile) === prev.identityKey,
      );
      if (!manualOwns) {
        const result = promotePreservedHome(directory, provider, stageDir, {
          origin: 'preserved',
          identityKey: prev.identityKey,
          preservedAt: now(),
        });
        if (result) promoted.push({ provider, id: result.id, identityKey: prev.identityKey });
      }
    }

    const sourceFiles = resolveSourceFiles(provider, home, defaultHome);
    const needsStage = prev?.identityKey !== key || prev?.home !== home || filesChanged(prev?.files, sourceFiles);
    if (needsStage && sourceFiles.length > 0 && stageSnapshot(directory, provider, sourceFiles)) {
      staged.push(provider);
      state[provider] = {
        identityKey: key,
        home,
        files: Object.fromEntries(sourceFiles.map(file => [file.name, { mtimeMs: file.mtimeMs, size: file.size }])),
      };
      stateChanged = true;
    } else if (prev?.identityKey !== key || prev?.home !== home) {
      state[provider] = { identityKey: key, home, files: {} };
      stateChanged = true;
    }
  }

  if (stateChanged) writeIdentityState(directory, state);
  return { staged, promoted };
}
