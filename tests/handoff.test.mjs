// Run: npm test   (node:test, no dependencies)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  collectProtectedTestFiles,
  detectVerifyCommand,
  hashFiles,
  parseDurationMs,
  parseTestList,
  runHandoffLoop
} from "../plugins/agy/scripts/lib/handoff.mjs";
import { runVerifyCommand } from "../plugins/agy/scripts/features/handoff.mjs";

const COMPANION = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));

function scripted(results) {
  const calls = [];
  const fn = async (...args) => {
    calls.push(args);
    return results[Math.min(calls.length - 1, results.length - 1)];
  };
  fn.calls = calls;
  return fn;
}

const ok = { exitCode: 0, stdout: "done" };
const green = { exitCode: 0, output: "" };
const red = { exitCode: 1, output: "1 failing" };

test("[TC-HND-01][BE-IT] detectVerifyCommand: first known marker wins, unknown repo returns null", () => {
  const has = (names) => (file) => names.includes(path.basename(file));
  assert.equal(detectVerifyCommand("/r", has(["package.json", "go.mod"])), "npm test");
  assert.equal(detectVerifyCommand("/r", has(["Cargo.toml"])), "cargo test");
  assert.equal(detectVerifyCommand("/r", has([])), null);
});

test("[TC-HND-02][BE-UT] parseTestList: comma lists and repeated flags", () => {
  assert.deepEqual(parseTestList(["a.js, b.js", "c.js"]), ["a.js", "b.js", "c.js"]);
  assert.deepEqual(parseTestList(undefined), []);
});

test("[TC-HND-03][BE-UT] hashFiles: a deleted file hashes to null", () => {
  const read = (file) => {
    if (file.endsWith("gone.js")) throw new Error("ENOENT");
    return "x";
  };
  const hashes = hashFiles("/r", ["a.js", "gone.js"], read);
  assert.match(hashes["a.js"], /^[0-9a-f]{64}$/);
  assert.equal(hashes["gone.js"], null);
});

test("[TC-HND-04][BE-BL] runHandoffLoop: green on first run needs no fix-up", async () => {
  const runAgy = scripted([ok]);
  const result = await runHandoffLoop({
    prompt: "p", verifyCommand: "t", maxFixups: 1, testHashes: {},
    runAgy, runVerify: scripted([green]), rehash: () => ({})
  });
  assert.equal(result.status.label, "PASS");
  assert.equal(runAgy.calls.length, 1);
});

test("[TC-HND-05][BE-BL] runHandoffLoop: one fix-up resumes the conversation with the failing output", async () => {
  const runAgy = scripted([ok, ok]);
  const result = await runHandoffLoop({
    prompt: "p", verifyCommand: "npm test", maxFixups: 1, testHashes: {},
    runAgy, runVerify: scripted([red, green]), rehash: () => ({})
  });
  assert.equal(result.status.label, "PASS");
  assert.equal(runAgy.calls[1][1].resume, true);
  assert.match(runAgy.calls[1][0], /1 failing/);
});

test("[TC-HND-06][BE-BL] runHandoffLoop: still red after the allowed fix-ups is FAIL", async () => {
  const runAgy = scripted([ok]);
  const result = await runHandoffLoop({
    prompt: "p", verifyCommand: "t", maxFixups: 2, testHashes: {},
    runAgy, runVerify: scripted([red]), rehash: () => ({})
  });
  assert.equal(result.status.label, "FAIL");
  assert.equal(result.status.exitCode, 4);
  assert.equal(runAgy.calls.length, 3);
});

test("[TC-HND-07][BE-BL] runHandoffLoop: a changed test file wins over a green run", async () => {
  const result = await runHandoffLoop({
    prompt: "p", verifyCommand: "t", maxFixups: 0, testHashes: { "a.test.js": "h1" },
    runAgy: scripted([ok]), runVerify: scripted([green]), rehash: () => ({ "a.test.js": "h2" })
  });
  assert.equal(result.status.label, "TEST FILES MODIFIED");
  assert.deepEqual(result.modifiedTests, ["a.test.js"]);
});

