import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureGitRepository, getCurrentBranch, isWorkingTreeDirty } from "../lib/git.mjs";
import { collectProtectedTestFiles, DEFAULT_VERIFY_TIMEOUT_MS, detectVerifyCommand, hashFiles, parseDurationMs, parseTestList } from "../lib/handoff.mjs";
import { extractProtectedFilesFromCommand, renderRsiReport, RSI_STOP, runRsiLoop } from "../lib/rsi.mjs";
import { ensureStateDir, resolveStateDir } from "../lib/state.mjs";
import { createRealRunners } from "../lib/team-adapters.mjs";
import { sumUsage } from "../lib/usage.mjs";
import { resolveWorkspaceRoot } from "../lib/workspace.mjs";
import { runVerifyCommand } from "./handoff.mjs";
import { applyAutoAgyModel, buildAgyRunOptions, createCompanionJob, enqueueBackgroundTask, ensureAgyAvailable, ensureValidEffort, ensureValidModel, outputCommandResult, parseCommandInput, renderQueuedTaskLaunch, resolveCommandCwd, resolveCommandWorkspace, runForegroundCommand, shorten } from "./shared.mjs";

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
  const benchProtectedFiles = extractProtectedFilesFromCommand(root, benchCommand);
  const verifyProtectedFiles = extractProtectedFilesFromCommand(root, verifyCommand);
  const protectedFiles = collectProtectedTestFiles(root, [
    ...explicitProtected,
    ...benchProtectedFiles,
    ...verifyProtectedFiles
  ]);
  const warnings = [];
  if (benchProtectedFiles.length === 0) {
    warnings.push("Warning: no benchmark file could be identified from --bench; pass --protect <file> to protect the benchmark from modification.");
  }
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
    warnings,
    reportOut: options["report-out"] ? path.resolve(cwd, options["report-out"]) : null
  };
}

