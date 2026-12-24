import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureGitRepository, getCurrentBranch, isWorkingTreeDirty } from "../lib/git.mjs";
import { collectProtectedTestFiles, DEFAULT_VERIFY_TIMEOUT_MS, detectVerifyCommand, hashFiles, parseDurationMs, parseTestList } from "../lib/handoff.mjs";
import { renderRsiReport, RSI_STOP, runRsiLoop } from "../lib/rsi.mjs";
import { ensureStateDir, resolveStateDir } from "../lib/state.mjs";
import { createRealRunners } from "../lib/team-adapters.mjs";
import { resolveWorkspaceRoot } from "../lib/workspace.mjs";
import { runVerifyCommand } from "./handoff.mjs";
import { applyAutoAgyModel, buildAgyRunOptions, ensureAgyAvailable, ensureValidEffort, ensureValidModel, outputCommandResult, parseCommandInput, resolveCommandCwd, resolveCommandWorkspace, shorten } from "./shared.mjs";

function parseOptionalNumber(raw, name) {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) throw new Error(`${name} must be a finite number.`);
  return num;
}

function parseOptionalPositiveInt(raw, name, fallback = null) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1) throw new Error(`${name} must be a positive integer.`);
  return num;
}

export function resolveRsiPlan(cwd, options, objective) {
  ensureGitRepository(cwd);
  const root = resolveWorkspaceRoot(cwd);
  const branch = getCurrentBranch(cwd);
  if (["main", "master"].includes(branch)) {
    throw new Error(`Refusing to run RSI on ${branch}: create a branch first.`);
  }
  if (isWorkingTreeDirty(cwd)) {
    throw new Error("Working tree has uncommitted changes: commit or stash them before running RSI.");
  }
  const benchCommand = options.bench;
  if (!benchCommand) throw new Error("RSI requires --bench <cmd>.");
  const goal = options.goal;
  if (goal !== "min" && goal !== "max") throw new Error("RSI requires --goal <min|max>.");
  const metricRegex = options["metric-regex"] ?? null;
  const metricJson = options["metric-json"] ?? null;
  if (!metricRegex && !metricJson) {
    throw new Error("RSI requires --metric-regex <re> or --metric-json <dot.path>.");
  }
  const verifyCommand = options.verify ?? detectVerifyCommand(root);
  if (!verifyCommand) {
    throw new Error('No verification command found: pass --verify "<command>".');
  }
  const provider = options.provider ?? "agy";
  if (provider !== "agy" && provider !== "claude") {
    throw new Error(`Unsupported --provider "${provider}". Use agy or claude.`);
  }
  const target = parseOptionalNumber(options.target, "--target");
  const minDelta = parseOptionalNumber(options["min-delta"], "--min-delta") ?? 0;
  const runs = parseOptionalPositiveInt(options.runs, "--runs", 1);
  const maxIters = parseOptionalPositiveInt(options["max-iters"], "--max-iters", 5);
  const maxNoImprove = parseOptionalPositiveInt(options["max-no-improve"], "--max-no-improve", 2);
  const budgetTokens = parseOptionalPositiveInt(options.budget, "--budget", null);
  const deadlineMs = options.deadline ? parseDurationMs(options.deadline) : null;
  const verifyTimeoutMs = parseDurationMs(options["verify-timeout"], DEFAULT_VERIFY_TIMEOUT_MS);
  const benchTimeoutMs = parseDurationMs(options["bench-timeout"], DEFAULT_VERIFY_TIMEOUT_MS);
  const explicitProtected = parseTestList(options.protect);
  const protectedFiles = collectProtectedTestFiles(root, explicitProtected);
  return {
    root,
    branch,
    objective: String(objective ?? "").trim() || "Optimize benchmark metric",
    benchCommand,
    verifyCommand,
    goal,
    metricRegex,
    metricJson,
    target,
    minDelta,
    runs,
    maxIters,
    maxNoImprove,
    budgetTokens,
    deadlineMs,
    verifyTimeoutMs,
    benchTimeoutMs,
    provider,
    protectedFiles,
    reportOut: options["report-out"] ? path.resolve(cwd, options["report-out"]) : null
  };
}

function createGitOps(cwd) {
  const exec = (args) => {
    const res = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
    }
    return (res.stdout ?? "").trim();
  };
  return {
    headSha: () => exec(["rev-parse", "--short", "HEAD"]),
    commit: (message) => {
      exec(["add", "-A"]);
      exec(["commit", "-m", message]);
      return exec(["rev-parse", "--short", "HEAD"]);
    },
    revert: () => {
      exec(["checkout", "--", "."]);
      exec(["clean", "-fd"]);
    }
  };
}

