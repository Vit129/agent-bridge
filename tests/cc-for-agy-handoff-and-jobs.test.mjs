import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  changedFiles,
  collectProtectedTestFiles,
  DEFAULT_VERIFY_TIMEOUT_MS,
  detectVerifyCommand,
  HANDOFF_STATUS,
  hashFiles,
  parseDurationMs,
  parseTestList,
  runHandoffLoop
} from "../plugins/cc-for-agy/scripts/lib/handoff.mjs";
import { runVerifyCommand } from "../plugins/cc-for-agy/scripts/claude-companion.mjs";
import { appendUsageLog, formatUsage, listJobs, readJobFile, resolveJobLogFile, resolveStateDir, sumUsage, upsertJob, writeJobFile } from "../plugins/cc-for-agy/scripts/lib/state.mjs";

const COMPANION = path.resolve("plugins/cc-for-agy/scripts/claude-companion.mjs");

function makeTempGitRepo(branch = "feat/test") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-agy-repo-"));
  execFileSync("git", ["init", "-b", branch], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "tmp", scripts: { test: "echo ok" } }));
  execFileSync("git", ["add", "package.json"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

test("[TC-CFA-06][BE-UT] handoff helpers detect verify commands, parse test lists, and detect hash changes", () => {
  assert.equal(detectVerifyCommand("/repo", (p) => p.endsWith("package.json")), "npm test");
  assert.equal(detectVerifyCommand("/repo", (p) => p.endsWith("pyproject.toml")), "pytest");
  assert.equal(detectVerifyCommand("/repo", () => false), null);
  assert.deepEqual(parseTestList(["a.test.mjs, b.test.mjs", "c.test.mjs"]), ["a.test.mjs", "b.test.mjs", "c.test.mjs"]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-hash-"));
  try {
    fs.writeFileSync(path.join(tmp, "a.test.mjs"), "v1");
    const before = hashFiles(tmp, ["a.test.mjs", "missing.test.mjs"]);
    fs.writeFileSync(path.join(tmp, "a.test.mjs"), "v2");
    const after = hashFiles(tmp, ["a.test.mjs", "missing.test.mjs"]);
    assert.deepEqual(changedFiles(before, after), ["a.test.mjs"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("[TC-CFA-07][BE-BL] runHandoffLoop handles PASS, fixup resume->PASS, FAIL, TEST_FILES_MODIFIED, and CLAUDE_FAILED", async () => {
  const baseHashes = { "a.test.mjs": "h1" };

  // 1. PASS on first try
  const passRes = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 1,
    testHashes: baseHashes,
    runClaude: async () => ({ exitCode: 0, sessionId: "s1", text: "done", usage: { tokens: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 15 } } }),
    runVerify: async () => ({ exitCode: 0, output: "ok" }),
    rehash: () => baseHashes
  });
  assert.equal(passRes.status, HANDOFF_STATUS.PASS);
  assert.equal(passRes.rounds.length, 1);

  // 2. Fixup resumes sessionId and passes
  let calls = 0;
  let resumedWith = null;
  const fixupRes = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 1,
    testHashes: baseHashes,
    runClaude: async (_p, opts) => {
      calls += 1;
      resumedWith = opts.resume;
      return { exitCode: 0, sessionId: "s-fix", text: "fixed" };
    },
    runVerify: async () => ({ exitCode: calls === 1 ? 1 : 0, output: calls === 1 ? "fail" : "ok" }),
    rehash: () => baseHashes
  });
  assert.equal(fixupRes.status, HANDOFF_STATUS.PASS);
  assert.equal(resumedWith, "s-fix");
  assert.equal(fixupRes.rounds.length, 2);

  // 3. Still red -> FAIL
  const failRes = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 0,
    testHashes: baseHashes,
    runClaude: async () => ({ exitCode: 0, sessionId: "s2", text: "tried" }),
    runVerify: async () => ({ exitCode: 1, output: "still failing" }),
    rehash: () => baseHashes
  });
  assert.equal(failRes.status, HANDOFF_STATUS.FAIL);

  // 4. Test file tampered -> TEST_FILES_MODIFIED
  const tamperRes = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 0,
    testHashes: baseHashes,
    runClaude: async () => ({ exitCode: 0, sessionId: "s3", text: "edited test" }),
    runVerify: async () => ({ exitCode: 0, output: "ok" }),
    rehash: () => ({ "a.test.mjs": "h2" })
  });
  assert.equal(tamperRes.status, HANDOFF_STATUS.TEST_FILES_MODIFIED);

  // 5. Claude failed -> CLAUDE_FAILED
  const claudeFailRes = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 1,
    testHashes: baseHashes,
    runClaude: async () => ({ exitCode: 1, text: "error" }),
    runVerify: async () => ({ exitCode: 0, output: "ok" }),
    rehash: () => baseHashes
  });
  assert.equal(claudeFailRes.status, HANDOFF_STATUS.CLAUDE_FAILED);
});

