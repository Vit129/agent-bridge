import fs from "node:fs";
import path from "node:path";

import { agyStateRoot as resolveStateRoot } from "./state.mjs";

export const DEFAULT_COST_PER_SESSION = 5;

function jobLoad(job) {
  const sessions = Number.isFinite(job.sessions) && job.sessions > 0 ? job.sessions : 1;
  const cost = Number.isFinite(job.costPerSession) && job.costPerSession > 0
    ? job.costPerSession
    : DEFAULT_COST_PER_SESSION;
  return sessions * cost;
}

// Total agy load (percent) reserved by task jobs already running or queued in every workspace.
// Jobs recorded before sizing existed count as one session at the default cost.
export function runningLoad({ root, env = process.env } = {}) {
  const stateRoot = root ?? resolveStateRoot(env);
  let entries;
  try {
    entries = fs.readdirSync(stateRoot, { withFileTypes: true });
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const state = JSON.parse(fs.readFileSync(path.join(stateRoot, entry.name, "state.json"), "utf8"));
      for (const job of state.jobs ?? []) {
        if (job.kind !== "task") continue;
        if (job.status !== "running" && job.status !== "queued") continue;
        total += jobLoad(job);
      }
    } catch {
      // Unreadable or malformed workspace state must not block routing.
    }
  }
  return total;
}
