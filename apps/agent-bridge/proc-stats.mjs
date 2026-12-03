import path from "node:path";
import process from "node:process";
import { runCommand } from "../../plugins/agy/scripts/lib/process.mjs";

const PS_MAX_BUFFER = 16 * 1024 * 1024;
const PS_ARGS = ["-A", "-o", "pid=,ppid=,%cpu=,rss=,comm="];
const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+([0-9]+(?:[.,][0-9]+)?)\s+(\d+)(?:\s+(.*))?\s*$/;

export function defaultRunner(command, args, options = {}) {
  return runCommand(command, args, { maxBuffer: PS_MAX_BUFFER, ...options });
}

function roundCpu(value) {
  return Math.round(value * 10) / 10;
}

function commandName(rawCommand) {
  const trimmed = String(rawCommand ?? "").trim();
  if (!trimmed) return "";
  return path.posix.basename(trimmed) || trimmed;
}

/**
 * Parse `ps -A -o pid=,ppid=,%cpu=,rss=,comm=` output into lookup maps.
 */
export function parsePsOutput(stdout) {
  const byPid = new Map();
  const childrenByPpid = new Map();
  const text = String(stdout ?? "");

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = PS_LINE_RE.exec(line);
    if (!match) continue;

    const pid = Number.parseInt(match[1], 10);
    const ppid = Number.parseInt(match[2], 10);
    const cpuPercent = Number.parseFloat(match[3].replace(",", "."));
    const rssKiB = Number.parseInt(match[4], 10);
    if (!Number.isFinite(pid) || pid <= 0 || !Number.isFinite(ppid) || !Number.isFinite(cpuPercent) || !Number.isFinite(rssKiB)) {
      continue;
    }

    const entry = {
      pid,
      ppid,
      cpuPercent,
      rssBytes: rssKiB * 1024,
      command: commandName(match[5])
    };
    byPid.set(pid, entry);

    let siblings = childrenByPpid.get(ppid);
    if (!siblings) {
      siblings = [];
      childrenByPpid.set(ppid, siblings);
    }
    siblings.push(pid);
  }

  return { byPid, childrenByPpid };
}

function isHeavierProcess(candidate, current) {
  if (!current) return true;
  if (candidate.cpuPercent !== current.cpuPercent) {
    return candidate.cpuPercent > current.cpuPercent;
  }
  if (candidate.rssBytes !== current.rssBytes) {
    return candidate.rssBytes > current.rssBytes;
  }
  return candidate.pid < current.pid;
}

/**
 * Aggregate CPU%, RSS bytes, process count, and heaviest descendant for a single root PID.
 */
export function summarizeRootProcess(rootPid, processTree) {
  const root = processTree.byPid.get(rootPid);
  if (!root) {
    return {
      pid: rootPid,
      alive: false,
      cpuPercent: 0,
      rssBytes: 0,
      processCount: 0,
      top: null
    };
  }

  const queue = [rootPid];
  const visited = new Set(queue);
  let cpuSum = 0;
  let rssSumBytes = 0;
  let heaviest = null;

  for (let index = 0; index < queue.length; index += 1) {
    const pid = queue[index];
    const entry = processTree.byPid.get(pid);
    if (!entry) continue;

    cpuSum += entry.cpuPercent;
    rssSumBytes += entry.rssBytes;
    if (isHeavierProcess(entry, heaviest)) {
      heaviest = entry;
    }

    const children = processTree.childrenByPpid.get(pid);
    if (!children) continue;
    for (const childPid of children) {
      if (!visited.has(childPid)) {
        visited.add(childPid);
        queue.push(childPid);
      }
    }
  }

  return {
    pid: rootPid,
    alive: true,
    cpuPercent: roundCpu(cpuSum),
    rssBytes: rssSumBytes,
    processCount: visited.size,
    top: heaviest
      ? {
          pid: heaviest.pid,
          command: heaviest.command,
          cpuPercent: roundCpu(heaviest.cpuPercent),
          rssBytes: heaviest.rssBytes
        }
      : null
  };
}

/**
 * Collect aggregated CPU% and RSS memory for one or more root PIDs using a single `ps` snapshot.
 */
export function collectProcStats({ pids = [], run = defaultRunner, now = Date.now } = {}) {
  const nowMs = typeof now === "function" ? now() : now;
  const generatedAt = new Date(nowMs).toISOString();

  if (!pids.length) {
    return { generatedAt, roots: [] };
  }

  let stdout = "";
  try {
    const result = run("ps", PS_ARGS, { maxBuffer: PS_MAX_BUFFER });
    if (result && !result.error && result.status === 0) {
      stdout = result.stdout ?? "";
    }
  } catch {
    stdout = "";
  }

  const processTree = parsePsOutput(stdout);
  return {
    generatedAt,
    roots: pids.map((pid) => summarizeRootProcess(pid, processTree))
  };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes < kb) return `${Math.round(bytes)} B`;
  if (bytes < mb) return `${Math.round(bytes / kb)} KB`;
  if (bytes < gb) return `${Math.round(bytes / mb)} MB`;
  return `${(bytes / gb).toFixed(1)} GB`;
}

/**
 * Format a compact human-readable table for `agent-bridge proc-stats`.
 */
export function formatProcStatsTable(snapshot) {
  if (!snapshot?.roots?.length) {
    return "No root PIDs requested.";
  }

  const rows = snapshot.roots.map((root) => ({
    pid: String(root.pid),
    alive: root.alive ? "yes" : "no",
    cpu: `${root.cpuPercent.toFixed(1)}%`,
    memory: formatBytes(root.rssBytes),
    procs: String(root.processCount),
    top: root.top ? `${root.top.command || root.top.pid} (${root.top.cpuPercent.toFixed(1)}%)` : "—"
  }));

  const headers = {
    pid: "PID",
    alive: "Alive",
    cpu: "CPU%",
    memory: "Memory",
    procs: "Procs",
    top: "Top"
  };

  const widths = {};
  for (const key of Object.keys(headers)) {
    widths[key] = Math.max(headers[key].length, ...rows.map((row) => row[key].length));
  }

  const formatRow = (row) =>
    [
      row.pid.padEnd(widths.pid),
      row.alive.padEnd(widths.alive),
      row.cpu.padEnd(widths.cpu),
      row.memory.padEnd(widths.memory),
      row.procs.padEnd(widths.procs),
      row.top
    ].join("  ");

  const separator = Object.fromEntries(Object.keys(headers).map((k) => [k, "-".repeat(widths[k])]));
  return [formatRow(headers), formatRow(separator), ...rows.map(formatRow)].join("\n");
}
