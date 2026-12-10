import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { isWorkingTreeDirty } from "./git.mjs";
import { runCommand } from "./process.mjs";

// Bump alongside version.json at the repo root whenever a feature ships.
export const CURRENT_VERSION = 47;

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = "Vit129/agent-bridge";
const VERSION_URL = `https://raw.githubusercontent.com/${REPO}/main/version.json`;
const FETCH_TIMEOUT_MS = 2500;
const CONFIG_DIR = path.join(os.homedir(), ".config", "agent-bridge");
const DISMISS_FILE = path.join(CONFIG_DIR, "update-dismissed");

export function extractRepoName(remoteUrl) {
  const trimmed = String(remoteUrl ?? "").trim().replace(/[\\/]+$/, "").replace(/\.git$/i, "");
  if (!trimmed) {
    return "";
  }
  // Windows paths (a local-path remote) use backslashes.
  const parts = trimmed.split(/[\\/:]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

// plugins/agy/scripts/lib -> repository root.
export const ROOT_PACKAGE_JSON = path.resolve(PLUGIN_DIR, "../../../../package.json");

function getExpectedRepoName() {
  try {
    const pkgPath = ROOT_PACKAGE_JSON;
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      const repoField = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
      const fromPkg = extractRepoName(repoField);
      if (fromPkg) {
        return fromPkg;
      }
    }
  } catch {
    // Fall back to VERSION_URL when package.json is absent (e.g. marketplace cache).
  }
  return new URL(VERSION_URL).pathname.split("/").filter(Boolean)[1];
}

export function verifyOriginRemote(gitRoot, { run = runCommand } = {}) {
  if (!gitRoot) {
    return { ok: false, reason: "not-a-git-checkout" };
  }
  const result = run("git", ["remote", "get-url", "origin"], { cwd: gitRoot });
  if (result.error || result.status !== 0) {
    return {
      ok: false,
      reason: "missing-origin-remote",
      detail: (result.stderr || result.error?.message || "").trim()
    };
  }
  const remoteUrl = (result.stdout || "").trim();
  const expected = getExpectedRepoName();
  const actual = extractRepoName(remoteUrl);
  if (!actual || actual.toLowerCase() !== expected.toLowerCase()) {
    return {
      ok: false,
      reason: "wrong-repo",
      detail: `origin "${remoteUrl}" does not match repository "${expected}"`
    };
  }
  return { ok: true, remoteUrl, repoName: actual };
}

function findGitRoot(startDir) {
  const result = runCommand("git", ["rev-parse", "--show-toplevel"], { cwd: startDir });
  if (result.error || result.status !== 0) {
    return null;
  }
  return result.stdout.trim() || null;
}

async function fetchRemoteVersion() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(VERSION_URL, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    const data = await response.json();
    if (typeof data.version !== "number") {
      return { ok: false, reason: "version.json missing numeric \"version\" field" };
    }
    return { ok: true, data };
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timed out" : error instanceof Error ? error.message : String(error);
    return { ok: false, reason };
  } finally {
    clearTimeout(timer);
  }
}

function readDismissedVersion() {
  try {
    const raw = fs.readFileSync(DISMISS_FILE, "utf8").trim();
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function writeDismissedVersion(version) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(DISMISS_FILE, `${version}\n`, "utf8");
  } catch {
    // best-effort only
  }
}

// Checks the git-clone install path for a newer version.json on GitHub and,
// when found, either reports it (dirty tree) or hands the caller enough to
// ask the user for confirmation before pulling (clean tree). Never pulls
// itself; the session-start hook pulls through applyGitCloneUpdate unless AGENT_BRIDGE_AUTO_UPDATE=0 — see commands/update.md (Claude) or codex/skills/agy/SKILL.md (Codex) for the confirm-then-pull step.
export async function checkGitCloneUpdate(startDir = PLUGIN_DIR) {
  const gitRoot = findGitRoot(startDir);
  if (!gitRoot) {
    return { checked: false, reason: "not-a-git-checkout" };
  }
  const remoteCheck = verifyOriginRemote(gitRoot);
  if (!remoteCheck.ok) {
    return { checked: false, gitRoot, reason: remoteCheck.reason, detail: remoteCheck.detail };
  }

  const remote = await fetchRemoteVersion();
  if (!remote.ok) {
    return { checked: false, gitRoot, reason: remote.reason };
  }

  const { version: remoteVersion, updated, summary } = remote.data;
  if (remoteVersion <= CURRENT_VERSION) {
    return { checked: true, gitRoot, currentVersion: CURRENT_VERSION, remoteVersion, updateAvailable: false };
  }

  const dismissedVersion = readDismissedVersion();
  if (dismissedVersion !== null && dismissedVersion >= remoteVersion) {
    return {
      checked: true,
      gitRoot,
      currentVersion: CURRENT_VERSION,
      remoteVersion,
      updateAvailable: true,
      dismissed: true
    };
  }

  const dirty = isWorkingTreeDirty(gitRoot);

  return {
    checked: true,
    gitRoot,
    currentVersion: CURRENT_VERSION,
    remoteVersion,
    updated,
    summary,
    updateAvailable: true,
    dismissed: false,
    dirty
  };
}

// Auto-update is on unless AGENT_BRIDGE_AUTO_UPDATE=0. It only fast-forwards a clean clone, never with local edits.
export function autoUpdateEnabled(env = process.env) {
  return env.AGENT_BRIDGE_AUTO_UPDATE !== "0";
}

export function applyGitCloneUpdate(report, { run = runCommand } = {}) {
  if (!report.checked || !report.updateAvailable || report.dismissed) {
    return { applied: false, reason: "no-update" };
  }
  if (report.dirty) {
    return { applied: false, reason: "dirty-tree" };
  }
  const remoteCheck = verifyOriginRemote(report.gitRoot, { run });
  if (!remoteCheck.ok) {
    return { applied: false, reason: remoteCheck.reason, detail: remoteCheck.detail };
  }
  const result = run("git", ["pull", "--ff-only"], { cwd: report.gitRoot });
  if (result.error || result.status !== 0) {
    return { applied: false, reason: "pull-failed", detail: (result.stderr || result.error?.message || "").trim() };
  }
  return { applied: true, from: report.currentVersion, to: report.remoteVersion };
}

export function dismissUpdate(version) {
  writeDismissedVersion(version);
}

export function formatUpdateNotice(report) {
  if (!report.checked || !report.updateAvailable || report.dismissed) {
    return null;
  }
  const versionLabel = `v${report.currentVersion} -> v${report.remoteVersion}`;
  if (report.dirty) {
    return `agent-bridge git update available (${versionLabel}): working tree has uncommitted changes, pull manually later.`;
  }
  return `agent-bridge git update available (${versionLabel}, ${report.updated}): ${report.summary}. Run /agy:update (Claude) or $agy update (Codex) to review and pull.`;
}
