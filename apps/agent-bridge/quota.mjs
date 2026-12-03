import process from "node:process";
import { enabledProviders, levelFor, loadSettings, providerLabel } from "../agent-usage/quota.mjs";
import { probeNativeQuota } from "../agent-usage/provider-quota.mjs";
import { stateDirectory } from "../agent-usage/state.mjs";
import { routeStatus } from "../agent-usage/view-model.mjs";
import { chooseRoute, isRouteOffPersisted, resolveRouteThresholds } from "../../plugins/agy/scripts/lib/quota-route.mjs";
import { readAllQuota, writeNativeQuota } from "../../plugins/agy/scripts/lib/quota-state.mjs";

const CACHED_PROVIDERS = ["claude", "agy"];
const EXTRA_PROVIDERS = ["copilot", "codex"];

function toIsoTimestamp(seconds) {
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

function deriveProviderStatus(rawWindows, settings) {
  if (rawWindows.some((win) => win?.state === "exhausted")) {
    return "critical";
  }

  const liveLevels = rawWindows
    .filter((win) => win?.state === "live" && Number.isFinite(win.effectiveRemainingPct))
    .map((win) => levelFor(win.effectiveRemainingPct, settings));

  if (liveLevels.length > 0) {
    if (liveLevels.includes("critical")) return "critical";
    if (liveLevels.includes("low")) return "low";
    return "ok";
  }

  if (rawWindows.some((win) => win?.state === "aging" || win?.state === "reset_assumed")) {
    return "stale";
  }

  return "unknown";
}

function buildCachedProviderEntry(id, source, enabled, settings) {
  const defaultPool = id === "claude" ? "default" : "gemini";
  const poolName = id === "agy" ? source.activePool || defaultPool : defaultPool;
  const pool = source.pools?.[poolName] ?? source.pools?.[defaultPool];
  const rawWindows = ["5h", "7d"].map((label) => ({ label, win: pool?.[label] }));

  const windows = rawWindows.map(({ label, win }) => ({
    label,
    usedPercent: win?.effectiveUsedPct ?? null,
    remainingPercent: win?.effectiveRemainingPct ?? null,
    resetsAt: toIsoTimestamp(win?.resetsAt)
  }));

  return {
    id,
    name: providerLabel(id),
    enabled,
    windows,
    status: deriveProviderStatus(rawWindows.map((entry) => entry.win), settings),
    updatedAt: toIsoTimestamp(source.capturedAt)
  };
}

function buildProbedProviderEntry(id, sample, enabled, settings) {
  const entries = Object.entries(sample.windows ?? {}).filter(([, win]) => win);
  const rawWindows = entries.map(([, win]) => ({
    state: "live",
    effectiveRemainingPct: win.remaining
  }));
  const windows = entries.map(([label, win]) => ({
    label,
    usedPercent: Number.isFinite(win.remaining) ? Math.max(0, 100 - win.remaining) : null,
    remainingPercent: Number.isFinite(win.remaining) ? win.remaining : null,
    resetsAt: toIsoTimestamp(win.resetsAt)
  }));

  return {
    id,
    name: providerLabel(id),
    enabled,
    windows,
    status: deriveProviderStatus(rawWindows, settings),
    updatedAt: Number.isFinite(sample.captured) ? new Date(sample.captured).toISOString() : null
  };
}

/**
 * Collect quota status from the shared Agent Usage cache (and optionally refresh via native CLI probes).
 * Never throws on empty or missing cache files.
 */
export async function collectQuota({
  env = process.env,
  now = Date.now,
  refresh = false,
  probe = probeNativeQuota,
  stderr = process.stderr
} = {}) {
  const nowFn = typeof now === "function" ? now : () => now;
  const directory = stateDirectory(env);
  const settings = loadSettings(directory);
  const enabledList = enabledProviders(settings);
  const extraSamples = new Map();

  if (refresh) {
    const settled = await Promise.allSettled(
      enabledList.map(async (id) => ({ id, sample: await probe(id, env, nowFn) }))
    );
    for (const [index, outcome] of settled.entries()) {
      const id = enabledList[index];
      if (outcome.status === "rejected") {
        const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        stderr?.write?.(`Agent Usage · ${id} quota probe: ${msg}\n`);
        continue;
      }
      const { sample } = outcome.value;
      if (!sample) continue;
      if (CACHED_PROVIDERS.includes(id)) {
        writeNativeQuota(id, sample, env);
      } else {
        extraSamples.set(id, sample);
      }
    }
  }

  const currentMs = nowFn();
  const nowSec = Math.floor(currentMs / 1000);
  const shared = readAllQuota({ env, nowSec });
  const providers = [];

  for (const id of CACHED_PROVIDERS) {
    const source = shared[id];
    if (!source?.available) continue;
    providers.push(buildCachedProviderEntry(id, source, enabledList.includes(id), settings));
  }

  for (const id of EXTRA_PROVIDERS) {
    const sample = extraSamples.get(id);
    if (!sample) continue;
    providers.push(buildProbedProviderEntry(id, sample, enabledList.includes(id), settings));
  }

  const autoRoute = !isRouteOffPersisted(env);
  const routeOptions = {
    enabled: autoRoute,
    thresholds: resolveRouteThresholds(settings.routeThresholds)
  };
  const decide = (requested) => {
    const decision = {
      requested,
      ...chooseRoute(shared, {
        ...routeOptions,
        requested,
        ...(requested === "claude" ? { agyPool: shared.agy.activePool || "gemini" } : {})
      })
    };
    return { ...decision, routeStatus: routeStatus(decision, autoRoute) };
  };

  return {
    generatedAt: new Date(currentMs).toISOString(),
    providers,
    routing: {
      claudeToAgy: decide("agy"),
      agyToClaude: decide("claude")
    }
  };
}

function formatAge(updatedAt, nowMs) {
  if (!updatedAt) return "unknown";
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) return "unknown";
  const diffSec = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}

