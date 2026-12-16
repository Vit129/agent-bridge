import { spawnSync } from "node:child_process";

import { changedFiles, git, outsideOwned, taskBranch } from "./team-git.mjs";
import { appendBoard, readTasks, setStatus } from "./team-store.mjs";

// Merges done tasks into the integration branch one at a time (the caller serialises calls).
// Per task: owned_files check -> merge -> test command. A conflict gets the owner one fix turn
// (runFix); a second conflict stops the team for a human. Returns { merged, blocked, stopped }.
export async function mergeDone({ dir, repo, teamId, base, integrationDir, testCommand = null, runFix }) {
  const out = { merged: [], blocked: [], stopped: null };
  for (const task of readTasks(dir).filter(t => t.status === "done")) {
    const branch = taskBranch(teamId, task.id);
    const outside = task.owned_files.length ? outsideOwned(changedFiles(repo, base, branch), task.owned_files) : [];
    if (outside.length) {
      setStatus(dir, task.id, "blocked", { reason: `edited outside owned_files: ${outside.join(", ")}` });
      appendBoard(dir, { task: task.id, event: "blocked", files: outside });
      out.blocked.push(task.id);
      continue;
    }
    let merged = git(integrationDir, ["merge", "--no-ff", "-m", `merge task ${task.id}`, branch], { allowFail: true });
    if (!merged.ok) {
      git(integrationDir, ["merge", "--abort"], { allowFail: true });
      await runFix(task, { conflict: merged.stdout || merged.stderr });
      merged = git(integrationDir, ["merge", "--no-ff", "-m", `merge task ${task.id}`, branch], { allowFail: true });
      if (!merged.ok) {
        git(integrationDir, ["merge", "--abort"], { allowFail: true });
        setStatus(dir, task.id, "blocked", { reason: "merge conflict after one fix turn" });
        appendBoard(dir, { task: task.id, event: "conflict-stop" });
        out.stopped = `Task ${task.id} still conflicts after one fix turn. A human must resolve it.`;
        out.blocked.push(task.id);
        return out;
      }
    }
    if (testCommand) {
      const test = spawnSync(testCommand, { cwd: integrationDir, shell: true, encoding: "utf8" });
      if (test.status !== 0) {
        git(integrationDir, ["reset", "--hard", "HEAD~1"]);
        setStatus(dir, task.id, "blocked", { reason: "tests failed after merge" });
        appendBoard(dir, { task: task.id, event: "tests-failed", tail: `${test.stdout}${test.stderr}`.slice(-300) });
        out.blocked.push(task.id);
        continue;
      }
    }
    setStatus(dir, task.id, "merged");
    appendBoard(dir, { task: task.id, event: "merged" });
    out.merged.push(task.id);
  }
  return out;
}
