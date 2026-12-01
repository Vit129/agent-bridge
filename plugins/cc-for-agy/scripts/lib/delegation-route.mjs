import { chooseRoute, isRouteOffPersisted, parseRouteMode, readRouteThresholds } from "./quota-route.mjs";
import { briefText, findProgressBrief, recommendationMessage } from "./route-brief.mjs";
import { readAllQuota, resolveAgyPool } from "./quota-state.mjs";
import { appendUsageLog, nowIso } from "./state.mjs";

export const DIVERSION_PREFIX = "Auto-route diverted";

export function autoRoute(requested, { env = process.env, nowSec, model } = {}) {
  const quota = readAllQuota({ env, nowSec });
  const agyPool = model ? resolveAgyPool(model) : quota.agy.activePool || "gemini";
  return chooseRoute(quota, { requested, agyPool, enabled: !isRouteOffPersisted(env), thresholds: readRouteThresholds(env) });
}

export function recordDiversion(cwd, kind, requested, decision, env = process.env, userFacing = false) {
  const event = { kind, status: "diverted", requested, ...decision };
  try {
    appendUsageLog(cwd, { at: nowIso(), ...event }, env);
  } catch (error) {
    process.stderr.write(`Quota diversion ledger: ${error.code ?? error.name}\n`);
  }
  return { ...event, message: recommendationMessage(DIVERSION_PREFIX, requested, decision, findProgressBrief(cwd, env), userFacing) };
}

function recordOverride(cwd, kind, decision, env = process.env) {
  try {
    appendUsageLog(cwd, { at: nowIso(), kind, status: "overridden", requested: "claude", ...decision }, env);
  } catch (error) {
    process.stderr.write(`Quota diversion ledger: ${error.code ?? error.name}\n`);
  }
  process.stderr.write(`Auto-Route override: running in Claude although the rule recommends agy. ${decision.reason} ${briefText(findProgressBrief(cwd, env))}\n`);
}

export function checkClaudeRoute(cwd, kind, route) {
  const off = parseRouteMode(route) === "off";
  const decision = autoRoute("claude");
  if (off) {
    // Override: the job still runs; the ledger keeps what the rule would have done.
    if (decision.target === "agy") recordOverride(cwd, kind, decision);
    return null;
  }
  return decision.target === "agy" ? recordDiversion(cwd, kind, "claude", decision) : null;
}
