import { decideRoute, readAllQuota, resolveAgyPool } from "../lib/quota-state.mjs";
import { assessJob, chooseRoute, isRouteOffPersisted, parseRouteMode, readRouteThresholds } from "../lib/quota-route.mjs";
import { briefText, findProgressBrief, recommendationMessage } from "../lib/route-brief.mjs";
import { runningLoad } from "../lib/running-load.mjs";
import { resolveStateDir } from "../lib/state.mjs";
import { appendUsageLog } from "../lib/usage.mjs";
import { outputResult, parseCommandInput } from "./shared.mjs";

function appendLedger(workspaceRoot, event) {
  try {
    appendUsageLog(resolveStateDir(workspaceRoot), { at: new Date().toISOString(), ...event });
  } catch (error) {
    process.stderr.write(`Quota diversion ledger: ${error.code ?? error.name}\n`);
  }
}

// --route off on a job the rule would divert: it still runs, the ledger keeps the reason and the
// caller gets the same brief a diversion would carry.
function recordOverride(workspaceRoot, kind, decision) {
  appendLedger(workspaceRoot, { kind, status: "overridden", requested: "agy", ...decision });
  process.stderr.write(`Auto-Route override: running in agy although the rule recommends ${decision.target}. ${decision.reason} ${briefText(findProgressBrief(workspaceRoot))}\n`);
}

export function applyAgyRoute(workspaceRoot, kind, options, model) {
  const mode = parseRouteMode(options.route);
  if (options["dry-run"] || !process.env.CLAUDECODE || isRouteOffPersisted()) return false;
  const quota = readAllQuota();
  const settings = { agyPool: resolveAgyPool(model), thresholds: readRouteThresholds() };
  const decision = chooseRoute(quota, { ...settings, requested: "agy" });
  if (mode === "off") {
    if (decision.target !== "agy") recordOverride(workspaceRoot, kind, decision);
    return false;
  }
  if (decision.target === "agy") {
    const recommendation = chooseRoute(quota, { ...settings, requested: "claude" });
    if (recommendation.target === "agy") {
      process.stderr.write(`Auto-route recommends delegating to agy. ${recommendation.reason}\n`);
    }
    return false;
  }

  const event = { kind, status: "diverted", requested: "agy", ...decision };
  appendLedger(workspaceRoot, event);
  const message = recommendationMessage("Auto-route diverted", "agy", decision, findProgressBrief(workspaceRoot));
  outputResult(options.json ? { ...event, message } : `${message}\n`, options.json);
  process.exitCode = 1;
  return true;
}

function formatWindow(w) {
  if (!w || w.state === "unknown") return "unknown";
  return `${w.effectiveRemainingPct}% rem (${w.state})`;
}

export function renderRouteReport(decision, quota, recommendation, job, aodd) {
  const lines = [
    "# Quota Route Decision",
    "",
    `Selected: ${decision.selected ? `${decision.selected.provider}:${decision.selected.pool}` : "none"}`,
    `Reason: ${decision.reason}`,
    "",
    "Pools:",
    `- claude:default — 5h: ${formatWindow(quota.claude.pools.default["5h"])}, 7d: ${formatWindow(quota.claude.pools.default["7d"])}`,
    `- agy:gemini — 5h: ${formatWindow(quota.agy.pools.gemini["5h"])}, 7d: ${formatWindow(quota.agy.pools.gemini["7d"])}`,
    `- agy:argon — 7d: ${formatWindow(quota.agy.pools.argon["7d"])}`,
    `- agy:3p — 5h: ${formatWindow(quota.agy.pools["3p"]["5h"])}, 7d: ${formatWindow(quota.agy.pools["3p"]["7d"])}`
  ];
  if (recommendation?.target === "agy") lines.push(`Auto-route recommends delegating to agy. ${recommendation.reason}`);
  if (aodd) lines.push(`Open AODD task: ${aodd.nextTask} (${aodd.progressFile}). Size the job against this task.`);
  if (job) lines.push(`Job: ${job.decision}${job.target ? ` → ${job.target}` : ""}. ${job.checks.map(check => `${check.provider} ${check.fits ? "fits" : "does not fit"}${check.five === undefined ? "" : ` (5h ${check.five.toFixed(1)}%, 7d ${check.week.toFixed(1)}% after job)`}`).join("; ")}.`);
  return `${lines.join("\n")}\n`;
}

export function handleRoute(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["preferred", "model", "min-5h", "min-7d", "sessions", "cost", "from"],
    booleanOptions: ["json"]
  });

  const min5h = options["min-5h"] !== undefined ? Number(options["min-5h"]) : undefined;
  const min7d = options["min-7d"] !== undefined ? Number(options["min-7d"]) : undefined;
  const decision = decideRoute({
    preferred: options.preferred,
    model: options.model,
    min5h: Number.isFinite(min5h) ? min5h : undefined,
    min7d: Number.isFinite(min7d) ? min7d : undefined
  });
  const quota = readAllQuota();
  const recommendation = chooseRoute(quota, {
    requested: "claude", agyPool: resolveAgyPool(options.model), enabled: !isRouteOffPersisted(), thresholds: readRouteThresholds(),
  });
  const payload = { ...decision, quota, recommendation };
  if (options.sessions !== undefined) {
    const sessions = Number(options.sessions);
    const costPerSession = options.cost !== undefined ? Number(options.cost) : 5;
    if (!Number.isFinite(sessions) || sessions <= 0 || !Number.isFinite(costPerSession) || costPerSession <= 0) {
      throw new Error("--sessions and --cost must be positive numbers.");
    }
    if (options.from !== undefined && options.from !== "agy" && options.from !== "claude") {
      throw new Error("--from must be agy or claude.");
    }
    const reserved = { agy: runningLoad(), claude: runningLoad({ provider: "claude" }) };
    payload.reserved = reserved;
    payload.job = assessJob(quota, {
      requested: options.from === "claude" ? "claude" : "agy", agyPool: resolveAgyPool(options.model), sessions, costPerSession, reserved, thresholds: readRouteThresholds(),
    });
    payload.aodd = findProgressBrief(process.cwd());
  }

  outputResult(
    options.json ? payload : renderRouteReport(decision, quota, recommendation, payload.job, payload.aodd),
    options.json
  );
}
