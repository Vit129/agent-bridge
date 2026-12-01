import fs from "node:fs";
import path from "node:path";
import { readAllQuota, resolveAgyPool } from "../lib/quota-state.mjs";
import { planParts, readRouteThresholds } from "../lib/quota-route.mjs";
import { runningLoad } from "../lib/running-load.mjs";
import { resolveStateDir } from "../lib/state.mjs";
import { outputResult, parseCommandInput, resolveCommandCwd, resolveCommandWorkspace, shorten } from "./shared.mjs";

const PLANS_DIR = "plans";

function pct(value) {
  return `${value.toFixed(1)}%`;
}

function planPath(workspaceRoot, createdAt) {
  const stamp = createdAt.replace(/[:.]/g, "-");
  return path.join(resolveStateDir(workspaceRoot), PLANS_DIR, `task-plan-${stamp}.json`);
}

export function renderPlanReport(plan, proposalFile, taskText) {
  const lines = [
    "# Split plan proposal",
    "",
    taskText ? `Task: ${shorten(taskText, 200)}` : "Task: (none)",
    `Total: ${plan.sessions} session(s) at ${plan.costPerSession}% each; ${plan.reserved}% already running on agy.`,
    `Feasible: ${plan.feasible ? "yes" : "no"}`,
    "",
    "Parts (edit sessions/provider/text before confirming):"
  ];
  for (const part of plan.parts) {
    lines.push(`- Part ${part.index}: ${part.provider} · ${part.sessions} session(s) · ${pct(part.cost)} — ${part.fits ? `fits (5h ${pct(part.five)}, 7d ${pct(part.week)} after)` : `does not fit${part.reason ? ` (${part.reason})` : ""}`}`);
  }
  lines.push(
    "",
    `Proposal file: ${proposalFile}`,
    "",
    "Nothing was sent. To send the parts in order, edit the file then run:",
    `  task --split ${proposalFile} --confirm`
  );
  return `${lines.join("\n")}\n`;
}

// The source side decides where the job starts; the other provider is the alternate.
export function parseFrom(value = "agy") {
  if (value !== "agy" && value !== "claude") throw new Error("--from must be agy or claude.");
  return value;
}

export function handlePlan(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "prompt-file", "model", "sessions", "cost", "from"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);

  const sessions = options.sessions !== undefined ? Number(options.sessions) : 1;
  const costPerSession = options.cost !== undefined ? Number(options.cost) : 5;
  if (!Number.isFinite(sessions) || sessions <= 0 || !Number.isFinite(costPerSession) || costPerSession <= 0) {
    throw new Error("--sessions and --cost must be positive numbers.");
  }

  const taskText = options["prompt-file"]
    ? fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8").trim()
    : positionals.join(" ").trim();

  const requested = parseFrom(options.from);
  const quota = readAllQuota();
  const reserved = runningLoad();
  const agyPool = resolveAgyPool(options.model);
  const plan = planParts(quota, {
    requested, agyPool, sessions, costPerSession, reserved, thresholds: readRouteThresholds()
  });

  const createdAt = new Date().toISOString();
  const proposalFile = planPath(workspaceRoot, createdAt);
  const proposal = {
    version: 1,
    createdAt,
    workspaceRoot,
    task: taskText,
    requested: plan.requested,
    agyPool: plan.agyPool,
    sessions: plan.sessions,
    costPerSession: plan.costPerSession,
    reserved: plan.reserved,
    feasible: plan.feasible,
    parts: plan.parts.map(part => ({ ...part, text: taskText }))
  };
  fs.mkdirSync(path.dirname(proposalFile), { recursive: true });
  fs.writeFileSync(proposalFile, `${JSON.stringify(proposal, null, 2)}\n`, "utf8");

  const payload = {
    status: "proposed",
    proposalFile,
    feasible: plan.feasible,
    requested: plan.requested,
    agyPool: plan.agyPool,
    sessions: plan.sessions,
    costPerSession: plan.costPerSession,
    reserved: plan.reserved,
    parts: plan.parts,
    summary: `Split plan proposed: ${plan.parts.length} part(s), feasible=${plan.feasible}. Nothing was sent.`
  };
  outputResult(options.json ? payload : renderPlanReport(plan, proposalFile, taskText), options.json);
}