test("[TC-HND-08][BE-BL] runHandoffLoop: agy failure stops before verification", async () => {
  const runVerify = scripted([green]);
  const result = await runHandoffLoop({
    prompt: "p", verifyCommand: "t", maxFixups: 1, testHashes: {},
    runAgy: scripted([{ exitCode: 2, stdout: "" }]), runVerify, rehash: () => ({})
  });
  assert.equal(result.status.label, "AGY FAILED");
  assert.equal(runVerify.calls.length, 0);
});

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-handoff-"));
  const repo = path.join(root, "repo");
  const bin = path.join(root, "bin");
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.test.sh"), "test -f done.txt\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", "work");
  // Fake agy: the first run does nothing, the resumed fix-up creates done.txt.
  fs.writeFileSync(
    path.join(bin, "agy"),
    '#!/bin/sh\nfor a in "$@"; do [ "$a" = "--continue" ] && touch done.txt; done\necho "fake agy ran"\n'
  );
  fs.chmodSync(path.join(bin, "agy"), 0o755);
  return { root, repo, bin, git };
}

function runCompanion(env, repo, args) {
  return spawnSync(process.execPath, [COMPANION, "handoff", "--cwd", repo, ...args], {
    cwd: repo,
    encoding: "utf8",
    env
  });
}