test("[TC-CFA-08][BE-IT] state.mjs manages jobs, dead-PID detection, usage.jsonl, sumUsage, and formatUsage", () => {
  const repo = makeTempGitRepo();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-data-"));
  const env = { PLUGIN_DATA: dataDir };

  try {
    upsertJob(repo, { id: "job-1", kind: "ask", status: "running", pid: 999999 }, env);
    const jobs = listJobs(repo, env);
    assert.equal(jobs[0].status, "failed"); // dead PID marked failed

    const u1 = { model: "sonnet", durationSeconds: 1.5, numTurns: 1, tokens: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 120 } };
    const u2 = { model: "sonnet", durationSeconds: 2.0, numTurns: 2, tokens: { input_tokens: 50, output_tokens: 10, cache_read_tokens: 10, cache_creation_tokens: 0, total_tokens: 70 } };
    appendUsageLog(repo, u1, env);
    const usageFile = path.join(resolveStateDir(repo, env), "usage.jsonl");
    assert.ok(fs.existsSync(usageFile));

    const summed = sumUsage([u1, u2]);
    assert.equal(summed.calls, 2);
    assert.equal(summed.tokens.total_tokens, 190);
    assert.ok(formatUsage(summed).includes("2 claude calls"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("[TC-CFA-10][BE-IT][Edge] state.mjs pruning to 50 jobs never drops a queued job", () => {
  const repo = makeTempGitRepo();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-data-"));
  const env = { PLUGIN_DATA: dataDir };
  try {
    upsertJob(repo, { id: "job-active", status: "queued", updatedAt: "2026-01-01T00:00:00Z" }, env);
    for (let i = 0; i < 55; i += 1) upsertJob(repo, { id: `job-${i}`, status: "completed" }, env);
    const jobs = listJobs(repo, env);
    assert.equal(jobs.length, 50);
    assert.ok(jobs.some((job) => job.id === "job-active"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("[TC-CFA-09][BE-IT] CLI integration: transfer, handoff guards, and status --json", () => {
  const mainRepo = makeTempGitRepo("main");
  const featRepo = makeTempGitRepo("feat/work");

  try {
    // transfer writes .tmp/claude-transfer-*.md
    const tr = spawnSync(process.execPath, [COMPANION, "transfer", "--cwd", featRepo, "--notes", "Continue auth fix", "--json"], {
      encoding: "utf8"
    });
    assert.equal(tr.status, 0);
    const trOut = JSON.parse(tr.stdout);
    assert.ok(fs.existsSync(trOut.file));
    assert.ok(fs.readFileSync(trOut.file, "utf8").includes("Continue auth fix"));

    // handoff refuses main branch
    const onMain = spawnSync(process.execPath, [COMPANION, "handoff", "--cwd", mainRepo, "fix bug"], { encoding: "utf8" });
    assert.notEqual(onMain.status, 0);
    assert.ok(onMain.stderr.includes("protected branch"));

    // handoff refuses dirty tree
    fs.writeFileSync(path.join(featRepo, "dirty.txt"), "x");
    const dirty = spawnSync(process.execPath, [COMPANION, "handoff", "--cwd", featRepo, "fix bug"], { encoding: "utf8" });
    assert.notEqual(dirty.status, 0);
    assert.ok(dirty.stderr.includes("dirty working tree"));

    // status --json returns quota & jobs
    const st = spawnSync(process.execPath, [COMPANION, "status", "--cwd", featRepo, "--json"], { encoding: "utf8" });
    assert.equal(st.status, 0);
    const stOut = JSON.parse(st.stdout);
    assert.ok(stOut.quota);
    assert.ok(Array.isArray(stOut.jobs));
  } finally {
    fs.rmSync(mainRepo, { recursive: true, force: true });
    fs.rmSync(featRepo, { recursive: true, force: true });
  }
});

test("[TC-CFA-11][BE-IT] task-worker records failure to job file and log on error instead of leaving job running", () => {
  const repo = makeTempGitRepo("feat/worker-err");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-worker-err-"));
  const env = { ...process.env, PLUGIN_DATA: dataDir };
  try {
    const jobId = "ask-test-fail";
    const logFile = resolveJobLogFile(repo, jobId, env);
    writeJobFile(repo, jobId, {
      id: jobId,
      kind: "unknown-kind",
      workspaceRoot: repo,
      status: "queued",
      phase: "queued",
      pid: null,
      logFile,
      request: { prompt: "hi" }
    }, env);
    upsertJob(repo, { id: jobId, kind: "unknown-kind", workspaceRoot: repo, status: "queued", phase: "queued", pid: null, logFile }, env);

    const res = spawnSync(process.execPath, [COMPANION, "task-worker", "--job-id", jobId, "--cwd", repo], {
      encoding: "utf8",
      env
    });
    assert.notEqual(res.status, 0);

    const jobFile = readJobFile(repo, jobId, env);
    assert.equal(jobFile.status, "failed");
    assert.match(jobFile.rendered, /Unknown job kind/);
    assert.ok(fs.existsSync(logFile), "worker failure must be written to logFile");
    assert.match(fs.readFileSync(logFile, "utf8"), /Unknown job kind/);
    const jobs = listJobs(repo, env);
    assert.equal(jobs[0].status, "failed");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("[TC-CFA-12][BE-IT] a job cancelled while queued is not run by its worker", () => {
  const repo = makeTempGitRepo("feat/cancel-queued");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-cancel-queued-"));
  const env = { ...process.env, PLUGIN_DATA: dataDir };
  try {
    const jobId = "ask-cancel-queued";
    const record = { id: jobId, kind: "unknown-kind", workspaceRoot: repo, status: "queued", phase: "queued", pid: null,
      logFile: resolveJobLogFile(repo, jobId, env), request: { prompt: "must not run" } };
    writeJobFile(repo, jobId, record, env);
    upsertJob(repo, record, env);

    const cancel = spawnSync(process.execPath, [COMPANION, "cancel", jobId, "--cwd", repo], { encoding: "utf8", env });
    assert.equal(cancel.status, 0, cancel.stderr);
    const worker = spawnSync(process.execPath, [COMPANION, "task-worker", "--job-id", jobId, "--cwd", repo], { encoding: "utf8", env });
    assert.equal(worker.status, 0, worker.stderr);

    assert.equal(readJobFile(repo, jobId, env).status, "cancelled");
    assert.equal(listJobs(repo, env).find((j) => j.id === jobId).status, "cancelled");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("[TC-CFA-13][BE-BL] cc-for-agy handoff hashes package.json and test helpers and checks tampering on early exit", async () => {
  const early = await runHandoffLoop({
    prompt: "do it",
    verifyCommand: "npm test",
    maxFixups: 1,
    testHashes: { "package.json": "h1" },
    runClaude: async () => ({ exitCode: 1, sessionId: "s1", text: "" }),
    runVerify: async () => ({ exitCode: 0, output: "ok" }),
    rehash: () => ({ "package.json": "h2" })
  });
  assert.equal(early.status, HANDOFF_STATUS.TEST_FILES_MODIFIED);
  assert.deepEqual(early.modifiedTests, ["package.json"]);

  const repo = makeTempGitRepo("feat/tamper");
  try {
    fs.mkdirSync(path.join(repo, "tests", "helpers"), { recursive: true });
    fs.writeFileSync(path.join(repo, "tests", "helpers", "util.mjs"), "export {};\n");
    const files = collectProtectedTestFiles(repo, []);
    assert.ok(files.includes("package.json"));
    assert.ok(files.includes("tests/helpers/util.mjs"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("[TC-CFA-14][BE-IT] cc-for-agy runVerifyCommand surfaces timeout and non-timeout spawn errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-verify-"));
  try {
    const timedOut = runVerifyCommand(dir, `"${process.execPath}" -e "setTimeout(() => {}, 400)"`, { timeoutMs: 100 });
    assert.equal(timedOut.exitCode, 124);
    assert.equal(timedOut.timedOut, true);
    assert.match(timedOut.output, /timed out after 100ms/i);

    const missingCwd = runVerifyCommand(path.join(dir, "missing-subdir"), "echo ok", { timeoutMs: 5000 });
    assert.notEqual(missingCwd.exitCode, 0);
    assert.equal(missingCwd.timedOut, false);
    assert.match(missingCwd.output, /ENOENT/);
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

test("[TC-CFA-15][BE-UT] cc-for-agy parseDurationMs parses units and rejects invalid or non-positive values", () => {
  assert.equal(parseDurationMs(undefined, 1234), 1234);
  assert.equal(parseDurationMs("500ms"), 500);
  assert.equal(parseDurationMs("30s"), 30_000);
  assert.equal(parseDurationMs("5m"), 300_000);
  assert.equal(parseDurationMs("1h"), 3_600_000);
  assert.equal(parseDurationMs("250"), 250);
  assert.throws(() => parseDurationMs("abc"), /Invalid duration/);
  assert.throws(() => parseDurationMs("0"), /Invalid duration/);
  assert.throws(() => parseDurationMs("0ms"), /Duration must be positive/);
  assert.throws(() => parseDurationMs("-5s"), /Invalid duration/);
});

test("[TC-CFA-16][BE-IT] cc-for-agy handoff wires --verify-timeout through CLI and rejects invalid values", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, () => {
  const repo = makeTempGitRepo("feat/verify-timeout");
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "cc-stub-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-data-"));
  const stub = path.join(bin, "claude");
  fs.writeFileSync(
    stub,
    `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ result: "done", is_error: false, session_id: "s1" }) + "\\n");\n`,
    { mode: 0o755 }
  );
  const env = { ...process.env, CLAUDE_BIN: stub, PLUGIN_DATA: dataDir, AI_QUOTA_DIR: dataDir };
  try {
    const bad = spawnSync(process.execPath, [COMPANION, "handoff", "--cwd", repo, "--route", "off", "--verify", "true", "--verify-timeout", "0s", "do it"], {
      encoding: "utf8",
      env
    });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr + bad.stdout, /Duration must be positive/);

    const hangCmd = `"${process.execPath}" -e "setTimeout(() => {}, 10000)"`;
    const res = spawnSync(
      process.execPath,
      [COMPANION, "handoff", "--cwd", repo, "--route", "off", "--verify", hangCmd, "--verify-timeout", "150ms", "--fixups", "0", "do it"],
      { encoding: "utf8", env }
    );
    assert.equal(res.status, 4, res.stdout + res.stderr);
    assert.match(res.stdout + res.stderr, /Verification command timed out after 150ms\./);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// Fake claude: answers at once until call number STUB_HANG_FROM, then hangs (STUB_EXIT makes it fail instead).
function withHandoffStub(branch, fn) {
  const repo = makeTempGitRepo(branch);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-limit-"));
  const stub = path.join(dir, "claude");
  fs.writeFileSync(
    stub,
    [
      "#!/bin/sh",
      "cat >/dev/null",
      'n=$(cat "$STUB_COUNT" 2>/dev/null || echo 0); echo $((n+1)) > "$STUB_COUNT"',
      'if [ -n "$STUB_EXIT" ]; then exit "$STUB_EXIT"; fi',
      'if [ "$n" -ge "${STUB_HANG_FROM:-99}" ]; then exec sleep 20; fi',
      `echo '{"result":"done","is_error":false,"session_id":"s1"}'`,
      ""
    ].join("\n"),
    { mode: 0o755 }
  );
  const env = {
    ...process.env,
    CLAUDE_BIN: stub,
    PLUGIN_DATA: dir,
    AI_QUOTA_DIR: dir,
    STUB_COUNT: path.join(dir, "count"),
    CC_PLUGIN_AGY_ACTIVE: "0"
  };
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [COMPANION, "handoff", "--cwd", repo, "--route", "off", ...args, "do it"], {
      encoding: "utf8",
      env: { ...env, ...extraEnv }
    });
  const finishedJob = async (queued) => {
    const { jobId } = JSON.parse(queued.stdout);
    for (let i = 0; i < 300; i += 1) {
      const job = readJobFile(repo, jobId, env);
      if (job?.status === "completed" || job?.status === "failed") return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`job ${jobId} did not finish`);
  };
  const cleanup = () => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return Promise.resolve(fn({ run, finishedJob, repo, env })).finally(cleanup);
}

const POSIX_ONLY = { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false };

test("[TC-CFA-17][BE-IT] cc-for-agy handoff --print-timeout limits the first run and the report says so", POSIX_ONLY, () =>
  withHandoffStub("feat/limit-first", ({ run }) => {
    const res = run(["--verify", "true", "--print-timeout", "1s"], { STUB_HANG_FROM: "0" });
    assert.equal(res.status, 5, res.stdout + res.stderr);
    assert.match(res.stdout, /Timed out: a Claude run was stopped at the 1s per-run limit\. Raise it with --print-timeout/);
  }));

test("[TC-CFA-18][BE-IT] cc-for-agy handoff --print-timeout limits a fix-up run too", POSIX_ONLY, () =>
  withHandoffStub("feat/limit-fixup", ({ run }) => {
    const res = run(["--verify", "false", "--print-timeout", "2s"], { STUB_HANG_FROM: "1" });
    assert.equal(res.status, 5, res.stdout + res.stderr);
    assert.match(res.stdout, /Claude runs: 2 \(1 fix-up\)/);
    assert.match(res.stdout, /stopped at the 2s per-run limit/);
  }));

test("[TC-CFA-19][BE-IT][Edge] cc-for-agy handoff does not call an ordinary Claude failure a timeout", POSIX_ONLY, () =>
  withHandoffStub("feat/limit-fail", ({ run }) => {
    const res = run(["--verify", "true"], { STUB_EXIT: "7" });
    assert.equal(res.status, 5, res.stdout + res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /timed out|per-run limit/i);
  }));

test("[TC-CFA-20][BE-IT][Edge] cc-for-agy handoff rejects an invalid or too large --print-timeout", POSIX_ONLY, () =>
  withHandoffStub("feat/limit-invalid", ({ run }) => {
    for (const [value, message] of [["0ms", /Duration must be positive/], ["soon", /Invalid duration/], ["1000h", /--print-timeout is too large/]]) {
      const res = run(["--verify", "true", "--print-timeout", value]);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, message);
    }
  }));

test("[TC-CFA-21][BE-IT] cc-for-agy background handoff defaults to 60 minutes and keeps a given limit", POSIX_ONLY, () =>
  withHandoffStub("feat/limit-background", async ({ run, finishedJob, repo, env }) => {
    // The stub hangs, so the job file still holds the serialized request when it is read.
    const { jobId } = JSON.parse(run(["--verify", "true", "--background", "--json"], { STUB_HANG_FROM: "0" }).stdout);
    for (let i = 0; i < 300 && !fs.existsSync(env.STUB_COUNT); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(readJobFile(repo, jobId, env).request.printTimeoutMs, 60 * 60 * 1000);
    spawnSync(process.execPath, [COMPANION, "cancel", jobId, "--cwd", repo], { env });
    fs.rmSync(env.STUB_COUNT, { force: true });

    const limited = run(["--verify", "true", "--background", "--json", "--print-timeout", "1s"], { STUB_HANG_FROM: "0" });
    const job = await finishedJob(limited);
    assert.match(job.rendered, /stopped at the 1s per-run limit/);
  }));
