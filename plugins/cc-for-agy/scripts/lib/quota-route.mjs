import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Routing uses these fixed levels; they are independent of the dashboard's alert settings.
export const defaultRouteThresholds = Object.freeze({ critical: 30, low: 60, weeklyFloor: 10 });

export function resolveAgentUsageState(env = process.env) {
  return env.AGENT_USAGE_STATE_DIR
    || path.join(env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "agent-usage");
}

// Settings can set this marker to disable routing without relaunching either CLI.
export function isRouteOffPersisted(env = process.env) {
  return fs.existsSync(path.join(resolveAgentUsageState(env), "route-off"));
}

export function parseRouteMode(value = "auto") {
  if (value !== "auto" && value !== "off") throw new Error("--route must be auto or off.");
  return value;
}

function fiveHourFirst(pool) {
  const [five, week] = ["5h", "7d"].map(name => pool?.[name]);
  if ([five, week].some(quota => quota?.state !== "live"
    || !Number.isFinite(quota.effectiveRemainingPct)
    || quota.effectiveRemainingPct < 0 || quota.effectiveRemainingPct > 100)) return null;
  return { five: five.effectiveRemainingPct, week: week.effectiveRemainingPct };
}

// 5h decides first. Then a 7d hard floor applies whatever 5h says; otherwise 7d only counts
// when it is critical and 5h has also dropped below Low.
function criticalWindow({ five, week }, critical, low, weeklyFloor) {
  if (five <= critical) return { window: "5h", remaining: five };
  if (week <= weeklyFloor) return { window: "7d-floor", remaining: week, five };
  if (week <= critical && five < low) return { window: "7d", remaining: week, five };
  return null;
}

// Also shipped by the companion plugin for the other host. Keep the policy identical.
export function chooseRoute({ claude, agy }, {
  requested = "agy", agyPool = "gemini", critical = defaultRouteThresholds.critical, low = defaultRouteThresholds.low,
  weeklyFloor = defaultRouteThresholds.weeklyFloor,
  enabled = true
} = {}) {
  if (!enabled) return { target: requested, reason: "Auto-Route is off." };
  const alternate = requested === "agy" ? "claude" : "agy";
  const quota = { claude: fiveHourFirst(claude?.pools?.default), agy: fiveHourFirst(agy?.pools?.[agyPool]) };
  const destination = quota[requested];
  const fallback = quota[alternate];
  if (!destination || !fallback) {
    return { target: requested, reason: "Both providers need fresh 5h and 7d quota to divert." };
  }
  const pct = value => value.toFixed(1).replace(/\.0$/, "");
  const decided = criticalWindow(destination, critical, low, weeklyFloor);
  if (!decided) {
    return { target: requested, reason: `${requested} quota is not critical (5h ${pct(destination.five)}%, 7d ${pct(destination.week)}%).` };
  }
  // The alternate follows the same 5h-first rule: its 7d window never blocks a diversion.
  if (fallback.five <= low) {
    return { target: requested, reason: `${alternate} 5h quota is not above Low (${pct(fallback.five)}% remaining).` };
  }
  const reason = decided.window === "5h"
    ? `${requested} 5h quota is critical (${pct(decided.remaining)}% remaining).`
    : decided.window === "7d-floor"
    ? `${requested} 7d quota is at the weekly floor (${pct(decided.remaining)}% remaining, floor ${weeklyFloor}%).`
    : `${requested} 7d quota is critical (${pct(decided.remaining)}% remaining) and 5h is below Low (${pct(decided.five)}% remaining).`;
  return { target: alternate, reason, detail: { ...destination, critical, low, weeklyFloor } };
}
