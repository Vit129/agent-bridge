import fs from "node:fs";
import path from "node:path";
import { runAgyTask } from "../lib/agy.mjs";
import { applyAgyRoute } from "./route.mjs";
import { readStdinIfPiped } from "../lib/fs.mjs";
import { findLatestResumableTaskJob, sortJobsNewestFirst } from "../lib/job-control.mjs";
import { runClaudePrompt } from "../lib/claude.mjs";
import { readAllQuota } from "../lib/quota-state.mjs";
import { readRouteThresholds } from "../lib/quota-route.mjs";
import { runningLoad } from "../lib/running-load.mjs";
import { CLAUDE_TASK_TIMEOUT_MS, parseParallel, readProposal, renderSendReport, sendSplit } from "../lib/split-plan.mjs";
import { renderTaskResult } from "../lib/render.mjs";
import { listJobs, resolveStateDir } from "../lib/state.mjs";
import { appendUsageLog } from "../lib/usage.mjs";
import { runTrackedJob } from "../lib/tracked-jobs.mjs";
import { resolveWorkspaceRoot } from "../lib/workspace.mjs";
import { applyAutoAgyModel, assertValidAgySelection, buildAgyRunOptions, buildDryRunReport, buildTaskJob, capOutput, createTrackedProgress, describeAgyRunOptions, enqueueBackgroundTask, ensureAgyAvailable, ensureValidEffort, ensureValidModel, filterJobsForCurrentClaudeSession, firstMeaningfulLine, outputCommandResult, outputResult, parseCommandInput, renderDryRunReport, renderQueuedTaskLaunch, renderStderrBlock, resolveCommandCwd, resolveCommandWorkspace, runForegroundCommand, shorten } from "./shared.mjs";

export const STOP_REVIEW_TASK_MARKER = "Run a stop-gate review of the previous agy turn.";

export function buildTaskRunMetadata({ prompt, resumeLast = false }) {
  if (!resumeLast && String(prompt ?? "").includes(STOP_REVIEW_TASK_MARKER)) {
    return {
      title: "agy Stop Gate Review",
      summary: "Stop-gate review of previous Claude turn"
    };
  }

  const title = resumeLast ? "agy Resume" : "agy Task";
  const fallbackSummary = resumeLast ? "Continue." : "Task";
  return {
    title,
    summary: shorten(prompt || fallbackSummary)
  };
}

export async function executeTaskRun(request) {
  const workspaceRoot = resolveWorkspaceRoot(request.cwd);
  ensureAgyAvailable(request.cwd);

  const agyOptions = {
    ...(request.agyOptions ?? {}),
    resumeLast: Boolean(request.resumeLast ?? request.agyOptions?.resumeLast)
  };
  const taskMetadata = buildTaskRunMetadata({
    prompt: request.prompt,
    resumeLast: agyOptions.resumeLast
  });

  if (!request.prompt && !agyOptions.resumeLast && !agyOptions.conversation) {
    throw new Error("Provide prompt, piped stdin, or use --continue.");
  }

  const result = await runAgyTask(request.cwd, request.prompt || "Continue.", {
    ...agyOptions,
    onProgress: request.onProgress
  });

  const rawOutput = result.stdout ?? "";
  const failureMessage = result.stderr ?? "";
  const rendered = renderTaskResult(
    { rawOutput: capOutput(request.cwd, "task", rawOutput), failureMessage },
    { title: taskMetadata.title, jobId: request.jobId ?? null }
  ) + (result.exitCode !== 0 || failureMessage ? renderStderrBlock(failureMessage, result.exitCode) : "");
  const payload = {
    status: result.exitCode === 0 ? "completed" : "failed",
    exitCode: result.exitCode,
    rawOutput,
    stderr: failureMessage
  };

  return {
    exitStatus: result.exitCode,
    payload,
    rendered,
    usage: result.usage ?? null,
    summary: firstMeaningfulLine(rawOutput, firstMeaningfulLine(failureMessage, `${taskMetadata.title} finished.`)),
    jobTitle: taskMetadata.title,
    jobClass: "task"
  };
}

