import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { assessPart, planTasks, reservedOn, resolveAgentUsageState, splitSessions } from "./quota-route.mjs";

// Also shipped by the companion plugin for the other host (scripts/build-cc-for-agy.mjs). Keep identical.
// A split plan is a list of tasks, each sent to claude or agy. Either host can be the source.

export const PROVIDERS = ["claude", "agy"];
// A Claude task edits files and can run long; the one-shot default (5 min) would cut it off.
export const CLAUDE_TASK_TIMEOUT_MS = 60 * 60 * 1000;

// --parallel <n>: how many tasks may run at once. Absent means one after another.
export function parseParallel(value) {
  if (value === undefined) return 1;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error("--parallel must be a whole number from 1 to 8.");
  return n;
}

export function parseFrom(value, fallback) {
  const from = value ?? fallback;
  if (!PROVIDERS.includes(from)) throw new Error("--from must be agy or claude.");
  return from;
}

function shorten(text, limit) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

// Tasks come from a JSON file (an array, or { tasks: [...] }), or one job spread over --parts tasks.
// Each task: { text, sessions?, provider?: "claude"|"agy", model?, effort?, dependsOn?: [index] }.
export function readTasksInput({ tasksFile, cwd, taskText, sessions = 1, parts }) {
  if (tasksFile) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(cwd, tasksFile), "utf8"));
    const list = Array.isArray(raw) ? raw : raw?.tasks;
    if (!Array.isArray(list) || list.length === 0) throw new Error("Tasks file has no tasks.");
    return list.map((task, i) => normalizeTask(typeof task === "string" ? { text: task } : task, i));
  }
  const counts = parts !== undefined ? splitSessions(sessions, parts) : [sessions];
  return counts.map((count, i) => normalizeTask({
    text: counts.length > 1 ? `${taskText}\n\n(Part ${i + 1} of ${counts.length}: rewrite this to the part's own scope.)` : taskText,
    sessions: count
  }, i));
}

function normalizeTask(task, position) {
  if (task.provider !== undefined && task.provider !== null && !PROVIDERS.includes(task.provider)) {
    throw new Error(`Task ${position + 1}: provider must be claude or agy.`);
  }
  if (task.sessions !== undefined && !(Number.isFinite(task.sessions) && task.sessions > 0)) {
    throw new Error(`Task ${position + 1}: sessions must be a positive number.`);
  }
  return {
    index: position + 1,
    text: String(task.text ?? "").trim(),
    sessions: task.sessions ?? 1,
    provider: task.provider ?? null,
    model: task.model ?? null,
    effort: task.effort ?? null,
    dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn : []
  };
}

export function buildProposal(quota, { workspaceRoot, from, agyPool, tasks, costPerSession, reserved, thresholds, createdAt = new Date().toISOString() }) {
  const plan = planTasks(quota, { requested: from, agyPool, tasks, costPerSession, reserved, thresholds });
  return {
    version: 2,
    createdAt,
    workspaceRoot,
    from,
    agyPool: plan.agyPool,
    costPerSession: plan.costPerSession,
    reserved: plan.reserved,
    feasible: plan.feasible,
    parts: plan.parts
  };
}

// One place for both plugins: the shared Agent Usage state dir, one folder per workspace (slug + hash
// of its real path), so a plan made on either side can be found and sent from the other.
export function planDir(workspaceRoot, env = process.env) {
  let canonical = workspaceRoot;
  try {
    canonical = fs.realpathSync.native(workspaceRoot);
  } catch {
    canonical = workspaceRoot;
  }
  const slug = (path.basename(workspaceRoot) || "workspace").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  return path.join(resolveAgentUsageState(env), "plans", `${slug}-${hash}`);
}

export function writeProposal(workspaceRoot, proposal, env = process.env) {
  const file = path.join(planDir(workspaceRoot, env), `task-plan-${proposal.createdAt.replace(/[:.]/g, "-")}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(proposal, null, 2)}\n`, "utf8");
  return file;
}

const pct = value => `${value.toFixed(1)}%`;

export function renderPlanReport(proposal, proposalFile, sendCommand) {
  const total = proposal.parts.reduce((sum, part) => sum + part.sessions, 0);
  const lines = [
    "# Split plan proposal",
    "",
    `From: ${proposal.from} · ${proposal.parts.length} task(s), ${total} session(s) at ${proposal.costPerSession}% each; already running: agy ${reservedOn(proposal.reserved, "agy")}%, claude ${reservedOn(proposal.reserved, "claude")}%.`,
    `Feasible: ${proposal.feasible ? "yes" : "no"}`,
    "",
    "Tasks (edit text/sessions/provider before confirming):"
  ];
  for (const part of proposal.parts) {
    const fit = part.fits ? `fits (5h ${pct(part.five)}, 7d ${pct(part.week)} after)` : `does not fit${part.reason ? ` (${part.reason})` : ""}`;
    const after = part.dependsOn.length ? ` · after ${part.dependsOn.join(", ")}` : "";
    lines.push(`- ${part.index}. ${part.provider}${part.pinned ? " (pinned)" : ""} · ${part.sessions} session(s) · ${pct(part.cost)}${after} — ${fit}`);
    if (part.text) lines.push(`    ${shorten(part.text, 160)}`);
  }
  lines.push("", `Proposal file: ${proposalFile}`, "", "Nothing was sent. To send the tasks in order, edit the file if needed, then run:", `  ${sendCommand} ${proposalFile} --confirm`);
  return `${lines.join("\n")}\n`;
}

