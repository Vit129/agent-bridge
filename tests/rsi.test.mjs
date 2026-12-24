import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { handleResult, handleStatus, handleTaskWorker } from "../plugins/agy/scripts/features/jobs.mjs";
import { runVerifyCommand } from "../plugins/agy/scripts/features/handoff.mjs";
import { handleRsi, resolveRsiPlan } from "../plugins/agy/scripts/features/rsi.mjs";
import { extractProtectedFilesFromCommand, isImprovement, median, parseMetric, renderRsiReport, RSI_STOP, runRsiLoop, targetReached } from "../plugins/agy/scripts/lib/rsi.mjs";
import { readJobFile, resolveJobFile, resolveStateDir } from "../plugins/agy/scripts/lib/state.mjs";

function makeStubGit() {
  let seq = 0;
  const commits = [];
  let reverts = 0;
  return {
    commits,
    get reverts() { return reverts; },
    headSha: () => (commits.length ? commits.at(-1).sha : "sha000"),
    commit: (message) => {
      seq += 1;
      const sha = `sha${String(seq).padStart(3, "0")}`;
      commits.push({ sha, message });
      return sha;
    },
    revert: () => {
      reverts += 1;
    }
  };
}

function initTempRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "rsi-repo-"));
  const git = (args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git(["init", "-b", "main"]);
  git(["config", "user.name", "RSI Test"]);
  git(["config", "user.email", "rsi@example.com"]);
  git(["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "tmp", scripts: { test: "echo ok" } }));
  writeFileSync(path.join(dir, "target.js"), "export const value = 100;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "initial"]);
  return { dir, git };
}

test("[TC-RSI-01][BE-UT] parseMetric supports regex and JSON dot-path extraction", () => {
  assert.equal(parseMetric("latency p95=42.5ms", { metricRegex: "p95=([0-9.]+)ms" }), 42.5);
  assert.equal(parseMetric("77.2", { metricRegex: "[0-9.]+" }), 77.2);
  assert.equal(parseMetric('{"stats":{"p95_ms":18.4}}', { metricJson: "stats.p95_ms" }), 18.4);
  assert.equal(parseMetric('warmup line\n{"results":[{"score":91}]}', { metricJson: "results.0.score" }), 91);
  assert.throws(() => parseMetric("no match here", { metricRegex: "p95=([0-9.]+)" }));
  assert.throws(() => parseMetric('{"stats":{"p95_ms":"bad"}}', { metricJson: "stats.p95_ms" }));
  assert.throws(() => parseMetric("123", {}));
});

test("[TC-RSI-02][BE-UT] isImprovement and targetReached enforce goal direction and minDelta", () => {
  assert.equal(isImprovement(90, 100, { goal: "min", minDelta: 0 }), true);
  assert.equal(isImprovement(100, 100, { goal: "min", minDelta: 0 }), false);
  assert.equal(isImprovement(96, 100, { goal: "min", minDelta: 5 }), false);
  assert.equal(isImprovement(95, 100, { goal: "min", minDelta: 5 }), true);

  assert.equal(isImprovement(110, 100, { goal: "max", minDelta: 0 }), true);
  assert.equal(isImprovement(104, 100, { goal: "max", minDelta: 5 }), false);
  assert.equal(isImprovement(105, 100, { goal: "max", minDelta: 5 }), true);

  assert.equal(targetReached(50, { goal: "min", target: 50 }), true);
  assert.equal(targetReached(51, { goal: "min", target: 50 }), false);
  assert.equal(targetReached(95, { goal: "max", target: 90 }), true);
  assert.equal(targetReached(89, { goal: "max", target: 90 }), false);
  assert.equal(targetReached(10, { goal: "min", target: null }), false);
});

test("[TC-RSI-03][BE-UT] median computes odd/even medians and rejects empty/non-numeric input", () => {
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([40, 10, 30, 20]), 25);
  assert.equal(median([42]), 42);
  assert.throws(() => median([]));
  assert.throws(() => median([1, NaN]));
});

test("[TC-RSI-04][BE-BL] runRsiLoop commits improvements with perf(rsi) message and updates best SHA", async () => {
  const git = makeStubGit();
  const benchValues = [100, 80, 70];
  let b = 0;
  const result = await runRsiLoop({
    objective: "lower latency",
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricJson: "ms",
    maxIters: 2,
    maxNoImprove: 2,
    runs: 1,
    protectedFiles: ["tests/a.test.mjs"],
    git,
    runVerify: async () => ({ exitCode: 0, output: "ok" }),
    runBench: () => ({ exitCode: 0, stdout: JSON.stringify({ ms: benchValues[b++] }) }),
    runAgent: async () => ({ exitCode: 0, rendered: "improved", usage: { tokens: { total_tokens: 150 } } }),
    hashProtectedFiles: () => ({ "tests/a.test.mjs": "hash-ok" })
  });
  assert.equal(result.stopReason, RSI_STOP.MAX_ITERS);
  assert.equal(result.baselineMetric, 100);
  assert.equal(result.bestMetric, 70);
  assert.equal(result.totalTokens, 300);
  assert.equal(result.keptCommits.length, 2);
  assert.equal(git.commits[0].message, "perf(rsi): iter 1 (100 -> 80)");
  assert.equal(git.commits[1].message, "perf(rsi): iter 2 (80 -> 70)");
  assert.equal(result.bestSha, "sha002");
  assert.equal(git.reverts, 0);
});

test("[TC-RSI-05][BE-BL] runRsiLoop reverts on metric regression", async () => {
  const git = makeStubGit();
  const benchValues = [100, 120];
  let b = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    maxIters: 1,
    maxNoImprove: 2,
    git,
    runVerify: async () => ({ exitCode: 0 }),
    runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
    runAgent: async () => ({ exitCode: 0, rendered: "tried", usage: { tokens: { total_tokens: 50 } } }),
    hashProtectedFiles: () => ({})
  });
  assert.equal(result.keptCommits.length, 0);
  assert.equal(result.iterations[0].outcome, "REVERTED");
  assert.equal(git.reverts, 1);
  assert.equal(result.bestMetric, 100);
});

