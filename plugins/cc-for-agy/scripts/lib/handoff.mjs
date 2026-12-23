import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const VERIFY_MARKERS = [
  ["package.json", "npm test"],
  ["pyproject.toml", "pytest"],
  ["go.mod", "go test ./..."],
  ["Cargo.toml", "cargo test"]
];

export const HANDOFF_STATUS = {
  PASS: { label: "PASS", exitCode: 0 },
  FAIL: { label: "FAIL", exitCode: 4 },
  CLAUDE_FAILED: { label: "CLAUDE FAILED", exitCode: 5 },
  TEST_FILES_MODIFIED: { label: "TEST FILES MODIFIED", exitCode: 6 }
};

export function detectVerifyCommand(root, exists = fs.existsSync) {
  for (const [marker, command] of VERIFY_MARKERS) {
    if (exists(path.join(root, marker))) return command;
  }
  return null;
}

export function parseTestList(value) {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  return items
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

const PROTECTED_ROOT_FILES = [
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "pyproject.toml",
  "setup.cfg",
  "tox.ini",
  "go.mod",
  "Cargo.toml",
  "Makefile",
  "playwright.config.mjs",
  "playwright.config.js",
  "playwright.config.ts",
  "vitest.config.mjs",
  "vitest.config.js",
  "vitest.config.ts",
  "jest.config.mjs",
  "jest.config.js",
  "jest.config.ts",
  ".mocharc.json",
  ".mocharc.js",
  ".mocharc.cjs"
];

const TEST_DIRS = ["tests", "test", "__tests__", "spec"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".tmp", "__pycache__", ".venv", "venv"]);

export function collectProtectedTestFiles(root, explicitTestFiles = []) {
  const seen = new Set();
  const add = (relPath) => {
    const normalized = String(relPath).replace(/\\/g, "/").replace(/^\.\//, "");
    if (normalized) seen.add(normalized);
  };

  for (const file of explicitTestFiles) add(file);

  for (const name of PROTECTED_ROOT_FILES) {
    try {
      if (fs.statSync(path.join(root, name)).isFile()) add(name);
    } catch {
      // not present
    }
  }

  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        add(path.relative(root, full));
      }
    }
  };

  for (const testDir of TEST_DIRS) {
    walk(path.join(root, testDir));
  }

  return [...seen].sort();
}

export const DEFAULT_VERIFY_TIMEOUT_MS = 5 * 60 * 1000;