function formatWindowsSummary(windows) {
  if (!windows.length) return "—";
  return windows
    .map((win) => {
      const pct = Number.isFinite(win.remainingPercent)
        ? `${Math.floor(win.remainingPercent)}%`
        : "—";
      return `${win.label} ${pct}`;
    })
    .join(" · ");
}

/**
 * Format a compact human-readable table for `agent-bridge quota`.
 */
export function formatQuotaTable(snapshot, { now = Date.now } = {}) {
  const nowMs = typeof now === "function" ? now() : now;
  if (!snapshot.providers.length) {
    return "No cached quota data.";
  }

  const rows = snapshot.providers.map((provider) => ({
    name: provider.name,
    enabled: provider.enabled ? "yes" : "no",
    status: provider.status,
    windows: formatWindowsSummary(provider.windows),
    updated: formatAge(provider.updatedAt, nowMs)
  }));

  const headers = {
    name: "Provider",
    enabled: "Enabled",
    status: "Status",
    windows: "Windows",
    updated: "Updated"
  };

  const widths = {};
  for (const key of Object.keys(headers)) {
    widths[key] = Math.max(headers[key].length, ...rows.map((row) => row[key].length));
  }

  const formatRow = (row) =>
    [
      row.name.padEnd(widths.name),
      row.enabled.padEnd(widths.enabled),
      row.status.padEnd(widths.status),
      row.windows.padEnd(widths.windows),
      row.updated
    ].join("  ");

  const lines = [formatRow(headers), formatRow(Object.fromEntries(Object.keys(headers).map((k) => [k, "-".repeat(widths[k])])))];
  for (const row of rows) {
    lines.push(formatRow(row));
  }

  if (snapshot.routing) {
    lines.push("");
    lines.push("Routing:");
    lines.push(`  Claude -> agy: ${snapshot.routing.claudeToAgy.routeStatus} (${snapshot.routing.claudeToAgy.reason})`);
    lines.push(`  agy -> Claude: ${snapshot.routing.agyToClaude.routeStatus} (${snapshot.routing.agyToClaude.reason})`);
  }

  return lines.join("\n");
}
