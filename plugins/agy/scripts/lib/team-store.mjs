import fs from "node:fs";
import path from "node:path";

import { planDir } from "./split-plan.mjs";

// Team state on disk: <planDir>/teams/<id>/{tasks.json,state.json,board.jsonl,lock,mail/<worker>.jsonl}.
// Every read-modify-write runs under one lock file, so claims and mail counters cannot race.

export const STATUSES = ["open", "claimed", "done", "blocked", "merged"];

export function teamDir(workspaceRoot, teamId, env = process.env) {
  if (!/^[A-Za-z0-9._-]+$/.test(teamId)) throw new Error("Team id may only use letters, digits, . _ -");
  return path.join(planDir(workspaceRoot, env), "teams", teamId);
}

const sleepMs = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock(dir, fn, { staleMs = 10_000, waitMs = 5_000 } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, "lock");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch (error) {
      // Windows reports a lock being deleted by its holder as EPERM/EACCES/EBUSY: retry like EEXIST.
      if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) fs.rmSync(lock, { force: true });
      } catch {
        // the holder released it between the two calls
      }
      if (Date.now() > deadline) throw new Error(`Team lock busy: ${lock}`);
      sleepMs(10);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
const writeJson = (file, value) => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
};

// Split-plan task shape plus owned_files, status and owner. Existing split-plan code never sees these fields.
export function normalizeTeamTasks(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("Team needs at least one task.");
  const ids = new Set();
  const tasks = list.map((raw, i) => {
    const id = String(raw.id ?? i + 1);
    if (ids.has(id)) throw new Error(`Duplicate task id ${id}.`);
    ids.add(id);
    const status = raw.status ?? "open";
    if (!STATUSES.includes(status)) throw new Error(`Task ${id}: status must be one of ${STATUSES.join("|")}.`);
    return {
      id,
      title: String(raw.title ?? raw.text ?? "").trim(),
      text: String(raw.text ?? raw.title ?? "").trim(),
      owned_files: Array.isArray(raw.owned_files) ? raw.owned_files.map(String) : [],
      deps: Array.isArray(raw.deps) ? raw.deps.map(String) : [],
      provider: raw.provider ?? "claude",
      model: raw.model ?? null,
      status,
      owner: raw.owner ?? null
    };
  });
  for (const task of tasks) for (const dep of task.deps) if (!ids.has(dep)) throw new Error(`Task ${task.id} depends on unknown task ${dep}.`);
  return tasks;
}

export function initTeam(dir, list) {
  const tasks = normalizeTeamTasks(list);
  return withLock(dir, () => {
    fs.mkdirSync(path.join(dir, "mail"), { recursive: true, mode: 0o700 });
    writeJson(path.join(dir, "tasks.json"), { tasks });
    if (!fs.existsSync(path.join(dir, "state.json"))) writeJson(path.join(dir, "state.json"), { workers: {} });
    return tasks;
  });
}

export const readTasks = dir => readJson(path.join(dir, "tasks.json"), { tasks: [] }).tasks;

export function updateTasks(dir, fn) {
  return withLock(dir, () => {
    const file = path.join(dir, "tasks.json");
    const data = readJson(file, { tasks: [] });
    const result = fn(data.tasks);
    writeJson(file, data);
    return result;
  });
}

export function updateState(dir, fn) {
  return withLock(dir, () => {
    const file = path.join(dir, "state.json");
    const state = readJson(file, { workers: {} });
    const result = fn(state);
    writeJson(file, state);
    return result;
  });
}

export const workerState = (state, worker) => (state.workers[worker] ??= { mailCursor: 0, sent: {}, wakes: {}, lastWake: 0, session: null });

// Atomic claim: the first open task whose deps are all merged (or the named one). Returns the task or null.
export function claimTask(dir, owner, id = null) {
  return updateTasks(dir, tasks => {
    const merged = new Set(tasks.filter(t => t.status === "merged").map(t => t.id));
    const task = tasks.find(t => t.status === "open" && (id === null || t.id === id) && t.deps.every(d => merged.has(d)));
    if (!task) return null;
    task.status = "claimed";
    task.owner = owner;
    return { ...task };
  });
}

export function setStatus(dir, id, status, extra = {}) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status ${status}.`);
  return updateTasks(dir, tasks => {
    const task = tasks.find(t => t.id === id);
    if (!task) throw new Error(`Unknown task ${id}.`);
    Object.assign(task, extra, { status });
    return { ...task };
  });
}

// board.jsonl: results and decisions only.
export function appendBoard(dir, entry) {
  withLock(dir, () => fs.appendFileSync(path.join(dir, "board.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, "utf8"));
}