// Sends a confirmed split plan task by task to the provider each task names (claude or agy).
// The shared sendSplit re-checks quota before each task and stops instead of moving a task.
async function handleSplitSend(options, { cwd, workspaceRoot }) {
  const planFile = path.resolve(cwd, options.split);
  const proposal = readProposal(planFile);
  if (!options.confirm) {
    throw new Error(`Split plan ${path.basename(planFile)} needs --confirm to send ${proposal.parts.length} task(s). Nothing was sent.`);
  }
  if (proposal.parts.some(part => part.provider === "agy")) ensureAgyAvailable(cwd);
  const stateDir = resolveStateDir(workspaceRoot);

  const runners = {
    agy: async part => {
      const taskMetadata = buildTaskRunMetadata({ prompt: part.text, resumeLast: false });
      const job = buildTaskJob(workspaceRoot, taskMetadata, { sessions: part.sessions, costPerSession: proposal.costPerSession });
      const { logFile, progress } = createTrackedProgress(job, { stderr: false });
      const execution = await runTrackedJob(job, () => executeTaskRun({ cwd, prompt: part.text, agyOptions: buildAgyRunOptions(cwd, { model: part.model ?? undefined, effort: part.effort ?? undefined }), jobId: job.id, onProgress: progress }), { logFile });
      return { exitCode: execution.exitStatus, rendered: execution.rendered, jobId: job.id };
    },
    // A tracked job with provider "claude": `status` lists it and the shared registry reserves its load.
    claude: async part => {
      const taskMetadata = buildTaskRunMetadata({ prompt: part.text, resumeLast: false });
      const job = { ...buildTaskJob(workspaceRoot, taskMetadata, { sessions: part.sessions, costPerSession: proposal.costPerSession }), provider: "claude" };
      const { logFile } = createTrackedProgress(job, { stderr: false });
      const execution = await runTrackedJob(job, async () => {
        const result = await runClaudePrompt(part.text, { cwd, edit: true, model: part.model ?? undefined, effort: part.effort ?? undefined, timeoutMs: CLAUDE_TASK_TIMEOUT_MS });
        const failure = result.exitCode !== 0 ? `\n\n${result.stderr || "claude failed"}` : "";
        return {
          exitStatus: result.exitCode,
          payload: { status: result.exitCode === 0 ? "completed" : "failed", exitCode: result.exitCode, rawOutput: result.text, stderr: result.stderr },
          rendered: `${result.text}${failure}`.trim(),
          summary: firstMeaningfulLine(result.text, firstMeaningfulLine(result.stderr, `${taskMetadata.title} finished.`)),
          usage: result.usage ? { provider: "claude", ...result.usage } : null
        };
      }, { logFile });
      return { exitCode: execution.exitStatus, rendered: execution.rendered, jobId: job.id };
    }
  };

  const outcome = await sendSplit(proposal, {
    runners,
    readQuota: readAllQuota,
    reservedFor: provider => runningLoad({ provider }),
    thresholds: readRouteThresholds(),
    ledger: event => appendSplitLedger(stateDir, { kind: "task", ...event }),
    concurrency: parseParallel(options.parallel)
  });
  if (outcome.stopped) process.exitCode = outcome.results.at(-1)?.exitCode || 1;
  outputResult(options.json ? outcome : renderSendReport(outcome), options.json);
}

function appendSplitLedger(stateDir, event) {
  try {
    appendUsageLog(stateDir, { at: new Date().toISOString(), ...event });
  } catch (error) {
    process.stderr.write(`Split ledger: ${error.code ?? error.name}\n`);
  }
}

