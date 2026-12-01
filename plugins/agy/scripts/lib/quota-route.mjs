import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Routing levels in percent remaining, per window. Dashboard settings may override them; alert levels never do.
export const defaultRouteThresholds = Object.freeze({
  fiveHour: Object.freeze({ critical: 30, low: 60 }),
  sevenDay: Object.freeze({ critical: 30, weeklyFloor: 10 }),
});
const routeProviders = ["claude", "agy"];
const windowKeys = Object.fromEntries(Object.entries(defaultRouteThresholds).map(([window, values]) => [window, Object.keys(values)]));

function pickWindows(source) {
  return Object.fromEntries(Object.entries(windowKeys).map(([window, keys]) => [
    window, Object.fromEntries(keys.filter(key => source?.[window]?.[key] !== undefined).map(key => [key, source[window][key]])),
  ]));
}

// settings.routeThresholds: { fiveHour: {critical, low}, sevenDay: {critical, weeklyFloor}, providers: { claude: {...}, agy: {...} } }.
// Top-level values apply to both providers; a provider entry overrides only the keys it sets.
function mergeThresholds(saved, provider) {
  const global = pickWindows(saved);
  const own = pickWindows(saved?.providers?.[provider]);
  return Object.fromEntries(Object.keys(windowKeys).map(window => [
    window, { ...defaultRouteThresholds[window], ...global[window], ...own[window] },
  ]));
}

export function isValidRouteThresholds(saved) {
  const inRange = value => Number.isInteger(value) && value >= 0 && value <= 100;
  return routeProviders.every(provider => {
    const { fiveHour, sevenDay } = mergeThresholds(saved, provider);
    return [...Object.values(fiveHour), ...Object.values(sevenDay)].every(inRange)
      && fiveHour.critical < fiveHour.low && sevenDay.weeklyFloor < sevenDay.critical;
  });
}

// Merges provider overrides onto the top-level values (defaults fill gaps) and returns the first
// ordering violation as { provider, window, ...numbers }, or null when every provider is ordered.
export function routeThresholdProblem(saved) {
  for (const provider of routeProviders) {
    const own = saved?.providers?.[provider] ?? {};
    const fiveHour = { ...defaultRouteThresholds.fiveHour, ...saved?.fiveHour, ...own.fiveHour };
    const sevenDay = { ...defaultRouteThresholds.sevenDay, ...saved?.sevenDay, ...own.sevenDay };
    if (fiveHour.critical >= fiveHour.low) return { provider, window: "fiveHour", critical: fiveHour.critical, low: fiveHour.low };
    if (sevenDay.weeklyFloor >= sevenDay.critical) return { provider, window: "sevenDay", weeklyFloor: sevenDay.weeklyFloor, critical: sevenDay.critical };
  }
  return null;
}

export function resolveRouteThresholds(saved) {
  const valid = isValidRouteThresholds(saved);
  return Object.fromEntries(routeProviders.map(provider => [
    provider, valid ? mergeThresholds(saved, provider) : mergeThresholds(undefined, provider),
  ]));
}

export function readRouteThresholds(env = process.env) {
  try {
    const file = path.join(resolveAgentUsageState(env), "settings.json");
    return resolveRouteThresholds(JSON.parse(fs.readFileSync(file, "utf8")).routeThresholds);
  } catch {
    return resolveRouteThresholds(undefined);
  }
}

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
function criticalWindow({ five, week }, { fiveHour, sevenDay }) {
  if (five <= fiveHour.critical) return { window: "5h", remaining: five };
  if (week <= sevenDay.weeklyFloor) return { window: "7d-floor", remaining: week, five };
  if (week <= sevenDay.critical && five < fiveHour.low) return { window: "7d", remaining: week, five };
  return null;
}

// Load already running, as a number (agy only, the original form) or { agy, claude } percent per provider.
export function reservedOn(reserved, provider) {
  if (typeof reserved === "number") return provider === "agy" ? reserved : 0;
  return Number(reserved?.[provider]) || 0;
}

// One provider's headroom after `load` percent plus `reserved` percent it has already committed.
// Both windows take the same load, matching the cost model in quota.mjs estimateCapacity; a job
// only fits when it stays above Critical in the 5h window and the 7d window alike.
export function assessPart({ claude, agy }, {
  provider = "agy", agyPool = "gemini", load = 5, reserved = 0,
  thresholds = resolveRouteThresholds(undefined)
} = {}) {
  const current = fiveHourFirst(provider === "agy" ? agy?.pools?.[agyPool] : claude?.pools?.default);
  if (!current) return { provider, fits: false, reason: "no fresh 5h/7d quota" };
  const { fiveHour, sevenDay } = thresholds[provider];
  const five = current.five - load - reserved;
  const week = current.week - load - reserved;
  return { provider, fits: five > fiveHour.critical && week > sevenDay.critical, five, week };
}