export function writeRsiReport(workspaceRoot, reportMarkdown, reportOut = null) {
  ensureStateDir(workspaceRoot);
  const stateDir = resolveStateDir(workspaceRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stateReportPath = path.join(stateDir, `rsi-${stamp}.md`);
  fs.writeFileSync(stateReportPath, reportMarkdown, "utf8");
  if (reportOut) {
    fs.mkdirSync(path.dirname(reportOut), { recursive: true });
    fs.writeFileSync(reportOut, reportMarkdown, "utf8");
  }
  return { stateReportPath, reportOut };
}

export async function handleRsi(argv, deps = {}) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: [
      "cwd", "bench", "verify", "verify-timeout", "bench-timeout", "goal",
      "metric-regex", "metric-json", "target", "min-delta", "runs",
      "max-iters", "max-no-improve", "budget", "deadline", "protect",
      "provider", "model", "tier", "work", "effort", "report-out"
    ],
    repeatableOptions: ["protect"],
    booleanOptions: ["json", "dry-run"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const plan = resolveRsiPlan(cwd, options, positionals.join(" "));

  if (options["dry-run"]) {
    const payload = { dryRun: true, ...plan, protectedFilesCount: plan.protectedFiles.length };
    const text = [
      "RSI dry run",
      `Branch: ${plan.branch}`,
      `Provider: ${plan.provider}`,
      `Goal: ${plan.goal}${plan.target != null ? ` (target: ${plan.target})` : ""}`,
      `Metric: ${plan.metricJson ? `json:${plan.metricJson}` : `regex:${plan.metricRegex}`}`,
      `Verify: ${plan.verifyCommand}`,
      `Bench: ${plan.benchCommand} (${plan.runs} run(s), median)`,
      `Max iters: ${plan.maxIters} | Max no improve: ${plan.maxNoImprove}`,
      `Budget tokens: ${plan.budgetTokens ?? "unlimited"} | Deadline: ${plan.deadlineMs ?? "none"}`,
      `Protected files: ${plan.protectedFiles.length}`,
      `Objective: ${shorten(plan.objective, 200)}`
    ].join("\n");
    outputCommandResult(payload, text, options.json);
    return;
  }

  let agyOptions = {};
  if (plan.provider === "agy" && !deps.runAgent) {
    ensureAgyAvailable(cwd);
    agyOptions = buildAgyRunOptions(cwd, options, {});
    applyAutoAgyModel(cwd, options, agyOptions, { kind: "task" });
    ensureValidEffort(agyOptions);
    ensureValidModel(cwd, agyOptions);
  }

  const runners = deps.runAgent ? null : createRealRunners({ agyOptions });
  const runAgent = deps.runAgent ?? ((prompt) => runners[plan.provider]({
    cwd: plan.root,
    prompt,
    model: plan.provider === "claude" ? options.model : agyOptions.model
  }));
  const runVerify = deps.runVerify ?? ((cmd) => runVerifyCommand(plan.root, cmd, { timeoutMs: plan.verifyTimeoutMs }));
  const runBench = deps.runBench ?? ((cmd) => {
    const res = runVerifyCommand(plan.root, cmd, { timeoutMs: plan.benchTimeoutMs });
    return { ...res, stdout: res.output };
  });
  const git = deps.git ?? createGitOps(plan.root);
  const hashProtectedFiles = deps.hashProtectedFiles ?? ((files) => hashFiles(plan.root, files));

  const result = await runRsiLoop({
    ...plan,
    runAgent,
    runVerify,
    runBench,
    git,
    hashProtectedFiles,
    onProgress: (message) => { if (!options.json) process.stderr.write(`${message}\n`); }
  });

  const markdown = renderRsiReport(result);
  const paths = writeRsiReport(workspaceRoot, markdown, plan.reportOut);
  const payload = { ...result, reportPath: paths.stateReportPath, ...(paths.reportOut ? { reportOut: paths.reportOut } : {}) };
  outputCommandResult(payload, `${markdown}\nReport saved: ${paths.stateReportPath}${paths.reportOut ? `\nReport copy: ${paths.reportOut}` : ""}`, options.json);

  if (result.stopReason === RSI_STOP.BASELINE_VERIFY_FAILED || result.stopReason === RSI_STOP.BASELINE_BENCH_FAILED) {
    process.exitCode = 1;
  }
}
