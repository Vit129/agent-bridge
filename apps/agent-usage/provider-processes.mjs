import { execFile } from 'node:child_process';
import path from 'node:path';

export const PS_ARGS = ['-A', '-o', 'pid=,ppid=,%cpu=,rss=,args='];
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const PS_TIMEOUT_MS = 5000;
const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+([0-9]+(?:[.,][0-9]+)?)\s+(\d+)(?:\s+(.*))?\s*$/;

function defaultRunner(command, args) {
  return new Promise(resolve => {
    execFile(
      command,
      args,
      { encoding: 'utf8', maxBuffer: PS_MAX_BUFFER, timeout: PS_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ command, args, status: 0, signal: null, stdout: stdout ?? '', stderr: stderr ?? '', error: null });
          return;
        }
        const exitCode = typeof error.code === 'number' ? error.code : null;
        resolve({
          command,
          args,
          status: exitCode ?? (error.signal ? 1 : 0),
          signal: error.signal ?? null,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          error: exitCode !== null ? null : error,
        });
      },
    );
  });
}

function roundCpu(value) {
  return Math.round(value * 10) / 10;
}

function firstToken(args) {
  return String(args ?? '').trim().split(/\s+/, 1)[0] ?? '';
}

function processName(rawArgs) {
  const trimmed = String(rawArgs ?? '').trim();
  if (!trimmed) return '';
  const macOsMarker = '/Contents/MacOS/';
  const markerIndex = trimmed.lastIndexOf(macOsMarker);
  if (markerIndex !== -1) {
    const after = trimmed.slice(markerIndex + macOsMarker.length).trim();
    return after.replace(/\s+--?.*$/, '').trim() || after;
  }
  const token = firstToken(trimmed);
  return path.posix.basename(token) || trimmed;
}

export function classifyProcess(args) {
  const text = String(args ?? '').trim();
  if (!text) return null;
  if (/\.vscode[\\/]extensions[\\/]github\.copilot.*copilot-language-server(?:\s|$)/i.test(text)) {
    return 'copilot-vscode';
  }
  const executable = firstToken(text);
  if (/(?:^|\/)copilot-deepseek$/.test(executable)) return 'copilot-deepseek';
  if (/(?:^|\/)copilot$/.test(executable)) {
    return /(?:^|\s)--model(?:=|\s+)deepseek(?:\s|$)/.test(text) ? 'copilot-deepseek' : 'copilot-cli';
  }
  if (/\/Claude(?:Code)?\.app\//.test(text) || /(?:^|\/)claude$/.test(executable)) return 'claude';
  if (/\/Antigravity\.app\//.test(text) || /(?:^|\/)agy$/.test(executable)) return 'agy';
  if (/\/Codex\.app\//.test(text) || /(?:^|\/)codex$/.test(executable)) return 'codex';
  return null;
}

function parsePsRows(stdout) {
  const byPid = new Map();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = PS_LINE_RE.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const ppid = Number.parseInt(match[2], 10);
    const cpuPercent = Number.parseFloat(match[3].replace(',', '.'));
    const rssKiB = Number.parseInt(match[4], 10);
    if (!Number.isFinite(pid) || pid <= 0 || !Number.isFinite(ppid) || !Number.isFinite(cpuPercent) || !Number.isFinite(rssKiB)) {
      continue;
    }
    const rawArgs = (match[5] ?? '').trim();
    byPid.set(pid, {
      pid,
      ppid,
      cpuPercent,
      rssBytes: rssKiB * 1024,
      args: rawArgs,
      name: processName(rawArgs),
      bucket: classifyProcess(rawArgs),
    });
  }
  return byPid;
}

function assignUnclassifiedDescendants(byPid) {
  for (const entry of byPid.values()) {
    if (entry.bucket !== null) continue;
    const seen = new Set([entry.pid]);
    let parentPid = entry.ppid;
    while (parentPid > 0 && !seen.has(parentPid)) {
      seen.add(parentPid);
      const parent = byPid.get(parentPid);
      if (!parent) break;
      if (parent.bucket !== null) {
        entry.bucket = parent.bucket;
        break;
      }
      parentPid = parent.ppid;
    }
  }
}

function isHeavier(candidate, current) {
  if (!current) return true;
  if (candidate.cpuPercent !== current.cpuPercent) return candidate.cpuPercent > current.cpuPercent;
  if (candidate.rssBytes !== current.rssBytes) return candidate.rssBytes > current.rssBytes;
  return candidate.pid < current.pid;
}

function summarizeBucket(entries) {
  let cpuSum = 0;
  let rssBytes = 0;
  let heaviest = null;
  for (const entry of entries) {
    cpuSum += entry.cpuPercent;
    rssBytes += entry.rssBytes;
    if (isHeavier(entry, heaviest)) heaviest = entry;
  }
  return {
    running: entries.length > 0,
    processCount: entries.length,
    cpuPercent: roundCpu(cpuSum),
    rssBytes,
    top: heaviest
      ? { name: heaviest.name, cpuPercent: roundCpu(heaviest.cpuPercent), rssBytes: heaviest.rssBytes }
      : null,
  };
}

export async function collectProviderProcStats({ run = defaultRunner, now = Date.now } = {}) {
  const capturedAt = typeof now === 'function' ? now() : now;
  let result;
  try {
    result = await run('ps', PS_ARGS);
  } catch (error) {
    return { capturedAt, error: error?.message || String(error) };
  }
  if (!result) return { capturedAt, error: 'ps failed' };
  if (result.error) return { capturedAt, error: result.error.message || String(result.error) };
  if (result.status !== 0) {
    const detail = String(result.stderr ?? '').trim();
    return { capturedAt, error: detail || `ps exited with status ${result.status}` };
  }

  const byPid = parsePsRows(result.stdout);
  assignUnclassifiedDescendants(byPid);

  const buckets = {
    claude: [],
    agy: [],
    codex: [],
    'copilot-cli': [],
    'copilot-vscode': [],
    'copilot-deepseek': [],
  };
  for (const entry of byPid.values()) {
    if (entry.bucket && buckets[entry.bucket]) {
      buckets[entry.bucket].push(entry);
    }
  }

  const copilotCli = buckets['copilot-cli'];
  const copilotVscode = buckets['copilot-vscode'];
  const copilotDeepseek = buckets['copilot-deepseek'];

  return {
    capturedAt,
    providers: {
      claude: summarizeBucket(buckets.claude),
      agy: summarizeBucket(buckets.agy),
      codex: summarizeBucket(buckets.codex),
      copilot: {
        ...summarizeBucket([...copilotCli, ...copilotVscode, ...copilotDeepseek]),
        parts: {
          cli: summarizeBucket(copilotCli),
          vscode: summarizeBucket(copilotVscode),
          deepseek: summarizeBucket(copilotDeepseek),
        },
      },
    },
  };
}