export function parseDurationMs(value, fallbackMs = DEFAULT_VERIFY_TIMEOUT_MS) {
  if (value === undefined || value === null || value === "") return fallbackMs;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    const ms = Number(raw);
    if (ms > 0) return ms;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/i.exec(raw);
  if (!match) {
    throw new Error(`Invalid duration "${value}". Use e.g. 500ms, 30s, 5m, or milliseconds.`);
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mult = unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "m" ? 60_000 : 3_600_000;
  const ms = Math.round(amount * mult);
  if (ms <= 0) throw new Error(`Duration must be positive: "${value}".`);
  return ms;
}

function formatDuration(ms) {
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

export function hashFiles(root, files, read = fs.readFileSync) {
  const hashes = {};
  for (const file of files) {
    try {
      hashes[file] = crypto.createHash("sha256").update(read(path.resolve(root, file))).digest("hex");
    } catch {
      hashes[file] = null;
    }
  }
  return hashes;
}

export function changedFiles(before, after) {
  return Object.keys(before).filter((file) => before[file] !== after[file]);
}

export function tailText(text, maxChars = 6000) {
  const value = String(text ?? "");
  return value.length <= maxChars ? value : value.slice(-maxChars);
}

export function buildFixupPrompt(verifyCommand, verifyOutput) {
  return [
    `The verification command \`${verifyCommand}\` still fails. Its output (last part):`,
    "",
    "```",
    tailText(verifyOutput),
    "```",
    "",
    "Fix the implementation so it passes. Do not modify the test files, do not add dependencies, do not commit.",
    "Reply with at most 10 lines: what you changed and why."
  ].join("\n");
}

export async function runHandoffLoop({
  prompt,
  verifyCommand,
  maxFixups,
  testHashes,
  runClaude,
  runVerify,
  rehash,
  onProgress
}) {
  const rounds = [];
  const usages = [];
  const checkModified = () => (rehash ? changedFiles(testHashes, rehash()) : []);

  let claudeResult = await runClaude(prompt, { persist: true, resume: null });
  rounds.push({ kind: "initial", claudeExitCode: claudeResult.exitCode });
  if (claudeResult.usage) usages.push(claudeResult.usage);

  if (claudeResult.exitCode !== 0) {
    const modifiedTests = checkModified();
    const status = modifiedTests.length > 0 ? HANDOFF_STATUS.TEST_FILES_MODIFIED : HANDOFF_STATUS.CLAUDE_FAILED;
    return { status, rounds, usages, claudeResult, verify: null, modifiedTests };
  }

  let verify = await runVerify(verifyCommand);
  rounds.at(-1).verifyExitCode = verify.exitCode;
  let sessionId = claudeResult.sessionId ?? null;

  for (let fixup = 1; verify.exitCode !== 0 && fixup <= maxFixups; fixup += 1) {
    onProgress?.(`Verification failed; fix-up ${fixup}/${maxFixups}.`);
    claudeResult = await runClaude(buildFixupPrompt(verifyCommand, verify.output), {
      persist: true,
      resume: sessionId
    });
    if (claudeResult.sessionId) sessionId = claudeResult.sessionId;
    rounds.push({ kind: "fixup", claudeExitCode: claudeResult.exitCode });
    if (claudeResult.usage) usages.push(claudeResult.usage);

    if (claudeResult.exitCode !== 0) {
      const modifiedTests = checkModified();
      const status = modifiedTests.length > 0 ? HANDOFF_STATUS.TEST_FILES_MODIFIED : HANDOFF_STATUS.CLAUDE_FAILED;
      return { status, rounds, usages, claudeResult, verify, modifiedTests };
    }
    verify = await runVerify(verifyCommand);
    rounds.at(-1).verifyExitCode = verify.exitCode;
  }

  const modifiedTests = checkModified();
  const status =
    modifiedTests.length > 0
      ? HANDOFF_STATUS.TEST_FILES_MODIFIED
      : verify.exitCode === 0
        ? HANDOFF_STATUS.PASS
        : HANDOFF_STATUS.FAIL;
  return { status, rounds, usages, claudeResult, verify, modifiedTests };
}

export function renderHandoffReport(result, meta) {
  const lines = [
    `# Claude Hand-off: ${result.status.label}`,
    "",
    `Verify: \`${meta.verifyCommand}\` (exit ${result.verify?.exitCode ?? "not run"})`,
    `Claude runs: ${result.rounds.length} (${result.rounds.length - 1} fix-up)`
  ];
  if (result.claudeResult?.timedOut) {
    const limit = formatDuration(result.claudeResult.timeoutMs);
    lines.push(`Timed out: a Claude run was stopped at the ${limit} per-run limit. Raise it with --print-timeout <duration>.`);
  }
  if (meta.testFiles.length === 0) {
    lines.push("Warning: no --tests given, so test-file tampering was not checked.");
  }
  if (result.modifiedTests.length > 0) {
    lines.push(`Modified or deleted test files: ${result.modifiedTests.join(", ")}`);
  }
  if (meta.diffStat) {
    lines.push("", "Changes:", meta.diffStat.trimEnd());
  }
  const summary = String(result.claudeResult?.text ?? "").trim().split("\n").slice(-10).join("\n");
  if (summary) {
    lines.push("", "Claude said (last lines):", summary);
  }
  if (result.verify && result.verify.exitCode !== 0) {
    lines.push("", "Verification output (last lines):", tailText(result.verify.output, 1500).trimEnd());
  }
  return `${lines.join("\n")}\n`;
}
