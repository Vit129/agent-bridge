import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { handleRsi } from "../plugins/agy/scripts/features/rsi.mjs";
import { isImprovement, median, parseMetric, renderRsiReport, RSI_STOP, runRsiLoop, targetReached } from "../plugins/agy/scripts/lib/rsi.mjs";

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
