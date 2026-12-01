import fs from "node:fs";
import path from "node:path";

import { agyStateRoot as resolveStateRoot } from "./state.mjs";
import { sharedRunningEntries } from "./running-jobs.mjs";

export const DEFAULT_COST_PER_SESSION = 5;

function jobLoad(job) {
  const sessions = Number.isFinite(job.sessions) && job.sessions > 0 ? job.sessions : 1;
  const cost = Number.isFinite(job.costPerSession) && job.costPerSession > 0
    ? job.costPerSession
    : DEFAULT_COST_PER_SESSION;
  return sessions * cost;
}

// Total load (percent) on `provider` reserved by task jobs already running or queued. A job without a
// provider is an agy job (recorded before split plans could send to Claude). Counts every workspace's
// state.json under `root` and the shared registry, which both plugins can read, deduplicated by job id.
// Jobs recorded before sizing existed count as one session at the default cost.
export function runningLoad({ root, env = process.env, now = Date.now(), provider = "agy" } = {}) {
  const loads = new Map();
  const stateRoot = root ?? resolveStateRoot(env);
  let entries = [];
  try {
    entries = fs.readdirSync(stateRoot, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const state = JSON.parse(fs.readFileSync(path.join(stateRoot, entry.name, "state.json"), "utf8"));
      for (const job of state.jobs ?? []) {
        if (job.kind !== "task" || (job.provider ?? "agy") !== provider) continue;
        if (job.status !== "running" && job.status !== "queued") continue;
        loads.set(job.id ?? `${entry.name}:${loads.size}`, jobLoad(job));
      }
    } catch {
      // Unreadable or malformed workspace state must not block routing.
    }
  }
  for (const entry of sharedRunningEntries({ env, now })) {
    if ((entry.provider ?? "agy") === provider && !loads.has(entry.id)) loads.set(entry.id, jobLoad(entry));
  }
  return [...loads.values()].reduce((total, load) => total + load, 0);
}
