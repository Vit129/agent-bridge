import fs from "node:fs";
import path from "node:path";

import { createRealRunners } from "../lib/team-adapters.mjs";
import { git } from "../lib/team-git.mjs";
import { teamTokens } from "../lib/team-budget.mjs";
import { runTeam } from "../lib/team-runner.mjs";
import { initTeam, readTasks, teamDir } from "../lib/team-store.mjs";
import { outputResult, parseCommandInput, resolveCommandCwd, resolveCommandWorkspace } from "./shared.mjs";

const render = (title, tasks, extra = []) => `${[title, ...tasks.map(t => `- ${t.id} · ${t.status}${t.owner ? ` · ${t.owner}` : ""}${t.reason ? ` — ${t.reason}` : ""}`), ...extra].join("\n")}\n`;

// team start --id <id> --tasks-file <json> [--concurrency n] [--budget tokens] [--test cmd] [--base ref]
// team status --id <id>. Foreground: workers run to completion, then one report.
export async function runTeamCommand(argv, { runners, env = process.env } = {}) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "id", "tasks-file", "concurrency", "budget", "test", "base", "stall-minutes"],
    booleanOptions: ["json"]
  });
  const action = positionals[0];
  if (!["start", "status"].includes(action)) throw new Error("Usage: team start|status --id <id> [--tasks-file <json>]");
  if (!options.id) throw new Error("--id is required.");
  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const dir = teamDir(workspaceRoot, options.id, env);

  if (action === "status") {
    const tasks = readTasks(dir);
    return { payload: { status: "team-status", id: options.id, tokens: teamTokens(dir), tasks }, rendered: render(`Team ${options.id} · ${teamTokens(dir)} tokens`, tasks) };
  }
  if (!options["tasks-file"]) throw new Error("--tasks-file is required for start.");
  const raw = JSON.parse(fs.readFileSync(path.resolve(cwd, options["tasks-file"]), "utf8"));
  initTeam(dir, Array.isArray(raw) ? raw : raw?.tasks);
  const outcome = await runTeam({
    dir, repo: workspaceRoot, teamId: options.id, base: options.base ?? git(workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout,
    runners: runners ?? createRealRunners(), concurrency: options.concurrency ?? 3,
    budgetTokens: options.budget ? Number(options.budget) : undefined, testCommand: options.test ?? null,
    stallMinutes: options["stall-minutes"] ? Number(options["stall-minutes"]) : undefined
  });
  const rendered = render(`Team ${options.id}: ${outcome.status}`, outcome.tasks, [outcome.stopped ?? `Merged into ${outcome.integrationBranch}.`, `Tokens: ${outcome.tokens}`]);
  return { payload: outcome, rendered };
}

export async function handleTeam(argv) {
  const { payload, rendered } = await runTeamCommand(argv);
  outputResult(argv.includes("--json") ? payload : rendered, argv.includes("--json"));
  if (payload.status === "team-stopped") process.exitCode = 1;
}
