import fs from "node:fs";
import path from "node:path";
import { runAgyTask, selectAgyModel } from "../lib/agy.mjs";
import { applyAgyRoute } from "./route.mjs";
import { readStdinIfPiped } from "../lib/fs.mjs";
import { findLatestResumableTaskJob, sortJobsNewestFirst } from "../lib/job-control.mjs";
import { readAllQuota, resolveAgyPool } from "../lib/quota-state.mjs";
import { assessPart, readRouteThresholds } from "../lib/quota-route.mjs";
import { DEFAULT_COST_PER_SESSION, runningLoad } from "../lib/running-load.mjs";
import { renderTaskResult } from "../lib/render.mjs";
import { listJobs, resolveStateDir } from "../lib/state.mjs";
import { appendUsageLog } from "../lib/usage.mjs";
import { runTrackedJob } from "../lib/tracked-jobs.mjs";
import { resolveWorkspaceRoot } from "../lib/workspace.mjs";
import { buildAgyRunOptions, buildDryRunReport, buildTaskJob, capOutput, createTrackedProgress, describeAgyRunOptions, enqueueBackgroundTask, ensureAgyAvailable, ensureValidEffort, ensureValidModel, filterJobsForCurrentClaudeSession, firstMeaningfulLine, outputCommandResult, parseCommandInput, renderDryRunReport, renderQueuedTaskLaunch, renderStderrBlock, resolveCommandCwd, resolveCommandWorkspace, runForegroundCommand, shorten } from "./shared.mjs";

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

function appendSplitLedger(workspaceRoot, event) {
  try {
    appendUsageLog(resolveStateDir(workspaceRoot), { at: new Date().toISOString(), ...event });
  } catch (error) {
    process.stderr.write(`Split ledger: ${error.code ?? error.name}\n`);
  }
}

// Sends a confirmed split plan part by part. Before each part it re-checks quota with the load the
// workspace is already running plus every earlier part, because earlier parts spent headroom: a
// later part that no longer fits stops the run instead of silently downgrading.
async function handleSplitSend(options, { cwd, workspaceRoot }) {
  const planFile = path.resolve(cwd, options.split);
  if (!fs.existsSync(planFile)) throw new Error(`Split plan not found: ${planFile}`);
  const proposal = JSON.parse(fs.readFileSync(planFile, "utf8"));
  const parts = Array.isArray(proposal.parts) ? proposal.parts : [];
  if (parts.length === 0) throw new Error("Split plan has no parts.");
  if (!options.confirm) {
    throw new Error(`Split plan ${path.basename(planFile)} needs --confirm to send ${parts.length} part(s). Nothing was sent.`);
  }
  ensureAgyAvailable(cwd);

  const thresholds = readRouteThresholds();
  const agyPool = proposal.agyPool ?? resolveAgyPool(options.model);
  const sent = { claude: 0, agy: 0 };
  const results = [];
  const rendered = [];

  for (let position = 0; position < parts.length; position += 1) {
    const part = parts[position];
    const provider = part.provider === "claude" ? "claude" : "agy";
    const sessions = Number.isFinite(part.sessions) && part.sessions > 0 ? part.sessions : 1;
    const costPerSession = Number.isFinite(part.costPerSession) && part.costPerSession > 0
      ? part.costPerSession
      : DEFAULT_COST_PER_SESSION;
    const load = sessions * costPerSession;
    const reserved = (provider === "agy" ? runningLoad() : 0) + sent[provider];
    const check = assessPart(readAllQuota(), { provider, agyPool, load, reserved, thresholds });
    if (!check.fits) {
      appendSplitLedger(workspaceRoot, { kind: "task", status: "split-stopped", requested: "agy", part: part.index ?? position + 1, provider, ...check });
      const already = position > 0 ? `; ${position} part(s) already sent` : "";
      throw new Error(`Part ${part.index ?? position + 1} no longer fits on ${provider} (5h ${check.five.toFixed(1)}%, 7d ${check.week.toFixed(1)}%). Stopped before sending it${already}.`);
    }

    const prompt = String(part.text ?? proposal.task ?? "").trim() || "Continue.";
    const taskMetadata = buildTaskRunMetadata({ prompt, resumeLast: false });
    const job = buildTaskJob(workspaceRoot, taskMetadata, { sessions, costPerSession });
    appendSplitLedger(workspaceRoot, { kind: "task", status: "split-part", requested: "agy", part: part.index ?? position + 1, provider, sessions, costPerSession });

    const { logFile, progress } = createTrackedProgress(job, { stderr: false });
    const execution = await runTrackedJob(job, () => executeTaskRun({ cwd, prompt, agyOptions: {}, jobId: job.id, onProgress: progress }), { logFile });
    sent[provider] += load;
    results.push({ part: part.index ?? position + 1, provider, sessions, status: execution.exitStatus === 0 ? "completed" : "failed", exitCode: execution.exitStatus, jobId: job.id });
    rendered.push(execution.rendered.trimEnd());
    if (execution.exitStatus !== 0) {
      process.exitCode = execution.exitStatus;
      break;
    }
  }

  const payload = { status: "split-sent", parts: results };
  const text = results.length === parts.length && results.every(result => result.status === "completed")
    ? `${rendered.join("\n\n")}\nSent ${results.length} part(s).\n`
    : `${rendered.join("\n\n")}\nSent ${results.length} of ${parts.length} part(s).\n`;
  outputResult(options.json ? payload : text, options.json);
}

export async function handleTask(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "prompt-file", "conversation", "model", "tier", "effort", "project", "add-dir", "log-file", "print-timeout", "route", "sessions", "cost", "split"],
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

  const agyOptions = buildAgyRunOptions(cwd, options, { allowResume: true, allowConversation: true });
  if (!agyOptions.model && !options.tier) {
    const picked = selectAgyModel({ kind: "task", promptLength: prompt.length });
    agyOptions.model = picked.model;
    agyOptions.autoModel = true;
  }
  ensureValidEffort(agyOptions);
  const fresh = Boolean(options.fresh);
  if (agyOptions.resumeLast && fresh) {
    throw new Error("Choose either --continue/--resume/--resume-last or --fresh.");
  }
  if (agyOptions.resumeLast && agyOptions.conversation) {
    throw new Error("Choose either --continue/--resume/--resume-last or --conversation.");
  }
  if (!prompt && !agyOptions.resumeLast && !agyOptions.conversation) {
    throw new Error("Provide prompt, prompt file, piped stdin, --conversation, or use --continue.");
  }

  const routeCheck = options["route-check"];
  if (applyAgyRoute(workspaceRoot, routeCheck ? "rescue" : "task", options, agyOptions.model)) return;
  if (routeCheck) {
    outputCommandResult({ status: "allowed" }, "Delegation allowed.\n", options.json);
    return;
  }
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
