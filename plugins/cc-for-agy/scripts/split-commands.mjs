import fs from "node:fs";
import path from "node:path";

import { runAgyTask } from "./lib/agy.mjs";
import { runClaudePrompt } from "./lib/claude.mjs";
import { readAllQuota, resolveAgyPool } from "./lib/quota-state.mjs";
import { readRouteThresholds } from "./lib/quota-route.mjs";
import { runningLoad } from "./lib/running-load.mjs";
import { buildProposal, parseFrom, readProposal, readTasksInput, renderPlanReport, renderSendReport, sendSplit, writeProposal } from "./lib/split-plan.mjs";
import { appendUsageLog, resolveStateDir, resolveWorkspaceRoot } from "./lib/state.mjs";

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
    tasks, costPerSession, reserved: runningLoad(), thresholds: readRouteThresholds()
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
  const runners = {
    claude: async part => {
      const res = await runClaudePrompt(part.text, { cwd, edit: true, timeoutMs: 0 });
      if (res.usage) ledger({ provider: "claude", status: res.exitCode === 0 ? "completed" : "failed", usage: res.usage });
      return { exitCode: res.exitCode, rendered: res.exitCode === 0 ? res.text : `${res.text}\n\n${res.stderr}`.trim() };
    },
    agy: async part => {
      // Claude's quota check already ran for this task, so agy's own route stays off.
      const res = await runAgyTask(cwd, part.text, { routeOff: true });
      const text = res.stdout ?? "";
      return { exitCode: res.exitCode, rendered: res.exitCode === 0 ? text : `${text}\n\n${res.stderr ?? ""}`.trim() };
    }
  };
  const outcome = await sendSplit(proposal, {
    runners,
    readQuota: readAllQuota,
    reservedFor: provider => (provider === "agy" ? runningLoad() : 0),
    thresholds: readRouteThresholds(),
    ledger
  });
  if (outcome.stopped) process.exitCode = outcome.results.at(-1)?.exitCode || 1;
  print(options.json ? outcome : renderSendReport(outcome), options.json);
}
