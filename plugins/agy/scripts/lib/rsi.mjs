import { changedFiles, tailText } from "./handoff.mjs";
import { turnTokens } from "./team-budget.mjs";

export const RSI_STOP = {
  TARGET_REACHED: "TARGET_REACHED",
  MAX_ITERS: "MAX_ITERS",
  MAX_NO_IMPROVE: "MAX_NO_IMPROVE",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  DEADLINE_EXCEEDED: "DEADLINE_EXCEEDED",
  RSI_EXHAUSTED: "RSI_EXHAUSTED",
  BASELINE_VERIFY_FAILED: "BASELINE_VERIFY_FAILED",
  BASELINE_BENCH_FAILED: "BASELINE_BENCH_FAILED"
};

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error("Cannot compute median of empty values.");
  }
  const nums = values.map((v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`Invalid numeric metric value: ${String(v)}`);
    }
    return v;
  });
  nums.sort((a, b) => a - b);
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function getDotPath(obj, dotPath) {
  let cur = obj;
  for (const segment of String(dotPath).split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = cur[segment];
  }
  return cur;
}

export function parseMetric(stdout, { metricRegex, metricJson } = {}) {
  const text = String(stdout ?? "");
  if (metricJson) {
    let parsed;
    try {
      parsed = JSON.parse(text.trim());
    } catch {
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          parsed = JSON.parse(lines[i]);
          break;
        } catch {
          // keep looking backwards
        }
      }
    }
    if (parsed === undefined) {
      throw new Error(`Could not parse JSON from benchmark output for path "${metricJson}".`);
    }
    const raw = getDotPath(parsed, metricJson);
    const num = typeof raw === "number" ? raw : Number(raw);
    if (raw === undefined || raw === null || raw === "" || !Number.isFinite(num)) {
      throw new Error(`JSON metric "${metricJson}" is not a finite number: ${String(raw)}`);
    }
    return num;
  }

  if (metricRegex) {
    const re = metricRegex instanceof RegExp ? metricRegex : new RegExp(metricRegex);
    const match = re.exec(text);
    if (!match) {
      throw new Error(`Benchmark output did not match metric regex /${re.source}/.`);
    }
    const captured = match[1] ?? match[0];
    const num = Number(captured);
    if (!Number.isFinite(num)) {
      throw new Error(`Matched metric value "${captured}" is not a finite number.`);
    }
    return num;
  }

  throw new Error("Provide either metricRegex or metricJson to parse benchmark output.");
}

export function isImprovement(candidate, best, { goal, minDelta = 0 } = {}) {
  if (!Number.isFinite(candidate) || !Number.isFinite(best)) return false;
  if (goal !== "min" && goal !== "max") {
    throw new Error(`Invalid goal "${goal}". Expected "min" or "max".`);
  }
  const delta = goal === "min" ? best - candidate : candidate - best;
  const threshold = Number.isFinite(minDelta) && minDelta > 0 ? minDelta : 0;
  return delta > 0 && delta >= threshold;
}

export function targetReached(value, { goal, target } = {}) {
  if (target === undefined || target === null) return false;
  if (!Number.isFinite(value) || !Number.isFinite(target)) return false;
  if (goal === "min") return value <= target;
  if (goal === "max") return value >= target;
  throw new Error(`Invalid goal "${goal}". Expected "min" or "max".`);
}

function formatNum(value) {
  if (!Number.isFinite(value)) return "n/a";
  return Number.isInteger(value) ? String(value) : Number(value.toFixed(4)).toString();
}