test("[TC-RSI-06][BE-BL] runRsiLoop reverts when verify fails after agent edit", async () => {
  const git = makeStubGit();
  let v = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    maxIters: 1,
    maxNoImprove: 2,
    git,
    runVerify: async () => ({ exitCode: v++ === 0 ? 0 : 1, output: "boom" }),
    runBench: () => ({ exitCode: 0, stdout: "100" }),
    runAgent: async () => ({ exitCode: 0, rendered: "edited" }),
    hashProtectedFiles: () => ({})
  });
  assert.equal(result.iterations[0].outcome, "VERIFY_FAILED");
  assert.equal(git.reverts, 1);
  assert.equal(result.keptCommits.length, 0);
});

test("[TC-RSI-07][BE-BL] runRsiLoop reverts when protected files are modified", async () => {
  const git = makeStubGit();
  let h = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    maxIters: 1,
    maxNoImprove: 2,
    protectedFiles: ["tests/unit.test.mjs"],
    git,
    runVerify: async () => ({ exitCode: 0 }),
    runBench: () => ({ exitCode: 0, stdout: "100" }),
    runAgent: async () => ({ exitCode: 0, rendered: "edited" }),
    hashProtectedFiles: () => ({ "tests/unit.test.mjs": h++ === 0 ? "aaa" : "bbb" })
  });
  assert.equal(result.iterations[0].outcome, "PROTECTED_MODIFIED");
  assert.match(result.iterations[0].note, /tests\/unit\.test\.mjs/);
  assert.equal(git.reverts, 1);
  assert.equal(result.keptCommits.length, 0);
});

test("[TC-RSI-08][BE-BL] runRsiLoop stops early when target is reached", async () => {
  const git = makeStubGit();
  const benchValues = [100, 45, 10];
  let b = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    target: 50,
    maxIters: 5,
    maxNoImprove: 3,
    git,
    runVerify: async () => ({ exitCode: 0 }),
    runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
    runAgent: async () => ({ exitCode: 0, rendered: "improved" }),
    hashProtectedFiles: () => ({})
  });
  assert.equal(result.stopReason, RSI_STOP.TARGET_REACHED);
  assert.equal(result.iterations.length, 1);
  assert.equal(result.bestMetric, 45);
});

