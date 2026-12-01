import fs from "node:fs";
import path from "node:path";

import { resolveAgentUsageState } from "./quota-route.mjs";

// Shared across both plugins: each queued or running task writes one small file under the Agent Usage state dir.
const DIR_NAME = "running-jobs";
const ACTIVE_STATUSES = new Set(["queued", "running"]);
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_COST_PER_SESSION = 5;

function registryDir(env) {
  return path.join(resolveAgentUsageState(env), DIR_NAME);
}

function fileFor(env, id) {
  return path.join(registryDir(env), `${String(id).replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

export function syncRunningJob(job, { env = process.env, now = Date.now() } = {}) {
  if (job.kind !== "task") return;
  if (!ACTIVE_STATUSES.has(job.status)) {
    fs.rmSync(fileFor(env, job.id), { force: true });
    return;
  }
  const sessions = Number.isFinite(job.sessions) && job.sessions > 0 ? job.sessions : 1;
  const costPerSession = Number.isFinite(job.costPerSession) && job.costPerSession > 0 ? job.costPerSession : DEFAULT_COST_PER_SESSION;
  fs.mkdirSync(registryDir(env), { recursive: true, mode: 0o700 });
  fs.writeFileSync(fileFor(env, job.id), JSON.stringify({ id: job.id, provider: job.provider === "claude" ? "claude" : "agy", sessions, costPerSession, registeredAt: new Date(now).toISOString() }), { mode: 0o600 });
}

// Live entries from every plugin, ignoring files older than MAX_AGE_MS so a crashed job cannot hold load forever.
export function sharedRunningEntries({ env = process.env, now = Date.now() } = {}) {
  let names;
  try {
    names = fs.readdirSync(registryDir(env));
  } catch {
    return [];
  }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(registryDir(env), name), "utf8"));
      if (now - Date.parse(entry.registeredAt) > MAX_AGE_MS) continue;
      entries.push(entry);
    } catch {
      continue;
    }
  }
  return entries;
}