function formatDeltaPct(baseline, current) {
  if (!Number.isFinite(baseline) || !Number.isFinite(current) || baseline === 0) return "n/a";
  const pct = ((current - baseline) / Math.abs(baseline)) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

export function buildRsiPrompt({
  objective,
  goal,
  target,
  minDelta = 0,
  baselineMetric,
  bestMetric,
  benchCommand,
  verifyCommand,
  protectedFiles = [],
  iterations = [],
  iteration,
  maxIters
}) {
  const lines = [
    `# RSI Optimization — Iteration ${iteration}/${maxIters}`,
    "",
    `Objective: ${String(objective ?? "Optimize the target metric.").trim()}`,
    `Goal: ${goal === "min" ? "minimize" : "maximize"} metric${target != null ? ` (target: ${formatNum(target)})` : ""}${minDelta > 0 ? ` (min delta: ${formatNum(minDelta)})` : ""}`,
    `Baseline: ${formatNum(baselineMetric)} | Current best: ${formatNum(bestMetric)} (${formatDeltaPct(baselineMetric, bestMetric)})`,
    `Verify command: \`${verifyCommand}\``,
    `Benchmark command: \`${benchCommand}\``,
    "",
    "Constraints:",
    "- Do NOT run git commit, git reset, or git checkout. The runner owns git.",
    "- Do NOT modify protected files" + (protectedFiles.length ? `: ${protectedFiles.slice(0, 20).join(", ")}${protectedFiles.length > 20 ? ` (+${protectedFiles.length - 20} more)` : ""}` : "."),
    "- Make one focused, high-confidence change to improve the metric.",
    "- If you believe no safe further improvements remain, include the exact token `RSI_EXHAUSTED` in your reply."
  ];

  if (iterations.length > 0) {
    lines.push("", "Prior attempts:", "| Iter | Metric | Outcome | Note |", "| --- | --- | --- | --- |");
    for (const entry of iterations.slice(-8)) {
      lines.push(`| ${entry.iter} | ${formatNum(entry.metric)} | ${entry.outcome} | ${entry.note ?? ""} |`);
    }
  }
  return lines.join("\n");
}

function measureMetric(runBench, benchCommand, runs, parseOptions) {
  const values = [];
  for (let i = 0; i < runs; i += 1) {
    const bench = runBench(benchCommand, i);
    if (!bench || bench.exitCode !== 0) {
      return { ok: false, error: `Benchmark failed (exit ${bench?.exitCode ?? "?"}): ${tailText(bench?.output ?? bench?.stdout ?? "", 400)}` };
    }
    try {
      const value = parseMetric(bench.stdout ?? bench.output ?? "", parseOptions);
      values.push(value);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ok: true, value: median(values), samples: values };
}

export async function runRsiLoop({
  objective = "",
  benchCommand,
  verifyCommand,
  goal,
  metricRegex,
  metricJson,
  target = null,
  minDelta = 0,
  runs = 1,
  maxIters = 5,
  maxNoImprove = 2,
  budgetTokens = null,
  deadlineMs = null,
  protectedFiles = [],
  provider = "agy",
  runAgent,
  runVerify,
  runBench,
  git,
  hashProtectedFiles,
  now = Date.now,
  onProgress
}) {
  if (!benchCommand) throw new Error("RSI requires --bench <cmd>.");
  if (!verifyCommand) throw new Error("RSI requires a verify command (--verify <cmd> or auto-detected).");
  if (goal !== "min" && goal !== "max") throw new Error('RSI requires --goal <min|max>.');
  if (!metricRegex && !metricJson) throw new Error("RSI requires --metric-regex <re> or --metric-json <dot.path>.");
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be an integer >= 1.");
  if (!Number.isInteger(maxIters) || maxIters < 1) throw new Error("--max-iters must be an integer >= 1.");
  if (!Number.isInteger(maxNoImprove) || maxNoImprove < 1) throw new Error("--max-no-improve must be an integer >= 1.");

  const parseOptions = { metricRegex, metricJson };
  const startTime = now();
  const startSha = git.headSha();
  const baselineHashes = hashProtectedFiles(protectedFiles);

  onProgress?.(`Running baseline verify: ${verifyCommand}`);
  const baselineVerify = await runVerify(verifyCommand);
  if (!baselineVerify || baselineVerify.exitCode !== 0) {
    return {
      objective,
      goal,
      target,
      benchCommand,
      verifyCommand,
      provider,
      startSha,
      bestSha: startSha,
      baselineMetric: null,
      bestMetric: null,
      deltaPct: null,
      stopReason: RSI_STOP.BASELINE_VERIFY_FAILED,
      totalTokens: 0,
      iterations: [],
      keptCommits: [],
      error: tailText(baselineVerify?.output ?? "", 1000)
    };
  }

  onProgress?.(`Running baseline benchmark (${runs} run(s)): ${benchCommand}`);
  const baselineBench = measureMetric(runBench, benchCommand, runs, parseOptions);
  if (!baselineBench.ok) {
    return {
      objective,
      goal,
      target,
      benchCommand,
      verifyCommand,
      provider,
      startSha,
      bestSha: startSha,
      baselineMetric: null,
      bestMetric: null,
      deltaPct: null,
      stopReason: RSI_STOP.BASELINE_BENCH_FAILED,
      totalTokens: 0,
      iterations: [],
      keptCommits: [],
      error: baselineBench.error
    };
  }

  const baselineMetric = baselineBench.value;
  let bestMetric = baselineMetric;
  let bestSha = startSha;
  let noImproveCount = 0;
  let totalTokens = 0;
  const iterations = [];
  const keptCommits = [];
  let stopReason = RSI_STOP.MAX_ITERS;

  if (targetReached(baselineMetric, { goal, target })) {
    stopReason = RSI_STOP.TARGET_REACHED;
  } else {
    for (let iter = 1; iter <= maxIters; iter += 1) {
      if (deadlineMs != null && now() - startTime >= deadlineMs) {
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }
      if (budgetTokens != null && totalTokens >= budgetTokens) {
        stopReason = RSI_STOP.BUDGET_EXCEEDED;
        break;
      }

      const prompt = buildRsiPrompt({
        objective,
        goal,
        target,
        minDelta,
        baselineMetric,
        bestMetric,
        benchCommand,
        verifyCommand,
        protectedFiles,
        iterations,
        iteration: iter,
        maxIters
      });

      onProgress?.(`RSI iteration ${iter}/${maxIters} (${provider}) — current best ${formatNum(bestMetric)}`);
      const agentResult = await runAgent(prompt, { iteration: iter, provider });
      const tokens = turnTokens(agentResult?.usage) ?? 0;
      totalTokens += tokens;

      const replyText = String(agentResult?.rendered ?? agentResult?.stdout ?? agentResult?.text ?? "");
      if (replyText.includes("RSI_EXHAUSTED")) {
        git.revert();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "RSI_EXHAUSTED", note: "agent signaled exhausted" });
        stopReason = RSI_STOP.RSI_EXHAUSTED;
        break;
      }

      if (!agentResult || agentResult.exitCode !== 0) {
        git.revert();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "AGENT_FAILED", note: `exit ${agentResult?.exitCode ?? "?"}` });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const modified = changedFiles(baselineHashes, hashProtectedFiles(protectedFiles));
      if (modified.length > 0) {
        git.revert();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "PROTECTED_MODIFIED", note: modified.join(", ") });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const verify = await runVerify(verifyCommand);
      if (!verify || verify.exitCode !== 0) {
        git.revert();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "VERIFY_FAILED", note: `exit ${verify?.exitCode ?? "?"}` });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const bench = measureMetric(runBench, benchCommand, runs, parseOptions);
      if (!bench.ok) {
        git.revert();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "BENCH_FAILED", note: bench.error });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const candidate = bench.value;
      const deltaPct = baselineMetric !== 0 ? ((candidate - baselineMetric) / Math.abs(baselineMetric)) * 100 : null;
      if (isImprovement(candidate, bestMetric, { goal, minDelta })) {
        const before = bestMetric;
        const message = `perf(rsi): iter ${iter} (${formatNum(before)} -> ${formatNum(candidate)})`;
        const sha = git.commit(message);
        bestMetric = candidate;
        bestSha = sha;
        noImproveCount = 0;
        keptCommits.push({ iter, sha, before, after: candidate, message });
        iterations.push({ iter, metric: candidate, deltaPct, tokens, outcome: "KEPT", note: sha });
        if (targetReached(bestMetric, { goal, target })) {
          stopReason = RSI_STOP.TARGET_REACHED;
          break;
        }
      } else {
        git.revert();
        iterations.push({ iter, metric: candidate, deltaPct, tokens, outcome: "REVERTED", note: `best ${formatNum(bestMetric)}` });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) {
          stopReason = RSI_STOP.MAX_NO_IMPROVE;
          break;
        }
      }

      if (budgetTokens != null && totalTokens >= budgetTokens) {
        stopReason = RSI_STOP.BUDGET_EXCEEDED;
        break;
      }
      if (deadlineMs != null && now() - startTime >= deadlineMs) {
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }
    }
  }

  const deltaPct = baselineMetric !== 0 ? ((bestMetric - baselineMetric) / Math.abs(baselineMetric)) * 100 : null;
  return {
    objective,
    goal,
    target,
    benchCommand,
    verifyCommand,
    provider,
    startSha,
    bestSha,
    baselineMetric,
    bestMetric,
    deltaPct,
    stopReason,
    totalTokens,
    iterations,
    keptCommits
  };
}