test("[TC-RSI-09][BE-BL] runRsiLoop stops after maxNoImprove consecutive non-improvements", async () => {
  const git = makeStubGit();
  const benchValues = [100, 105, 102, 50];
  let b = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    maxIters: 5,
    maxNoImprove: 2,
    git,
    runVerify: async () => ({ exitCode: 0 }),
    runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
    runAgent: async () => ({ exitCode: 0, rendered: "tried" }),
    hashProtectedFiles: () => ({})
  });
  assert.equal(result.stopReason, RSI_STOP.MAX_NO_IMPROVE);
  assert.equal(result.iterations.length, 2);
  assert.equal(git.reverts, 2);
});

test("[TC-RSI-10][BE-BL] runRsiLoop stops when token budget is reached", async () => {
  const git = makeStubGit();
  const benchValues = [100, 90, 80];
  let b = 0;
  const result = await runRsiLoop({
    benchCommand: "bench",
    verifyCommand: "verify",
    goal: "min",
    metricRegex: "(\\d+)",
    maxIters: 5,
    maxNoImprove: 3,
    budgetTokens: 250,
    git,
    runVerify: async () => ({ exitCode: 0 }),
    runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
    runAgent: async () => ({ exitCode: 0, rendered: "ok", usage: { tokens: { total_tokens: 260 } } }),
    hashProtectedFiles: () => ({})
  });
  assert.equal(result.stopReason, RSI_STOP.BUDGET_EXCEEDED);
  assert.equal(result.iterations.length, 1);
  assert.equal(result.totalTokens, 260);
});