export function readProposal(file) {
  if (!fs.existsSync(file)) throw new Error(`Split plan not found: ${file}`);
  const proposal = JSON.parse(fs.readFileSync(file, "utf8"));
  const parts = Array.isArray(proposal.parts) ? proposal.parts : [];
  if (parts.length === 0) throw new Error("Split plan has no tasks.");
  parts.forEach((part, i) => {
    if (!PROVIDERS.includes(part.provider)) throw new Error(`Task ${part.index ?? i + 1}: provider must be claude or agy.`);
    if (!String(part.text ?? "").trim()) throw new Error(`Task ${part.index ?? i + 1} has no text.`);
  });
  return { ...proposal, parts };
}

// Sends a confirmed plan to the provider each task names, starting tasks in plan order with up to
// `concurrency` running at once (1 = one after another). A task starts only when every task in its
// dependsOn has completed. Before a task starts its provider's quota is re-checked against the load
// that was already running when the send began plus every task this run has started, because those
// spend headroom; a task that no longer fits stops the run instead of being moved. After a stop or a
// failure no new task starts; tasks already running finish.
// runners: { claude(task), agy(task) } -> Promise<{ exitCode, rendered, jobId? }>; reservedFor(provider) -> percent.
export async function sendSplit(proposal, { runners, readQuota, reservedFor = () => 0, thresholds, ledger = () => {}, concurrency = 1 }) {
  const limit = Math.max(1, Math.floor(Number(concurrency)) || 1);
  // Snapshot once: our own tasks register as running jobs, so reading again would count them twice.
  const reserved = Object.fromEntries(PROVIDERS.map(provider => [provider, reservedFor(provider)]));
  const started = { claude: 0, agy: 0 };
  const done = new Set();
  const results = [];
  const running = new Set();
  const queue = [...proposal.parts];
  let stopped = null;

  const launch = part => {
    const sessions = Number.isFinite(part.sessions) && part.sessions > 0 ? part.sessions : 1;
    const load = sessions * (proposal.costPerSession ?? 5);
    const { index, provider } = part;
    const check = assessPart(readQuota(), {
      provider, agyPool: proposal.agyPool, load, reserved: reserved[provider] + started[provider], thresholds
    });
    if (!check.fits) {
      ledger({ status: "split-stopped", from: proposal.from, part: index, provider, ...check });
      const detail = check.five === undefined ? check.reason : `5h ${pct(check.five)}, 7d ${pct(check.week)}`;
      stopped = `Task ${index} no longer fits on ${provider} (${detail}). Stopped before sending it.`;
      return false;
    }
    started[provider] += load;
    ledger({ status: "split-part", from: proposal.from, part: index, provider, sessions, costPerSession: proposal.costPerSession });
    const promise = Promise.resolve()
      .then(() => runners[provider]({ ...part, sessions }))
      .catch(error => ({ exitCode: 1, rendered: error instanceof Error ? error.message : String(error) }))
      .then(run => {
        const ok = run.exitCode === 0;
        results.push({ part: index, provider, sessions, status: ok ? "completed" : "failed", exitCode: run.exitCode, jobId: run.jobId ?? null, rendered: run.rendered ?? "" });
        if (ok) done.add(index);
        else stopped ??= `Task ${index} failed on ${provider} (exit ${run.exitCode}).`;
        running.delete(promise);
      });
    running.add(promise);
    return true;
  };

  while (queue.length && !stopped) {
    const part = queue[0];
    const deps = part.dependsOn ?? [];
    if (deps.every(dep => done.has(dep)) && running.size < limit) {
      queue.shift();
      if (!launch(part)) break;
      continue;
    }
    if (running.size === 0) {
      // Nothing running can complete the missing dependency (it failed, is later in the plan, or does not exist).
      stopped = `Task ${part.index} waits on task(s) ${deps.filter(dep => !done.has(dep)).join(", ")}, which did not complete.`;
      break;
    }
    await Promise.race(running);
  }
  await Promise.all(running);

  results.sort((a, b) => a.part - b.part);
  const complete = !stopped && results.length === proposal.parts.length && results.every(result => result.status === "completed");
  return { status: complete ? "split-sent" : "split-stopped", total: proposal.parts.length, results, stopped };
}

export function renderSendReport(outcome) {
  const blocks = outcome.results.map(result => `## Task ${result.part} · ${result.provider} · ${result.status}\n\n${result.rendered.trimEnd()}`);
  const tail = outcome.stopped
    ? `Sent ${outcome.results.length} of ${outcome.total} task(s). ${outcome.stopped}`
    : `Sent ${outcome.results.length} task(s).`;
  return `${[...blocks, tail].join("\n\n")}\n`;
}