export function renderRsiReport(result) {
  const lines = [
    "# RSI Optimization Report",
    "",
    `- **Stop reason:** ${result.stopReason}`,
    `- **Goal:** ${result.goal}${result.target != null ? ` (target: ${formatNum(result.target)})` : ""}`,
    `- **Baseline:** ${formatNum(result.baselineMetric)}`,
    `- **Best:** ${formatNum(result.bestMetric)} (${formatDeltaPct(result.baselineMetric, result.bestMetric)})`,
    `- **Total tokens:** ${result.totalTokens ?? 0}`,
    `- **Start SHA:** \`${result.startSha ?? "n/a"}\``,
    `- **Best SHA:** \`${result.bestSha ?? "n/a"}\``
  ];

  if (result.error) {
    lines.push("", "## Error", "", "```", String(result.error).trimEnd(), "```");
  }

  if (result.iterations?.length) {
    lines.push(
      "",
      "## Iterations",
      "",
      "| Iter | Metric | Delta | Tokens | Outcome | Note |",
      "| ---: | ---: | ---: | ---: | --- | --- |"
    );
    for (const row of result.iterations) {
      const delta = row.deltaPct == null ? "n/a" : `${row.deltaPct > 0 ? "+" : ""}${row.deltaPct.toFixed(2)}%`;
      lines.push(`| ${row.iter} | ${formatNum(row.metric)} | ${delta} | ${row.tokens ?? 0} | ${row.outcome} | ${row.note ?? ""} |`);
    }
  }

  if (result.keptCommits?.length) {
    lines.push("", "## Kept Commits", "");
    for (const commit of result.keptCommits) {
      lines.push(`- \`${commit.sha}\` — ${commit.message}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