test("[TC-RSI-11][BE-UT] renderRsiReport outputs summary, iterations table, and kept commits", () => {
  const md = renderRsiReport({
    goal: "min",
    target: 50,
    baselineMetric: 100,
    bestMetric: 75,
    stopReason: RSI_STOP.MAX_ITERS,
    totalTokens: 400,
    startSha: "aaa111",
    bestSha: "bbb222",
    iterations: [{ iter: 1, metric: 75, deltaPct: -25, tokens: 400, outcome: "KEPT", note: "bbb222" }],
    keptCommits: [{ iter: 1, sha: "bbb222", before: 100, after: 75, message: "perf(rsi): iter 1 (100 -> 75)" }]
  });
  assert.match(md, /# RSI Optimization Report/);
  assert.match(md, /\*\*Stop reason:\*\* MAX_ITERS/);
  assert.match(md, /\*\*Baseline:\*\* 100/);
  assert.match(md, /\*\*Best:\*\* 75 \(-25\.00%\)/);
  assert.match(md, /`aaa111`/);
  assert.match(md, /`bbb222`/);
  assert.match(md, /perf\(rsi\): iter 1 \(100 -> 75\)/);
});

test("[TC-RSI-12][BE-IT] handleRsi enforces branch/clean guards, dry-run, and writes report in temp git repo", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-${Date.now()}.md`);
  try {
    await assert.rejects(
      () => handleRsi(["--cwd", dir, "--bench", "echo 10", "--goal", "min", "--metric-regex", "(\\d+)"]),
      /Refusing to run RSI on main/
    );

    git(["checkout", "-b", "feat/rsi-test"]);
    writeFileSync(path.join(dir, "dirty.txt"), "dirty\n");
    await assert.rejects(
      () => handleRsi(["--cwd", dir, "--bench", "echo 10", "--goal", "min", "--metric-regex", "(\\d+)"]),
      /uncommitted changes/
    );
    rmSync(path.join(dir, "dirty.txt"));

    let agentCalls = 0;
    await handleRsi(
      ["--cwd", dir, "--bench", "echo 100", "--goal", "min", "--metric-regex", "(\\d+)", "--dry-run", "--json"],
      { runAgent: async () => { agentCalls += 1; return { exitCode: 0 }; } }
    );
    assert.equal(agentCalls, 0);

    const benchValues = [100, 60];
    let b = 0;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "1",
        "--report-out", reportOut,
        "--json",
        "reduce latency"
      ],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
        runAgent: async () => {
          writeFileSync(path.join(dir, "target.js"), "export const value = 60;\n");
          return { exitCode: 0, rendered: "done", usage: { tokens: { total_tokens: 100 } } };
        }
      }
    );
    assert.equal(fs.existsSync(reportOut), true);
    assert.match(readFileSync(reportOut, "utf8"), /perf\(rsi\): iter 1 \(100 -> 60\)/);
    assert.match(git(["log", "-n", "1", "--pretty=%s"]), /^perf\(rsi\): iter 1 \(100 -> 60\)$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-13][BE-IT] handleRsi reverts staged and agent-committed changes while keeping gitignored files", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-13-${Date.now()}.md`);
  try {
    writeFileSync(path.join(dir, ".gitignore"), "ignored.log\n");
    git(["checkout", "-b", "feat/rsi-revert"]);
    git(["add", ".gitignore"]);
    git(["commit", "-m", "add gitignore"]);
    writeFileSync(path.join(dir, "ignored.log"), "keep-me\n");
    const startSha = git(["rev-parse", "--short", "HEAD"]);

    const benchValues = [100, 120, 130, 80];
    let b = 0;
    let iter = 0;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "3",
        "--max-no-improve", "3",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: String(benchValues[b++]) }),
        runAgent: async () => {
          iter += 1;
          if (iter === 1) {
            writeFileSync(path.join(dir, "staged-leak.txt"), "bad staged\n");
            git(["add", "staged-leak.txt"]);
          } else if (iter === 2) {
            writeFileSync(path.join(dir, "committed-leak.txt"), "bad commit\n");
            git(["add", "committed-leak.txt"]);
            git(["commit", "-m", "agent commit"]);
          } else {
            writeFileSync(path.join(dir, "target.js"), "export const value = 80;\n");
          }
          return { exitCode: 0, rendered: `iter ${iter}` };
        }
      }
    );

    assert.equal(fs.existsSync(path.join(dir, "staged-leak.txt")), false);
    assert.equal(fs.existsSync(path.join(dir, "committed-leak.txt")), false);
    assert.equal(readFileSync(path.join(dir, "ignored.log"), "utf8"), "keep-me\n");
    const diffNames = git(["diff", "--name-only", startSha, "HEAD"]);
    assert.equal(diffNames, "target.js");
    assert.equal(git(["status", "--porcelain"]), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-14][BE-IT] handleRsi stops without resetting when the agent switches branches", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-14-${Date.now()}.md`);
  const prevExit = process.exitCode;
  try {
    git(["checkout", "-b", "feat/rsi-branch"]);
    const baseSha = git(["rev-parse", "HEAD"]);
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "2",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: "100" }),
        runAgent: async () => {
          git(["checkout", "-b", "agent-other-branch"]);
          writeFileSync(path.join(dir, "other.txt"), "do not wipe\n");
          return { exitCode: 0, rendered: "switched" };
        }
      }
    );

    assert.equal(process.exitCode, 1);
    assert.equal(git(["branch", "--show-current"]), "agent-other-branch");
    assert.equal(fs.existsSync(path.join(dir, "other.txt")), true);
    assert.equal(git(["rev-parse", "feat/rsi-branch"]), baseSha);
    const report = readFileSync(reportOut, "utf8");
    assert.match(report, /BRANCH_CHANGED/);
    assert.match(report, /Branch changed from "feat\/rsi-branch" to "agent-other-branch"/);
  } finally {
    process.exitCode = prevExit;
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-15][BE-IT] handleRsi records NO_CHANGE skipping verify/bench and folds agent commits into one runner commit", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-15-${Date.now()}.md`);
  try {
    git(["checkout", "-b", "feat/rsi-nochange"]);
    const startSha = git(["rev-parse", "HEAD"]);
    let verifyCalls = 0;
    let benchCalls = 0;
    let iter = 0;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "2",
        "--max-no-improve", "2",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => { verifyCalls += 1; return { exitCode: 0, output: "ok" }; },
        runBench: () => {
          benchCalls += 1;
          // Noisy benchmark would appear to improve if run on iter 1.
          return { exitCode: 0, stdout: benchCalls === 1 ? "100" : "50" };
        },
        runAgent: async () => {
          iter += 1;
          if (iter === 2) {
            writeFileSync(path.join(dir, "target.js"), "export const value = 50;\n");
            git(["add", "target.js"]);
            git(["commit", "-m", "agent own commit 1"]);
            writeFileSync(path.join(dir, "extra.js"), "export const extra = 1;\n");
            git(["add", "extra.js"]);
            git(["commit", "-m", "agent own commit 2"]);
          }
          return { exitCode: 0, rendered: `iter ${iter}` };
        }
      }
    );

    // Verify/bench ran for baseline + iter 2 only (skipped on NO_CHANGE iter 1).
    assert.equal(verifyCalls, 2);
    assert.equal(benchCalls, 2);
    assert.equal(git(["rev-list", "--count", `${startSha}..HEAD`]), "1");
    assert.equal(git(["log", "-n", "1", "--pretty=%s"]), "perf(rsi): iter 2 (100 -> 50)");
    const report = readFileSync(reportOut, "utf8");
    assert.match(report, /\| 1 \|.*\| NO_CHANGE \|/);
    assert.match(report, /\| 2 \| 50 \|.*\| KEPT \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-16][BE-IT] handleRsi reverts, records COMMIT_FAILED, and writes report when git commit hook fails", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-16-${Date.now()}.md`);
  try {
    git(["checkout", "-b", "feat/rsi-hook"]);
    const hookPath = path.join(dir, ".git", "hooks", "pre-commit");
    writeFileSync(hookPath, "#!/bin/sh\necho hook rejected >&2\nexit 1\n", { mode: 0o755 });
    const startSha = git(["rev-parse", "HEAD"]);
    let b = 0;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "1",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: b++ === 0 ? "100" : "40" }),
        runAgent: async () => {
          writeFileSync(path.join(dir, "target.js"), "export const value = 40;\n");
          return { exitCode: 0, rendered: "done" };
        }
      }
    );

    assert.equal(git(["rev-parse", "HEAD"]), startSha);
    assert.equal(git(["status", "--porcelain"]), "");
    assert.equal(readFileSync(path.join(dir, "target.js"), "utf8"), "export const value = 100;\n");
    const report = readFileSync(reportOut, "utf8");
    assert.match(report, /COMMIT_FAILED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-17][BE-IT] resolveRsiPlan auto-protects bench/verify files including npm scripts, skips dirs, and warns when unidentifiable", async () => {
  const { dir, git } = initTempRepo();
  const prevStderrWrite = process.stderr.write;
  const stderrLines = [];
  try {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    writeFileSync(path.join(dir, "scripts", "bench.mjs"), "console.log(100);\n");
    writeFileSync(path.join(dir, "scripts", "verify.mjs"), "process.exit(0);\n");
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "tmp", scripts: { test: "node scripts/verify.mjs", bench: "node scripts/bench.mjs scripts" } })
    );
    git(["checkout", "-b", "feat/rsi-protect"]);
    git(["add", "-A"]);
    git(["commit", "-m", "add bench and verify"]);

    const direct = extractProtectedFilesFromCommand(dir, "node scripts/bench.mjs scripts");
    assert.deepEqual(direct, ["scripts/bench.mjs"]);

    const plan = resolveRsiPlan(dir, {
      bench: "npm run bench",
      verify: "npm test",
      goal: "min",
      "metric-regex": "(\\d+)"
    }, "speed up");
    assert.equal(plan.protectedFiles.includes("scripts/bench.mjs"), true);
    assert.equal(plan.protectedFiles.includes("scripts/verify.mjs"), true);
    assert.equal(plan.protectedFiles.includes("scripts"), false);
    assert.equal(plan.warnings.length, 0);

    process.stderr.write = (chunk) => { stderrLines.push(String(chunk)); return true; };
    await handleRsi(
      ["--cwd", dir, "--bench", "echo 100", "--goal", "min", "--metric-regex", "(\\d+)", "--dry-run", "--json"],
      {}
    );
    const dryWarning = stderrLines.join("");
    assert.match(dryWarning, /--protect/);

    stderrLines.length = 0;
    await handleRsi(
      ["--cwd", dir, "--bench", "echo 100", "--goal", "min", "--metric-regex", "(\\d+)", "--max-iters", "1", "--json"],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: "100" }),
        runAgent: async () => ({ exitCode: 0, rendered: "RSI_EXHAUSTED" })
      }
    );
    assert.match(stderrLines.join(""), /--protect/);
  } finally {
    process.stderr.write = prevStderrWrite;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-RSI-18][BE-UT] parseMetric rejects empty/whitespace captures and non-numeric JSON values", () => {
  assert.throws(() => parseMetric("p95= ms", { metricRegex: "p95=(.*)ms" }));
  assert.throws(() => parseMetric("", { metricRegex: ".*" }));
  assert.throws(() => parseMetric('{"v":[]}', { metricJson: "v" }));
  assert.throws(() => parseMetric('{"v":true}', { metricJson: "v" }));
  assert.throws(() => parseMetric('{"v":false}', { metricJson: "v" }));
  assert.throws(() => parseMetric('{"v":{}}', { metricJson: "v" }));
  assert.throws(() => parseMetric('{"v":""}', { metricJson: "v" }));
  assert.throws(() => parseMetric('{"v":"   "}', { metricJson: "v" }));
  assert.equal(parseMetric('{"v":" 12.5 "}', { metricJson: "v" }), 12.5);
  assert.equal(parseMetric('{"v":0}', { metricJson: "v" }), 0);
});

