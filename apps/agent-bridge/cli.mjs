#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../../plugins/agy/scripts/lib/args.mjs";
import { collectPrFeedback, PrFeedbackError } from "./pr-feedback.mjs";

function printUsage() {
  console.log(
    [
      "Usage:",
      "  agent-bridge pr-feedback [--cwd <worktree>] [--json]",
      "",
      "Commands:",
      "  pr-feedback    Collect failed CI checks and unresolved PR review threads",
      "",
      "Exit codes:",
      "  0  Success (even when nothing needs fixing)",
      "  1  Invalid arguments or non-Git directory",
      "  2  No open PR for the current branch",
      "  3  gh CLI missing or unauthenticated"
    ].join("\n")
  );
}

export function runCli(argv = process.argv.slice(2), deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const [subcommand, ...rest] = argv;

  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    printUsage();
    return 0;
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
    printUsage();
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
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (error) {
    const code = error instanceof PrFeedbackError ? error.exitCode : 1;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = code;
  }
}