export async function handleTask(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "prompt-file", "conversation", "model", "tier", "effort", "project", "add-dir", "log-file", "print-timeout", "route", "sessions", "cost", "split", "parallel"],
    repeatableOptions: ["add-dir"],
    booleanOptions: [
      "json",
      "sandbox",
      "continue",
      "resume-last",
      "resume",
      "fresh",
      "background",
      "wait",
      "new-project",
      "dangerously-skip-permissions",
      "route-check",
      "dry-run",
      "confirm"
    ]
  });

  if (options.project && options["new-project"]) {
    throw new Error("Choose either --project or --new-project.");
  }

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);

  if (options.split) {
    await handleSplitSend(options, { cwd, workspaceRoot });
    return;
  }

  const sessions = options.sessions !== undefined ? Number(options.sessions) : 1;
  const costPerSession = options.cost !== undefined ? Number(options.cost) : 5;
  if (options.sessions !== undefined || options.cost !== undefined) {
    if (!Number.isFinite(sessions) || sessions <= 0 || !Number.isFinite(costPerSession) || costPerSession <= 0) {
      throw new Error("--sessions and --cost must be positive numbers.");
    }
  }

  let prompt = "";
  if (options["prompt-file"]) {
    prompt = fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8");
  } else {
    const positionalPrompt = positionals.join(" ");
    prompt = positionalPrompt || readStdinIfPiped();
  }

  assertValidAgySelection(options);
  const resumeLast = Boolean(options["continue"] || options["resume-last"] || options.resume);
  const conversation = options.conversation ?? null;
  const fresh = Boolean(options.fresh);
  if (resumeLast && fresh) {
    throw new Error("Choose either --continue/--resume/--resume-last or --fresh.");
  }
  if (resumeLast && conversation) {
    throw new Error("Choose either --continue/--resume/--resume-last or --conversation.");
  }
  if (!prompt && !resumeLast && !conversation) {
    throw new Error("Provide prompt, prompt file, piped stdin, --conversation, or use --continue.");
  }

  const routeCheck = options["route-check"];
  if (applyAgyRoute(workspaceRoot, routeCheck ? "rescue" : "task", options, options.model)) return;
  if (routeCheck) {
    outputCommandResult({ status: "allowed" }, "Delegation allowed.\n", options.json);
    return;
  }

  const agyOptions = buildAgyRunOptions(cwd, options, { allowResume: true, allowConversation: true });
  applyAutoAgyModel(cwd, options, agyOptions, { kind: "task", promptLength: prompt.length });
  ensureValidEffort(agyOptions);
  ensureValidModel(cwd, agyOptions);

  if (options["dry-run"]) {
    const report = buildDryRunReport(cwd, "agy Task", agyOptions, [
      `Prompt: ${prompt ? shorten(prompt, 240) : "(none)"}`,
      `Resume last: ${agyOptions.resumeLast ? "yes" : "no"}`,
      `Conversation: ${agyOptions.conversation ?? "(none)"}`
    ]);
    outputCommandResult(report, renderDryRunReport(report), options.json);
    return;
  }

  const taskMetadata = buildTaskRunMetadata({ prompt, resumeLast: agyOptions.resumeLast });
  const optionSummary = describeAgyRunOptions(agyOptions);
  if (optionSummary.length > 0) {
    taskMetadata.summary = `${taskMetadata.summary} (${optionSummary.join(", ")})`;
  }

  if (options.background) {
    ensureAgyAvailable(cwd);
    const job = buildTaskJob(workspaceRoot, taskMetadata, { sessions, costPerSession });
    const request = {
      cwd,
      prompt,
      agyOptions,
      resumeLast: agyOptions.resumeLast,
      jobId: job.id
    };
    const { payload } = enqueueBackgroundTask(cwd, job, request);
    outputCommandResult(payload, renderQueuedTaskLaunch(payload), options.json);
    return;
  }

  const job = buildTaskJob(workspaceRoot, taskMetadata, { sessions, costPerSession });
  await runForegroundCommand(
    job,
    (progress) => executeTaskRun({ cwd, prompt, agyOptions, jobId: job.id, onProgress: progress }),
    { json: options.json }
  );
}

export function handleTaskResumeCandidate(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const jobs = filterJobsForCurrentClaudeSession(
    sortJobsNewestFirst(listJobs(workspaceRoot))
  );
  const candidate = findLatestResumableTaskJob(jobs);

  const payload = {
    available: Boolean(candidate),
    candidate:
      candidate == null
        ? null
        : {
            id: candidate.id,
            status: candidate.status,
            title: candidate.title ?? null,
            summary: candidate.summary ?? null,
            completedAt: candidate.completedAt ?? null,
            updatedAt: candidate.updatedAt ?? null
          }
  };

  const rendered = candidate
    ? `Resumable task found: ${candidate.id} (${candidate.status}).\n`
    : "No resumable task found for this session.\n";
  outputCommandResult(payload, rendered, options.json);
}