test("[TC-RSI-19][BE-IT] handleRsi evaluates a change before stopping on RSI_EXHAUSTED and lets TARGET_REACHED win", async () => {
  const scenarios = [
    { name: "keep-exhausted", bench: [100, 70], target: null, edit: true, expectedStop: RSI_STOP.RSI_EXHAUSTED, expectedKept: 1, expectedOutcome: "KEPT" },
    { name: "target-wins", bench: [100, 40], target: 50, edit: true, expectedStop: RSI_STOP.TARGET_REACHED, expectedKept: 1, expectedOutcome: "KEPT" },
    { name: "revert-exhausted", bench: [100, 120], target: null, edit: true, expectedStop: RSI_STOP.RSI_EXHAUSTED, expectedKept: 0, expectedOutcome: "REVERTED" },
    { name: "no-diff-exhausted", bench: [100], target: null, edit: false, expectedStop: RSI_STOP.RSI_EXHAUSTED, expectedKept: 0, expectedOutcome: "RSI_EXHAUSTED" }
  ];

  for (const s of scenarios) {
    const { dir, git } = initTempRepo();
    const reportOut = path.join(dir, "..", `rsi-report-19-${s.name}-${Date.now()}.md`);
    try {
      git(["checkout", "-b", `feat/${s.name}`]);
      const startSha = git(["rev-parse", "HEAD"]);
      let b = 0;
      const args = [
        "--cwd", dir, "--bench", "stub-bench", "--goal", "min",
        "--metric-regex", "(\\d+)", "--max-iters", "3", "--report-out", reportOut, "--json"
      ];
      if (s.target != null) args.push("--target", String(s.target));
      await handleRsi(args, {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: String(s.bench[b++]) }),
        runAgent: async () => {
          if (s.edit) writeFileSync(path.join(dir, "target.js"), `export const value = ${s.name.length};\n`);
          return { exitCode: 0, rendered: "done RSI_EXHAUSTED" };
        }
      });
      const report = readFileSync(reportOut, "utf8");
      assert.match(report, new RegExp(`\\*\\*Stop reason:\\*\\* ${s.expectedStop}`), s.name);
      assert.match(report, new RegExp(`\\| ${s.expectedOutcome} \\|`), s.name);
      assert.equal(git(["rev-list", "--count", `${startSha}..HEAD`]), String(s.expectedKept), s.name);
      assert.equal(git(["status", "--porcelain"]), "", s.name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(reportOut, { force: true });
    }
  }
});

