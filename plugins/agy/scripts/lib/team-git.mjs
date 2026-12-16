import { spawnSync } from "node:child_process";
import path from "node:path";

export function git(cwd, args, { allowFail = false } = {}) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0 && !allowFail) throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout).trim()}`);
  return { ok: res.status === 0, stdout: (res.stdout ?? "").trim(), stderr: (res.stderr ?? "").trim() };
}

export const taskBranch = (teamId, taskId) => `team/${teamId}/${taskId}`;
export const integrationBranch = teamId => `team/${teamId}/integration`;

// One worktree per branch; it is the runner's cwd. Reuses the branch when it already exists (a retry).
export function addWorktree(repo, dir, branch, base) {
  const exists = git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }).ok;
  git(repo, exists ? ["worktree", "add", dir, branch] : ["worktree", "add", "-b", branch, dir, base]);
  return dir;
}

export const changedFiles = (repo, base, branch) => git(repo, ["diff", "--name-only", `${base}...${branch}`]).stdout.split("\n").filter(Boolean);

// An owned entry is a file, a directory (prefix) or a "dir/**" pattern.
export function isOwned(file, owned) {
  return owned.some(entry => {
    const prefix = entry.replace(/\/\*\*$/, "").replace(/\/$/, "");
    return file === prefix || file.startsWith(`${prefix}/`) || path.posix.normalize(file) === path.posix.normalize(entry);
  });
}

export const outsideOwned = (files, owned) => files.filter(file => !isOwned(file, owned));
