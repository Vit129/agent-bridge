#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../../plugins/agy/scripts/lib/args.mjs";
import { collectPrFeedback, PrFeedbackError } from "./pr-feedback.mjs";
import { collectProcStats, formatProcStatsTable } from "./proc-stats.mjs";
import { collectQuota, formatQuotaTable } from "./quota.mjs";

function printUsage(stdout = process.stdout) {
  stdout.write(
    [
      "Usage:",
      "  agent-bridge pr-feedback [--cwd <worktree>] [--json]",
      "  agent-bridge quota [--json] [--refresh]",
      "  agent-bridge proc-stats --pid <pid> [--pid <pid> ...] [--json]",
      "",
      "Commands:",
      "  pr-feedback    Collect failed CI checks and unresolved PR review threads",
      "  quota          Read per-provider quota and routing status from the shared cache",
      "  proc-stats     Aggregate CPU% and RSS memory for one or more root PIDs",
      "",
      "Exit codes:",
      "  0  Success (even when nothing needs fixing or quota cache is empty)",
      "  1  Invalid arguments or error",
      "  2  No open PR for the current branch (pr-feedback)",
      "  3  gh CLI missing or unauthenticated (pr-feedback)"
    ].join("\n") + "\n"
  );
}

async function runQuotaCommand(rest, deps, stdout, stderr) {
  const { options, positionals } = parseArgs(rest, {
    booleanOptions: ["json", "refresh", "help"],
    aliasMap: { h: "help" }
  });

  if (options.help) {
    printUsage(stdout);
    return 0;
  }

  if (positionals.length > 0) {
    stderr.write(`Unexpected argument: ${positionals[0]}\n`);
    return 1;
  }

  const snapshot = await collectQuota({
    env: deps.env ?? process.env,
    now: deps.now ?? Date.now,
    refresh: Boolean(options.refresh),
    probe: deps.probe,
    stderr
  });

  if (options.json) {
    stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  } else {
    stdout.write(`${formatQuotaTable(snapshot, { now: deps.now ?? Date.now })}\n`);
  }
  return 0;
}

function runProcStatsCommand(rest, deps, stdout, stderr) {
  let parsed;
  try {
    parsed = parseArgs(rest, {
      valueOptions: ["pid"],
      booleanOptions: ["json", "help"],
      repeatableOptions: ["pid"],
      aliasMap: { p: "pid", h: "help" }
    });
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const { options, positionals } = parsed;
  if (options.help) {
    printUsage(stdout);
    return 0;
  }

  if (positionals.length > 0) {
    stderr.write(`Unexpected argument: ${positionals[0]}\n`);
    return 1;
  }

  const rawPids = options.pid ?? [];
  if (rawPids.length === 0) {
    stderr.write("Missing required --pid <pid>\n");
    return 1;
  }

  const pids = [];
  const seen = new Set();
  for (const raw of rawPids) {
    const trimmed = String(raw).trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      stderr.write(`Invalid --pid value: ${raw}\n`);
      return 1;
    }
    const pid = Number.parseInt(trimmed, 10);
    if (!seen.has(pid)) {
      seen.add(pid);
      pids.push(pid);
    }
  }

  const snapshot = collectProcStats({
    pids,
    run: deps.run,
    now: deps.now ?? Date.now
  });

  if (options.json) {
    stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  } else {
    stdout.write(`${formatProcStatsTable(snapshot)}\n`);
  }
  return 0;
}

export function runCli(argv = process.argv.slice(2), deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const [subcommand, ...rest] = argv;

  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    printUsage(stdout);
    return 0;
  }

  if (subcommand === "quota") {
    return runQuotaCommand(rest, deps, stdout, stderr);
  }

  if (subcommand === "proc-stats") {
    return runProcStatsCommand(rest, deps, stdout, stderr);
  }

  if (subcommand !== "pr-feedback") {
    stderr.write(`Unknown command: ${subcommand}\nRun 'agent-bridge --help' for usage.\n`);
    return 1;
  }

  const { options, positionals } = parseArgs(rest, {
    valueOptions: ["cwd"],
    booleanOptions: ["json", "help"],
    aliasMap: { C: "cwd", h: "help" }
  });

  if (options.help) {
    printUsage(stdout);
    return 0;
  }

  if (positionals.length > 0) {
    stderr.write(`Unexpected argument: ${positionals[0]}\n`);
    return 1;
  }

  const result = collectPrFeedback({
    cwd: options.cwd ?? process.cwd(),
    run: deps.run
  });

  if (options.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    stdout.write(`${result.prompt}\n`);
  }
  return 0;
}

let isMain = false;
if (process.argv[1]) {
  try {
    isMain = fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isMain = false;
  }
}
if (isMain) {
  Promise.resolve()
    .then(() => runCli(process.argv.slice(2)))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const code = error instanceof PrFeedbackError ? error.exitCode : 1;
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exitCode = code;
    });
}