test("[TC-RSI-20][BE-IT] handleRsi aborts agent on --deadline, caps verify/bench timeouts, reverts, and writes report", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-20-${Date.now()}.md`);
  try {
    git(["checkout", "-b", "feat/rsi-deadline"]);
    const startSha = git(["rev-parse", "HEAD"]);
    let agentStarted = false;
    let agentAborted = false;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--deadline", "500ms",
        "--max-iters", "2",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: "100" }),
        runAgent: async (_prompt, opts) => {
          agentStarted = true;
          writeFileSync(path.join(dir, "partial.txt"), "unfinished\n");
          await new Promise((resolve) => {
            if (opts.signal?.aborted) {
              agentAborted = true;
              resolve();
              return;
            }
            const t = setTimeout(resolve, 2000);
            opts.signal.addEventListener("abort", () => { clearTimeout(t); agentAborted = true; resolve(); }, { once: true });
          });
          return { exitCode: 1, rendered: "aborted" };
        }
      }
    );

    assert.equal(agentStarted, true);
    assert.equal(agentAborted, true);
    assert.equal(fs.existsSync(path.join(dir, "partial.txt")), false);
    assert.equal(git(["rev-parse", "HEAD"]), startSha);
    assert.match(readFileSync(reportOut, "utf8"), /\*\*Stop reason:\*\* DEADLINE_EXCEEDED/);

    const seenTimeouts = [];
    const capResult = await runRsiLoop({
      benchCommand: "bench",
      verifyCommand: "verify",
      goal: "min",
      metricRegex: "(\\d+)",
      deadlineMs: 250,
      verifyTimeoutMs: 60_000,
      benchTimeoutMs: 60_000,
      maxIters: 1,
      git: makeStubGit(),
      runVerify: async (_cmd, opts) => { seenTimeouts.push(["verify", opts?.timeoutMs]); return { exitCode: 0, output: "ok" }; },
      runBench: (_cmd, _i, opts) => { seenTimeouts.push(["bench", opts?.timeoutMs]); return { exitCode: 0, stdout: "100" }; },
      runAgent: async () => ({ exitCode: 0, rendered: "ok" }),
      hashProtectedFiles: () => ({})
    });
    assert.equal(seenTimeouts.length > 0, true);
    assert.equal(seenTimeouts.every(([, t]) => t > 0 && t <= 250), true);
    assert.equal(capResult.keptCommits.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-21][BE-IT] runVerifyCommand separates stdout from combined output and RSI parses metric from stdout only", async () => {
  const { dir, git } = initTempRepo();
  const prevExit = process.exitCode;
  try {
    git(["checkout", "-b", "feat/rsi-stdout"]);
    const cmd = `"${process.execPath}" -e "console.log('out-ok'); console.error('err-999')"`;
    const res = runVerifyCommand(dir, cmd, { timeoutMs: 5000 });
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout.trim(), "out-ok");
    assert.match(res.output, /out-ok/);
    assert.match(res.output, /err-999/);

    const reportOut = path.join(dir, "..", `rsi-report-21-${Date.now()}.md`);
    try {
      await handleRsi(
        [
          "--cwd", dir,
          "--bench", cmd,
          "--goal", "min",
          "--metric-regex", "(\\d+)",
          "--max-iters", "1",
          "--report-out", reportOut,
          "--json"
        ],
        {
          runVerify: async () => ({ exitCode: 0, output: "ok" }),
          runAgent: async () => ({ exitCode: 0, rendered: "unused" })
        }
      );
      assert.equal(process.exitCode, 1);
      const report = readFileSync(reportOut, "utf8");
      assert.match(report, /BASELINE_BENCH_FAILED/);
      assert.match(report, /err-999/);
    } finally {
      rmSync(reportOut, { force: true });
    }
  } finally {
    process.exitCode = prevExit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-RSI-22][BE-IT] handleRsi commits only staged agent edits and discards baseline and verify/bench artifacts", async () => {
  const { dir, git } = initTempRepo();
  const reportOut = path.join(dir, "..", `rsi-report-22-${Date.now()}.md`);
  try {
    git(["checkout", "-b", "feat/rsi-artifacts"]);
    const startSha = git(["rev-parse", "HEAD"]);
    let v = 0;
    let b = 0;
    await handleRsi(
      [
        "--cwd", dir,
        "--bench", "stub-bench",
        "--goal", "min",
        "--metric-regex", "(\\d+)",
        "--max-iters", "1",
        "--report-out", reportOut,
        "--json"
      ],
      {
        runVerify: async () => {
          v += 1;
          writeFileSync(path.join(dir, `verify-artifact-${v}.txt`), "artifact\n");
          return { exitCode: 0, output: "ok" };
        },
        runBench: () => {
          b += 1;
          writeFileSync(path.join(dir, `bench-artifact-${b}.json`), "{}\n");
          return { exitCode: 0, stdout: b === 1 ? "100" : "60" };
        },
        runAgent: async () => {
          assert.equal(fs.existsSync(path.join(dir, "verify-artifact-1.txt")), false);
          assert.equal(fs.existsSync(path.join(dir, "bench-artifact-1.json")), false);
          writeFileSync(path.join(dir, "target.js"), "export const value = 60;\n");
          return { exitCode: 0, rendered: "done" };
        }
      }
    );

    assert.equal(git(["diff", "--name-only", startSha, "HEAD"]), "target.js");
    assert.equal(git(["status", "--porcelain"]), "");
    assert.equal(fs.existsSync(path.join(dir, "verify-artifact-2.txt")), false);
    assert.equal(fs.existsSync(path.join(dir, "bench-artifact-2.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reportOut, { force: true });
  }
});

test("[TC-RSI-23][BE-IT] handleRsi tracks jobs in status/result, records usage.jsonl, supports --background via task-worker, and exits 1 on baseline failure", async () => {
  const { dir, git } = initTempRepo();
  const stateRoot = mkdtempSync(path.join(tmpdir(), "rsi-state-"));
  const prevPluginData = process.env.CLAUDE_PLUGIN_DATA;
  const prevExit = process.exitCode;
  const logs = [];
  const origLog = console.log;
  try {
    process.env.CLAUDE_PLUGIN_DATA = stateRoot;
    git(["checkout", "-b", "feat/rsi-tracking"]);
    console.log = (msg) => logs.push(String(msg));

    // 1. Foreground tracked run -> status/result + usage.jsonl
    let b = 0;
    await handleRsi(
      ["--cwd", dir, "--bench", "stub-bench", "--goal", "min", "--metric-regex", "(\\d+)", "--max-iters", "1", "--json", "optimize value"],
      {
        runVerify: async () => ({ exitCode: 0, output: "ok" }),
        runBench: () => ({ exitCode: 0, stdout: b++ === 0 ? "100" : "70" }),
        runAgent: async () => {
          writeFileSync(path.join(dir, "target.js"), "export const value = 70;\n");
          return { exitCode: 0, rendered: "done", usage: { tokens: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } } };
        }
      }
    );

    const stateDir = resolveStateDir(dir);
    const usageLines = readFileSync(path.join(stateDir, "usage.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(usageLines.length, 1);
    assert.equal(usageLines[0].kind, "rsi");
    assert.equal(usageLines[0].tokens.total_tokens, 30);

    logs.length = 0;
    await handleStatus(["--cwd", dir, "--json"]);
    const statusPayload = JSON.parse(logs.at(-1));
    assert.equal(statusPayload.latestFinished?.kind, "rsi");
    assert.equal(statusPayload.latestFinished?.status, "completed");
    const fgJobId = statusPayload.latestFinished.id;

    logs.length = 0;
    handleResult(["--cwd", dir, fgJobId, "--json"]);
    const resultPayload = JSON.parse(logs.at(-1));
    assert.equal(resultPayload.job.id, fgJobId);
    assert.equal(resultPayload.storedJob.result.bestMetric, 70);

    // 2. Background enqueue + task-worker dispatch (baseline verify fails -> exit 1 / failed job, no CLI call)
    let spawned = null;
    logs.length = 0;
    await handleRsi(
      [
        "--cwd", dir, "--provider", "claude", "--verify", "exit 1",
        "--bench", "echo 100", "--goal", "min", "--metric-regex", "(\\d+)",
        "--background", "--json", "bg test"
      ],
      { spawnWorker: (_cwd, jobId) => { spawned = jobId; } }
    );
    assert.ok(spawned);
    const queued = readJobFile(resolveJobFile(dir, spawned));
    assert.equal(queued.status, "queued");
    assert.equal(queued.request.kind, "rsi");

    await handleTaskWorker(["--cwd", dir, "--job-id", spawned]);
    const finished = readJobFile(resolveJobFile(dir, spawned));
    assert.equal(finished.status, "failed");
    assert.equal(finished.result.stopReason, RSI_STOP.BASELINE_VERIFY_FAILED);

    // 3. Foreground baseline failure preserves exitCode 1
    process.exitCode = 0;
    await handleRsi(
      ["--cwd", dir, "--bench", "stub-bench", "--goal", "min", "--metric-regex", "(\\d+)", "--json"],
      {
        runVerify: async () => ({ exitCode: 1, output: "verify broke" }),
        runBench: () => ({ exitCode: 0, stdout: "100" }),
        runAgent: async () => ({ exitCode: 0 })
      }
    );
    assert.equal(process.exitCode, 1);
  } finally {
    console.log = origLog;
    process.exitCode = prevExit;
    if (prevPluginData === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = prevPluginData;
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