// Also shipped by the companion plugin for the other host. Keep the policy identical.
// Per-job check: would this job's sessions, at `costPerSession` % each, keep a provider above its Critical limits?
export function assessJob({ claude, agy }, {
  requested = "agy", agyPool = "gemini", sessions = 1, costPerSession = 5, reserved = 0,
  thresholds = resolveRouteThresholds(undefined)
} = {}) {
  const alternate = requested === "agy" ? "claude" : "agy";
  const load = sessions * costPerSession;
  // Running jobs consume only their own provider's headroom.
  const check = (provider, share) => assessPart({ claude, agy }, {
    provider, agyPool, load: share, reserved: reservedOn(reserved, provider), thresholds
  });
  const own = check(requested, load);
  if (own.fits) return { decision: "stay", target: requested, checks: [own] };
  const other = check(alternate, load);
  if (other.fits) return { decision: "alternate", target: alternate, checks: [own, other] };
  const halves = [check(requested, load / 2), check(alternate, load / 2)];
  if (halves.every(half => half.fits)) return { decision: "split", target: null, checks: halves };
  return { decision: "none", target: null, checks: [own, other] };
}

// Also shipped by the companion plugin for the other host. Keep the policy identical.
// Assigns a list of tasks to providers in order. Each task carries its own `sessions` (agent estimate,
// user number or user edit) and may pin `provider`. Earlier tasks spend quota for later ones, so a
// task only fits when it still clears Critical in both windows after everything before it. An
// unpinned task prefers the source side (`requested`) and falls back to the other side; a pinned
// task is checked on its own side only and is never moved.
export function planTasks({ claude, agy }, {
  requested = "agy", agyPool = "gemini", tasks = [], costPerSession = 5, reserved = 0,
  thresholds = resolveRouteThresholds(undefined)
} = {}) {
  const alternate = requested === "agy" ? "claude" : "agy";
  const spent = { claude: 0, agy: 0 };
  // A provider carries its running load plus what earlier tasks already spent.
  const committed = provider => spent[provider] + reservedOn(reserved, provider);
  const parts = tasks.map((task, position) => {
    const sessions = Number.isFinite(task.sessions) && task.sessions > 0 ? task.sessions : 1;
    const load = sessions * costPerSession;
    const pinned = task.provider === "claude" || task.provider === "agy" ? task.provider : null;
    const check = provider => assessPart({ claude, agy }, { provider, agyPool, load, reserved: committed(provider), thresholds });
    let chosen = check(pinned ?? requested);
    if (!chosen.fits && !pinned) {
      const fallback = check(alternate);
      if (fallback.fits) chosen = fallback;
    }
    if (chosen.fits) spent[chosen.provider] += load;
    return {
      index: task.index ?? position + 1, text: task.text ?? "", dependsOn: task.dependsOn ?? [],
      model: task.model ?? null, effort: task.effort ?? null,
      sessions, cost: load, pinned: Boolean(pinned), ...chosen
    };
  });
  return { requested, agyPool, costPerSession, reserved, parts, feasible: parts.length > 0 && parts.every(part => part.fits) };
}

// Turns one job of `sessions` into `count` tasks with the sessions spread as evenly as possible,
// for when the user has no task list yet. The agent or user then rewrites each task's text.
export function splitSessions(sessions, count) {
  const total = Math.max(1, Math.floor(sessions));
  const n = Math.max(1, Math.min(Math.floor(count), total));
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => base + (i < total % n ? 1 : 0));
}

// Also shipped by the companion plugin for the other host. Keep the policy identical.
export function chooseRoute({ claude, agy }, {
  requested = "agy", agyPool = "gemini", thresholds = resolveRouteThresholds(undefined),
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
  const limits = thresholds[requested];
  const decided = criticalWindow(destination, limits);
  if (!decided) {
    return { target: requested, reason: `${requested} quota is not critical (5h ${pct(destination.five)}%, 7d ${pct(destination.week)}%).` };
  }
  // The alternate follows the same 5h-first rule: its 7d window never blocks a diversion.
  if (fallback.five <= thresholds[alternate].fiveHour.low) {
    return { target: requested, reason: `${alternate} 5h quota is not above Low (${pct(fallback.five)}% remaining).` };
  }
  const weeklyFloor = limits.sevenDay.weeklyFloor;
  const reason = decided.window === "5h"
    ? `${requested} 5h quota is critical (${pct(decided.remaining)}% remaining).`
    : decided.window === "7d-floor"
    ? `${requested} 7d quota is at the weekly floor (${pct(decided.remaining)}% remaining, floor ${weeklyFloor}%).`
    : `${requested} 7d quota is critical (${pct(decided.remaining)}% remaining) and 5h is below Low (${pct(decided.five)}% remaining).`;
  const detail = { critical: limits.fiveHour.critical, low: limits.fiveHour.low, weeklyFloor };
  return { target: alternate, reason, detail: { ...destination, ...detail } };
}
