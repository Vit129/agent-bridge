import fs from "node:fs";
import path from "node:path";
import { readAllQuota, resolveAgyPool } from "../lib/quota-state.mjs";
import { readRouteThresholds } from "../lib/quota-route.mjs";
import { runningLoad } from "../lib/running-load.mjs";
import { buildProposal, parseFrom, readTasksInput, renderPlanReport, writeProposal } from "../lib/split-plan.mjs";
import { resolveStateDir } from "../lib/state.mjs";
import { outputResult, parseCommandInput, resolveCommandCwd, resolveCommandWorkspace } from "./shared.mjs";

// Proposes a split plan: tasks from --tasks-file, or one job spread over --parts tasks. Sends nothing.
export function handlePlan(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "prompt-file", "model", "sessions", "cost", "from", "tasks-file", "parts"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);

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
    workspaceRoot, from: parseFrom(options.from, "agy"), agyPool: resolveAgyPool(options.model),
    tasks, costPerSession, reserved: { agy: runningLoad(), claude: runningLoad({ provider: "claude" }) }, thresholds: readRouteThresholds()
  });
  const proposalFile = writeProposal(resolveStateDir(workspaceRoot), proposal);

  const payload = {
    status: "proposed",
    proposalFile,
    ...proposal,
    summary: `Split plan proposed: ${proposal.parts.length} task(s), feasible=${proposal.feasible}. Nothing was sent.`
  };
  outputResult(options.json ? payload : renderPlanReport(proposal, proposalFile, "task --split"), options.json);
}