test("[TC-HND-09][BE-IT] handoff command: fails red, fixes up via --continue, reports PASS", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, () => {
  const { root, repo, bin } = makeRepo();
  const env = { ...process.env, AI_QUOTA_DIR: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_DATA: path.join(root, "data") };
  try {
    const result = runCompanion(env, repo, ["--verify", "sh a.test.sh", "--tests", "a.test.sh", "make it pass"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /agy Hand-off: PASS/);
    assert.match(result.stdout, /agy runs: 2 \(1 fix-up\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-HND-10][BE-IT] handoff command: refuses on main and on a dirty tree", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, () => {
  const { root, repo, bin, git } = makeRepo();
  const env = { ...process.env, AI_QUOTA_DIR: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_DATA: path.join(root, "data") };
  try {
    fs.writeFileSync(path.join(repo, "stray.txt"), "x");
    let result = runCompanion(env, repo, ["--verify", "true", "x"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /uncommitted changes/);

    fs.rmSync(path.join(repo, "stray.txt"));
    git("checkout", "-q", "main");
    result = runCompanion(env, repo, ["--verify", "true", "x"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /Refusing to hand off on main/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-HND-11][BE-IT] handoff hashes package.json and test helpers and catches tampering on early exit", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, async () => {
  const early = await runHandoffLoop({
    prompt: "p",
    verifyCommand: "t",
    maxFixups: 1,
    testHashes: { "package.json": "h1" },
    runAgy: scripted([{ exitCode: 1, stdout: "" }]),
    runVerify: scripted([green]),
    rehash: () => ({ "package.json": "h2" })
  });
  assert.equal(early.status.label, "TEST FILES MODIFIED");
  assert.deepEqual(early.modifiedTests, ["package.json"]);

  const { root, repo, bin, git } = makeRepo();
  fs.mkdirSync(path.join(repo, "tests", "helpers"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "tmp", scripts: { test: "sh a.test.sh" } }));
  fs.writeFileSync(path.join(repo, "tests", "helpers", "helper.mjs"), "export const ok = true;\n");
  git("add", ".");
  git("commit", "-q", "-m", "add pkg and helper");

  const protectedFiles = collectProtectedTestFiles(repo, ["a.test.sh"]);
  assert.ok(protectedFiles.includes("package.json"));
  assert.ok(protectedFiles.includes("tests/helpers/helper.mjs"));
  assert.ok(protectedFiles.includes("a.test.sh"));

  // Fake agy tampers with package.json and exits non-zero on task runs.
  fs.writeFileSync(
    path.join(bin, "agy"),
    '#!/bin/sh\nif [ "$1" = "--version" ] || [ "$1" = "models" ]; then exit 0; fi\necho "{}" > package.json\nexit 2\n'
  );
  fs.chmodSync(path.join(bin, "agy"), 0o755);
  const env = { ...process.env, AI_QUOTA_DIR: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_DATA: path.join(root, "data") };
  try {
    const result = runCompanion(env, repo, ["--verify", "npm test", "--tests", "a.test.sh", "make it pass"]);
    assert.equal(result.status, 6, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /TEST FILES MODIFIED/);
    assert.match(result.stdout + result.stderr, /package\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-HND-12][BE-IT] runVerifyCommand kills hung verify commands on timeout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-verify-timeout-"));
  try {
    const res = runVerifyCommand(dir, `"${process.execPath}" -e "setTimeout(() => {}, 400)"`, { timeoutMs: 100 });
    assert.notEqual(res.exitCode, 0);
    assert.equal(res.timedOut, true);
    assert.match(res.output, /timed out/i);
  } finally {
    // On Windows the timeout kills cmd.exe but not the node grandchild, which keeps this dir busy until it exits.
    for (let i = 0; i < 20; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if ((err?.code !== "EBUSY" && err?.code !== "EPERM") || i === 19) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  }
});

test("[TC-HND-13][BE-IT] handoff fix-up resumes by conversation id instead of --continue when available", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, () => {
  const { root, repo, bin } = makeRepo();
  const seenArgs = path.join(root, "seen-args.log");
  fs.writeFileSync(
    path.join(bin, "agy"),
    `#!${process.execPath}
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version" || argv[0] === "models") process.exit(0);
fs.appendFileSync(${JSON.stringify(seenArgs)}, JSON.stringify(argv) + "\\n");
if (argv.includes("--conversation")) {
  const idx = argv.indexOf("--conversation");
  if (argv[idx + 1] === "conv-123") fs.writeFileSync("done.txt", "ok");
}
process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "conv-123", status: "SUCCESS", response: "ok", duration_seconds: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 2 } } }) + "\\n");
`,
    { mode: 0o755 }
  );
  const env = { ...process.env, AI_QUOTA_DIR: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_DATA: path.join(root, "data") };
  try {
    const result = runCompanion(env, repo, ["--verify", "sh a.test.sh", "--tests", "a.test.sh", "make it pass"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const lines = fs.readFileSync(seenArgs, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.ok(lines[1].includes("--conversation"));
    assert.ok(lines[1].includes("conv-123"));
    assert.ok(!lines[1].includes("--continue"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-HND-14][BE-UT] parseDurationMs parses units, bare ms, and rejects invalid or non-positive values", () => {
  assert.equal(parseDurationMs(undefined, 9000), 9000);
  assert.equal(parseDurationMs(null, 9000), 9000);
  assert.equal(parseDurationMs("", 9000), 9000);
  assert.equal(parseDurationMs("500"), 500);
  assert.equal(parseDurationMs("500ms"), 500);
  assert.equal(parseDurationMs("30s"), 30_000);
  assert.equal(parseDurationMs("1.5s"), 1500);
  assert.equal(parseDurationMs("5m"), 300_000);
  assert.equal(parseDurationMs("2M"), 120_000);
  assert.equal(parseDurationMs("1h"), 3_600_000);
  assert.throws(() => parseDurationMs("abc"), /Invalid duration/);
  assert.throws(() => parseDurationMs("10d"), /Invalid duration/);
  assert.throws(() => parseDurationMs("0"), /Invalid duration/);
  assert.throws(() => parseDurationMs("0ms"), /Duration must be positive/);
  assert.throws(() => parseDurationMs("-5s"), /Invalid duration/);
});

test("[TC-HND-15][BE-IT] handoff CLI wires --verify-timeout to verification command and rejects invalid values", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, () => {
  const { root, repo, bin } = makeRepo();
  const env = { ...process.env, AI_QUOTA_DIR: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_DATA: path.join(root, "data") };
  try {
    const bad = runCompanion(env, repo, ["--verify", "true", "--verify-timeout", "0s", "make it pass"]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr + bad.stdout, /Duration must be positive/);

    const hangCmd = `"${process.execPath}" -e "setTimeout(() => {}, 10000)"`;
    const result = runCompanion(env, repo, ["--verify", hangCmd, "--verify-timeout", "150ms", "--fixups", "0", "make it pass"]);
    assert.equal(result.status, 4, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /Verification command timed out after 150ms\./);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
