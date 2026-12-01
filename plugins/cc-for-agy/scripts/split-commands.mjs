import fs from "node:fs";
import path from "node:path";

import { runAgyTask } from "./lib/agy.mjs";
import { runClaudePrompt } from "./lib/claude.mjs";
import { readAllQuota, resolveAgyPool } from "./lib/quota-state.mjs";
import { readRouteThresholds } from "./lib/quota-route.mjs";
import { runningLoad } from "./lib/running-load.mjs";
import { CLAUDE_TASK_TIMEOUT_MS, buildProposal, parseFrom, parseParallel, readProposal, readTasksInput, renderPlanReport, renderSendReport, sendSplit, writeProposal } from "./lib/split-plan.mjs";
import { syncRunningJob } from "./lib/running-jobs.mjs";
import { appendUsageLog, generateJobId, nowIso, resolveStateDir, resolveWorkspaceRoot, upsertJob } from "./lib/state.mjs";

// The agy-side entry for split plans: the same shared policy as plugins/agy, with Claude as the default source.

function print(value, asJson) {
  console.log(asJson ? JSON.stringify(value, null, 2) : String(value).trimEnd());
}

export function handlePlan(options, positionals) {
  const cwd = process.cwd();
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const sessions = options.sessions !== undefined ? Number(options.sessions) : 1;
  const costPerSession = options.cost !== undefined ? Number(options.cost) : 5;
  const parts = options.parts !== undefined ? Number(options.parts) : undefined;
  if (!Number.isFinite(sessions) || sessions <= 0 || !Number.isFinite(costPerSession) || costPerSession <= 0) {
    throw new Error("--sessions and --cost must be positive numbers.");
  }
  if (parts !== undefined && !(Number.isInteger(parts) && parts > 0)) {
    throw new Error("--parts must be a positive whole number.");
  }
  const taskText = options["prompt-file"]
    ? fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8").trim()
    : positionals.join(" ").trim();
  if (!options["tasks-file"] && !taskText) throw new Error("Give a task, --prompt-file or --tasks-file.");

  const tasks = readTasksInput({ tasksFile: options["tasks-file"], cwd, taskText, sessions, parts });
  const proposal = buildProposal(readAllQuota(), {
    workspaceRoot, from: parseFrom(options.from, "claude"), agyPool: resolveAgyPool(options.model),
    tasks, costPerSession, reserved: { agy: runningLoad(), claude: runningLoad({ provider: "claude" }) }, thresholds: readRouteThresholds()
  });
  const proposalFile = writeProposal(resolveStateDir(workspaceRoot), proposal);
  print(options.json ? { status: "proposed", proposalFile, ...proposal } : renderPlanReport(proposal, proposalFile, "split"), options.json);
}

export async function handleSplit(options, positionals) {
  const cwd = process.cwd();
  const file = positionals[0];
  if (!file) throw new Error("Usage: split <plan-file> --confirm");
  const planFile = path.resolve(cwd, file);
  const proposal = readProposal(planFile);
  if (!options.confirm) {
    throw new Error(`Split plan ${path.basename(planFile)} needs --confirm to send ${proposal.parts.length} task(s). Nothing was sent.`);
  }
  const ledger = record => {
    try {
      appendUsageLog(cwd, { at: new Date().toISOString(), kind: "task", ...record });
    } catch (error) {
      process.stderr.write(`Split ledger: ${error.code ?? error.name}\n`);
    }
  };
  // Each task is a job in `status` and an entry in the shared running registry, so other checks
  // (either plugin, the dashboard) count its load on the right provider while it runs.
  const tracked = async (part, provider, run) => {
    const id = generateJobId(`split-${provider}`);
    const sizing = { kind: "task", provider, sessions: part.sessions, costPerSession: proposal.costPerSession };
    upsertJob(cwd, { id, ...sizing, status: "running", phase: "running", pid: process.pid, summary: part.text.slice(0, 120) });
    syncRunningJob({ id, ...sizing, status: "running" });
    let res;
    try {
      res = await run();
    } finally {
      syncRunningJob({ id, ...sizing, status: "done" });
    }
    const status = res.exitCode === 0 ? "completed" : "failed";
    upsertJob(cwd, { id, status, phase: status === "completed" ? "done" : "failed", pid: null, completedAt: nowIso(), usage: res.usage ?? null });
    if (res.usage) ledger({ jobId: id, provider, status, ...res.usage });
    return { exitCode: res.exitCode, rendered: res.exitCode === 0 ? res.text : `${res.text}\n\n${res.stderr ?? ""}`.trim(), jobId: id };
  };
  const runners = {
    claude: part => tracked(part, "claude", () => runClaudePrompt(part.text, { cwd, edit: true, model: part.model ?? undefined, effort: part.effort ?? undefined, timeoutMs: CLAUDE_TASK_TIMEOUT_MS })),
    // The quota check for this task already ran here, so agy's own route stays off.
    agy: part => tracked(part, "agy", async () => {
      const res = await runAgyTask(cwd, part.text, { routeOff: true, dangerouslySkipPermissions: true, model: part.model ?? undefined, effort: part.effort ?? undefined });
      return { ...res, text: res.stdout ?? "" };
    })
  };
  const outcome = await sendSplit(proposal, {
    runners,
    readQuota: readAllQuota,
    reservedFor: provider => runningLoad({ provider }),
    thresholds: readRouteThresholds(),
    ledger,
    concurrency: parseParallel(options.parallel)
  });
  if (outcome.stopped) process.exitCode = outcome.results.at(-1)?.exitCode || 1;
  print(options.json ? outcome : renderSendReport(outcome), options.json);
}