function createGitOps(cwd, { expectedBranch } = {}) {
  const startBranch = expectedBranch ?? getCurrentBranch(cwd);
  const exec = (args) => {
    const res = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
    }
    return (res.stdout ?? "").trim();
  };
  const assertBranch = () => {
    const current = getCurrentBranch(cwd);
    if (current !== startBranch) {
      throw new Error(`Refusing to modify git state: branch changed from "${startBranch}" to "${current}".`);
    }
  };
  let lastBestSha = exec(["rev-parse", "--short", "HEAD"]);
  const resetToSha = (sha) => {
    assertBranch();
    const targetSha = sha ?? lastBestSha;
    exec(["reset", "--hard", targetSha]);
    // Never pass -x: gitignored caches/dependencies must stay intact.
    exec(["clean", "-fd"]);
  };
  return {
    branch: () => getCurrentBranch(cwd),
    headSha: () => exec(["rev-parse", "--short", "HEAD"]),
    stageChanges: (baseSha) => {
      assertBranch();
      const targetSha = baseSha ?? lastBestSha;
      const headFull = exec(["rev-parse", "HEAD"]);
      const baseFull = exec(["rev-parse", targetSha]);
      const hadAgentCommit = headFull !== baseFull;
      if (hadAgentCommit) {
        exec(["reset", "--soft", targetSha]);
      }
      exec(["add", "-A"]);
      const diff = spawnSync("git", ["diff", "--cached", "--quiet", targetSha], { cwd, encoding: "utf8" });
      if (diff.status !== 0 && diff.status !== 1) {
        throw new Error(`git diff --cached --quiet ${targetSha} failed: ${(diff.stderr || diff.stdout || "").trim()}`);
      }
      return { hasChanges: diff.status === 1, hadAgentCommit };
    },
    commit: (message) => {
      assertBranch();
      // Commit only what stageChanges() staged before verify/benchmark.
      exec(["commit", "-m", message]);
      const sha = exec(["rev-parse", "--short", "HEAD"]);
      lastBestSha = sha;
      return sha;
    },
    discardArtifacts: (sha) => {
      resetToSha(sha);
    },
    revert: (sha) => {
      resetToSha(sha);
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

export async function executeRsiRun(request, deps = {}) {
  const { plan } = request;
  const workspaceRoot = request.workspaceRoot ?? resolveWorkspaceRoot(request.cwd);
  const agyOptions = request.agyOptions ?? {};
  const runners = deps.runAgent ? null : createRealRunners({ agyOptions });
  const agentUsages = [];

  const rawRunAgent = deps.runAgent ?? ((prompt, opts = {}) => runners[plan.provider]({
    cwd: plan.root,
    prompt,
    model: plan.provider === "claude" ? (request.claudeModel ?? undefined) : agyOptions.model,
    signal: opts.signal
  }));
  const runAgent = async (prompt, opts = {}) => {
    const result = await rawRunAgent(prompt, opts);
    if (result?.usage) agentUsages.push(result.usage);
    return result;
  };
  const runVerify = deps.runVerify ?? ((cmd, opts) => runVerifyCommand(plan.root, cmd, {
    timeoutMs: opts?.timeoutMs != null ? Math.min(plan.verifyTimeoutMs, opts.timeoutMs) : plan.verifyTimeoutMs
  }));
  const runBench = deps.runBench ?? ((cmd, _i, opts) => runVerifyCommand(plan.root, cmd, {
    timeoutMs: opts?.timeoutMs != null ? Math.min(plan.benchTimeoutMs, opts.timeoutMs) : plan.benchTimeoutMs
  }));
  const git = deps.git ?? createGitOps(plan.root, { expectedBranch: plan.branch });
  const hashProtectedFiles = deps.hashProtectedFiles ?? ((files) => hashFiles(plan.root, files));

  const result = await runRsiLoop({
    ...plan,
    runAgent,
    runVerify,
    runBench,
    git,
    hashProtectedFiles,
    onProgress: (message) => request.onProgress?.({ message })
  });

  const markdown = renderRsiReport(result);
  const paths = writeRsiReport(workspaceRoot, markdown, plan.reportOut);
  const payload = {
    ...result,
    ...(plan.warnings?.length ? { warnings: plan.warnings } : {}),
    reportPath: paths.stateReportPath,
    ...(paths.reportOut ? { reportOut: paths.reportOut } : {})
  };
  const rendered = `${markdown}\nReport saved: ${paths.stateReportPath}${paths.reportOut ? `\nReport copy: ${paths.reportOut}` : ""}\n`;
  const failed =
    result.stopReason === RSI_STOP.BASELINE_VERIFY_FAILED ||
    result.stopReason === RSI_STOP.BASELINE_BENCH_FAILED ||
    result.stopReason === RSI_STOP.BRANCH_CHANGED;

  return {
    exitStatus: failed ? 1 : 0,
    payload,
    rendered,
    usage: sumUsage(agentUsages),
    summary: `RSI ${result.stopReason}${result.bestMetric != null ? ` (best ${result.bestMetric})` : ""}`,
    jobTitle: "RSI Loop",
    jobClass: "task"
  };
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
    booleanOptions: ["json", "dry-run", "background"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const plan = resolveRsiPlan(cwd, options, positionals.join(" "));

  for (const warning of plan.warnings) {
    process.stderr.write(`${warning}\n`);
  }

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

  const job = createCompanionJob({
    prefix: "rsi",
    kind: "rsi",
    title: "RSI Loop",
    workspaceRoot,
    jobClass: "task",
    summary: shorten(plan.objective)
  });
  const request = {
    kind: "rsi",
    cwd,
    workspaceRoot,
    plan,
    agyOptions,
    claudeModel: plan.provider === "claude" ? (options.model ?? null) : null,
    jobId: job.id
  };

  if (options.background) {
    const { payload } = enqueueBackgroundTask(
      cwd,
      job,
      request,
      deps.spawnWorker ? { spawnWorker: deps.spawnWorker } : undefined
    );
    outputCommandResult(payload, renderQueuedTaskLaunch(payload), options.json);
    return;
  }

  await runForegroundCommand(
    job,
    (progress) => executeRsiRun({ ...request, onProgress: progress }, deps),
    { json: options.json }
  );
}
