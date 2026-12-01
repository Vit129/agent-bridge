import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROGRESS = "ai-sdlc-task-progress.md";

// Where the AODD memory vault keeps this workspace's plans. AGENT_MEMORY_ROOT wins (same override
// memory_root.py honors); otherwise ask the AODD helper when it is installed. Missing helper = no brief.
function memoryRoot(workspaceRoot, env) {
  if (env.AGENT_MEMORY_ROOT) return env.AGENT_MEMORY_ROOT;
  const helper = path.join(os.homedir(), ".claude", "scripts", "lib", "memory_root.py");
  if (!fs.existsSync(helper)) return null;
  const result = spawnSync("python3", [helper, workspaceRoot], { encoding: "utf8", timeout: 3000 });
  return result.status === 0 ? result.stdout.trim() : null;
}

// Resume protocol of the AODD progress spec: newest feature progress file with an open task,
// its handoff.md when present, and the first `[ ]` task. Never invents a new format.
export function findProgressBrief(workspaceRoot, env = process.env) {
  try {
    const plans = path.join(memoryRoot(workspaceRoot, env) ?? "", "plans");
    const candidates = fs.readdirSync(plans)
      .map(feature => path.join(plans, feature, PROGRESS))
      .filter(file => fs.existsSync(file))
      .map(file => ({ file, mtime: fs.statSync(file).mtimeMs, open: /^\s*[-*] \[ \] (.+)$/m.exec(fs.readFileSync(file, "utf8")) }))
      .filter(({ open }) => open)
      .sort((a, b) => b.mtime - a.mtime);
    if (!candidates.length) return null;
    const { file, open } = candidates[0];
    const handoff = path.join(path.dirname(file), "handoff.md");
    return { progressFile: file, nextTask: open[1].trim(), ...(fs.existsSync(handoff) ? { handoffFile: handoff } : {}) };
  } catch {
    return null; // The vault is optional for independently installed plugins.
  }
}

export function briefText(brief) {
  if (!brief) return "";
  return `Brief: read ${brief.handoffFile ? `${brief.handoffFile}, then ` : ""}${brief.progressFile}; resume at the first open task: ${brief.nextTask}.`;
}

const provider = name => (name === "agy" ? "agy" : "Claude");

// Advisory text: names the deciding window and numbers, says nothing was started, how to proceed anyway.
// userFacing: the text reaches the user directly (hook), so it says what the user can choose.
export function recommendationMessage(prefix, requested, decision, brief, userFacing = false) {
  const { five, week, critical, low, weeklyFloor } = decision.detail ?? {};
  const numbers = decision.detail ? ` ${provider(requested)} 5h ${five}%, 7d ${week}% (Critical ${critical}%, Low ${low}%, weekly floor ${weeklyFloor}%).` : "";
  return [
    `${prefix} to ${provider(decision.target)}. Recommend: run this job in ${provider(decision.target)} instead of ${provider(requested)}; it was not started.`,
    `${decision.reason}${numbers}`,
    userFacing
      ? `The user can choose to run it in ${provider(requested)} anyway with --route off.`
      : `To run it in ${provider(requested)} anyway, repeat the command with --route off. Relay this to the user and ask which to use; do not decide alone.`,
    briefText(brief)
  ].filter(Boolean).join(" ");
}
