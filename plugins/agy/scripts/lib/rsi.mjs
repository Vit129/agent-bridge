import fs from "node:fs";
import path from "node:path";
import { changedFiles, tailText } from "./handoff.mjs";
import { turnTokens } from "./team-budget.mjs";

export const RSI_STOP = {
  TARGET_REACHED: "TARGET_REACHED",
  MAX_ITERS: "MAX_ITERS",
  MAX_NO_IMPROVE: "MAX_NO_IMPROVE",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  DEADLINE_EXCEEDED: "DEADLINE_EXCEEDED",
  RSI_EXHAUSTED: "RSI_EXHAUSTED",
  BRANCH_CHANGED: "BRANCH_CHANGED",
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

// Reject booleans, empty/whitespace strings, arrays, and objects that Number() coerces to 0 or 1.
function toStrictFiniteNumber(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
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
    const num = toStrictFiniteNumber(raw);
    if (num === null) {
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
    const num = toStrictFiniteNumber(captured);
    if (num === null) {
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

function splitCommandSegments(command) {
  const segments = [];
  let tokens = [];
  let current = "";
  let quote = null;
  let escaped = false;

  const pushToken = () => {
    if (current.length > 0) {
      tokens.push(current);
      current = "";
    }
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      tokens = [];
    }
  };

  const text = String(command ?? "");
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      pushSegment();
      continue;
    }
    if ((ch === "&" && text[i + 1] === "&") || (ch === "|" && text[i + 1] === "|")) {
      pushSegment();
      i += 1;
      continue;
    }
    if (ch === "|") {
      pushSegment();
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    current += ch;
  }
  pushSegment();
  return segments;
}

function isRedirectOperator(token) {
  return /^(?:\d*>>?|\d*<|&>>?|>&\d+)$/.test(token);
}

function readPackageScripts(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    return pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
  } catch {
    return {};
  }
}

function resolveInsideRoot(root, baseDir, candidate) {
  if (!candidate || candidate.includes("\0")) return null;
  const resolved = path.resolve(baseDir, candidate);
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return { resolved, rel: rel.replace(/\\/g, "/") };
}

// Identifies existing repository files referenced by a shell command (including
// scripts reached via `npm test` / `npm run <name>`). Never protects directories.
export function extractProtectedFilesFromCommand(root, command) {
  const realRoot = path.resolve(root);
  const found = new Set();
  const visitedScripts = new Set();

  const tryAddFile = (baseDir, rawToken) => {
    const target = resolveInsideRoot(realRoot, baseDir, rawToken);
    if (!target) return;
    try {
      if (fs.statSync(target.resolved).isFile()) found.add(target.rel);
    } catch {
      // does not exist
    }
  };

  const scan = (cmd, initialDir) => {
    let curDir = initialDir;
    for (const tokens of splitCommandSegments(cmd)) {
      let i = 0;
      while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || tokens[i] === "env")) {
        i += 1;
      }
      const cmdToken = tokens[i];
      if (!cmdToken) continue;

      if (cmdToken === "cd" && tokens[i + 1]) {
        const nextDir = resolveInsideRoot(realRoot, curDir, tokens[i + 1]);
        if (nextDir) {
          try {
            if (fs.statSync(nextDir.resolved).isDirectory()) curDir = nextDir.resolved;
          } catch {
            // ignore missing dir
          }
        }
        continue;
      }

      if (cmdToken === "npm" || cmdToken === "npm.cmd") {
        let idx = i + 1;
        let npmDir = curDir;
        while (idx < tokens.length && tokens[idx].startsWith("-")) {
          if ((tokens[idx] === "--prefix" || tokens[idx] === "-C") && tokens[idx + 1]) {
            const p = resolveInsideRoot(realRoot, curDir, tokens[idx + 1]);
            if (p) npmDir = p.resolved;
            idx += 2;
          } else {
            idx += 1;
          }
        }
        const sub = tokens[idx];
        let scriptName = null;
        if (sub === "test" || sub === "t" || sub === "tst") {
          scriptName = "test";
        } else if (sub === "run" || sub === "run-script") {
          scriptName = tokens[idx + 1] ?? null;
        }
        if (scriptName) {
          const scripts = readPackageScripts(npmDir);
          for (const key of [`pre${scriptName}`, scriptName, `post${scriptName}`]) {
            const scriptCmd = scripts[key];
            const visitKey = `${npmDir}\0${key}`;
            if (typeof scriptCmd === "string" && scriptCmd.trim() && !visitedScripts.has(visitKey)) {
              visitedScripts.add(visitKey);
              scan(scriptCmd, npmDir);
            }
          }
        }
      }

      let skipNext = false;
      for (let j = i; j < tokens.length; j += 1) {
        const tok = tokens[j];
        if (skipNext) {
          skipNext = false;
          continue;
        }
        if (isRedirectOperator(tok)) {
          skipNext = true;
          continue;
        }
        if (/^(?:\d*>>?|\d*<|&>>?)/.test(tok)) {
          continue;
        }
        if (tok === "--") continue;
        tryAddFile(curDir, tok);
        const eqIdx = tok.indexOf("=");
        if (eqIdx > 0 && eqIdx < tok.length - 1) {
          tryAddFile(curDir, tok.slice(eqIdx + 1));
        }
      }
    }
  };

  scan(command, realRoot);
  return [...found].sort();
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

function capTimeout(configuredMs, remainingMs) {
  if (remainingMs == null) return configuredMs;
  if (configuredMs == null) return Math.max(1, remainingMs);
  return Math.max(1, Math.min(configuredMs, remainingMs));
}

async function measureMetric(runBench, benchCommand, runs, parseOptions, { remainingMs, benchTimeoutMs } = {}) {
  const values = [];
  for (let i = 0; i < runs; i += 1) {
    const rem = remainingMs ? remainingMs() : null;
    if (rem != null && rem <= 0) {
      return { ok: false, deadlineExceeded: true, error: "Deadline exceeded before benchmark run." };
    }
    const timeoutMs = capTimeout(benchTimeoutMs, rem);
    const bench = await runBench(benchCommand, i, timeoutMs != null ? { timeoutMs } : undefined);
    if (bench?.timedOut && rem != null && (remainingMs() <= 0 || rem <= (benchTimeoutMs ?? Infinity))) {
      return { ok: false, deadlineExceeded: true, error: "Deadline exceeded during benchmark run." };
    }
    if (!bench || bench.exitCode !== 0) {
      return { ok: false, error: `Benchmark failed (exit ${bench?.exitCode ?? "?"}): ${tailText(bench?.output ?? bench?.stdout ?? "", 400)}` };
    }
    try {
      const value = parseMetric(bench.stdout ?? "", parseOptions);
      values.push(value);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const detail = tailText(bench.output ?? bench.stdout ?? "", 400).trim();
      return { ok: false, error: detail ? `${msg}\n${detail}` : msg };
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
  verifyTimeoutMs = null,
  benchTimeoutMs = null,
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
  const remainingMs = () => (deadlineMs == null ? null : deadlineMs - (now() - startTime));
  const startSha = git.headSha();
  const startBranch = git.branch ? git.branch() : null;
  const branchChanged = () => startBranch != null && git.branch && git.branch() !== startBranch;
  const baselineHashes = hashProtectedFiles(protectedFiles);

  const makeBranchError = () => {
    const current = git.branch();
    return `Branch changed from "${startBranch}" to "${current}"; refusing to reset or commit on another branch.`;
  };

  const baseResult = (overrides) => ({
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
    totalTokens: 0,
    iterations: [],
    keptCommits: [],
    ...overrides
  });

  onProgress?.(`Running baseline verify: ${verifyCommand}`);
  const baseVerifyRem = remainingMs();
  if (baseVerifyRem != null && baseVerifyRem <= 0) {
    return baseResult({ stopReason: RSI_STOP.DEADLINE_EXCEEDED, error: "Deadline exceeded before baseline verify." });
  }
  const baseVerifyTimeout = capTimeout(verifyTimeoutMs, baseVerifyRem);
  const baselineVerify = await runVerify(verifyCommand, baseVerifyTimeout != null ? { timeoutMs: baseVerifyTimeout } : undefined);
  if (branchChanged()) {
    return baseResult({ stopReason: RSI_STOP.BRANCH_CHANGED, error: makeBranchError() });
  }
  if (baselineVerify?.timedOut && baseVerifyRem != null && (remainingMs() <= 0 || baseVerifyRem <= (verifyTimeoutMs ?? Infinity))) {
    git.discardArtifacts?.(startSha);
    return baseResult({ stopReason: RSI_STOP.DEADLINE_EXCEEDED, error: "Deadline exceeded during baseline verify." });
  }
  if (!baselineVerify || baselineVerify.exitCode !== 0) {
    git.discardArtifacts?.(startSha);
    return baseResult({ stopReason: RSI_STOP.BASELINE_VERIFY_FAILED, error: tailText(baselineVerify?.output ?? "", 1000) });
  }

  onProgress?.(`Running baseline benchmark (${runs} run(s)): ${benchCommand}`);
  const baselineBench = await measureMetric(runBench, benchCommand, runs, parseOptions, { remainingMs, benchTimeoutMs });
  if (branchChanged()) {
    return baseResult({ stopReason: RSI_STOP.BRANCH_CHANGED, error: makeBranchError() });
  }
  // Discard artifacts from baseline verify/benchmark before the first agent turn.
  git.discardArtifacts?.(startSha);
  if (baselineBench.deadlineExceeded) {
    return baseResult({ stopReason: RSI_STOP.DEADLINE_EXCEEDED, error: baselineBench.error });
  }
  if (!baselineBench.ok) {
    return baseResult({ stopReason: RSI_STOP.BASELINE_BENCH_FAILED, error: baselineBench.error });
  }

  const baselineMetric = baselineBench.value;
  let bestMetric = baselineMetric;
  let bestSha = startSha;
  let noImproveCount = 0;
  let totalTokens = 0;
  const iterations = [];
  const keptCommits = [];
  let stopReason = RSI_STOP.MAX_ITERS;
  let error = null;

  if (targetReached(baselineMetric, { goal, target })) {
    stopReason = RSI_STOP.TARGET_REACHED;
  } else {
    for (let iter = 1; iter <= maxIters; iter += 1) {
      const iterRem = remainingMs();
      if (iterRem != null && iterRem <= 0) {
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
      const controller = iterRem != null ? new AbortController() : null;
      let deadlineFired = false;
      const timer = iterRem != null
        ? setTimeout(() => {
            deadlineFired = true;
            controller.abort(new Error("RSI deadline exceeded"));
          }, Math.max(0, iterRem))
        : null;

      let agentResult = null;
      try {
        agentResult = await runAgent(prompt, {
          iteration: iter,
          provider,
          ...(controller ? { signal: controller.signal } : {})
        });
      } catch (err) {
        if (deadlineFired || controller?.signal.aborted || (deadlineMs != null && remainingMs() <= 0)) {
          deadlineFired = true;
        } else {
          throw err;
        }
      } finally {
        if (timer != null) clearTimeout(timer);
      }

      const tokens = turnTokens(agentResult?.usage) ?? 0;
      totalTokens += tokens;

      if (branchChanged()) {
        error = makeBranchError();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "BRANCH_CHANGED", note: error });
        stopReason = RSI_STOP.BRANCH_CHANGED;
        break;
      }

      const hitDeadline = deadlineFired || Boolean(controller?.signal.aborted) || (deadlineMs != null && remainingMs() <= 0);
      if (hitDeadline) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "DEADLINE_EXCEEDED", note: "deadline reached during agent run" });
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }

      const replyText = String(agentResult?.rendered ?? agentResult?.stdout ?? agentResult?.text ?? "");
      const exhausted = replyText.includes("RSI_EXHAUSTED");

      if (!agentResult || agentResult.exitCode !== 0) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "AGENT_FAILED", note: `exit ${agentResult?.exitCode ?? "?"}` });
        if (exhausted) { stopReason = RSI_STOP.RSI_EXHAUSTED; break; }
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const modified = changedFiles(baselineHashes, hashProtectedFiles(protectedFiles));
      if (modified.length > 0) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "PROTECTED_MODIFIED", note: modified.join(", ") });
        if (exhausted) { stopReason = RSI_STOP.RSI_EXHAUSTED; break; }
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      // Stage the agent's work before verify/benchmark so their artifacts are never committed.
      const staged = git.stageChanges ? git.stageChanges(bestSha) : { hasChanges: true };
      if (!staged.hasChanges) {
        if (exhausted) {
          git.revert(bestSha);
          iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "RSI_EXHAUSTED", note: "agent signaled exhausted" });
          stopReason = RSI_STOP.RSI_EXHAUSTED;
          break;
        }
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "NO_CHANGE", note: "no diff against best SHA" });
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const verifyRem = remainingMs();
      if (verifyRem != null && verifyRem <= 0) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "DEADLINE_EXCEEDED", note: "deadline reached before verify" });
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }
      const verifyTimeout = capTimeout(verifyTimeoutMs, verifyRem);
      const verify = await runVerify(verifyCommand, verifyTimeout != null ? { timeoutMs: verifyTimeout } : undefined);
      if (branchChanged()) {
        error = makeBranchError();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "BRANCH_CHANGED", note: error });
        stopReason = RSI_STOP.BRANCH_CHANGED;
        break;
      }
      if (verify?.timedOut && verifyRem != null && (remainingMs() <= 0 || verifyRem <= (verifyTimeoutMs ?? Infinity))) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "DEADLINE_EXCEEDED", note: "deadline reached during verify" });
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }
      if (!verify || verify.exitCode !== 0) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "VERIFY_FAILED", note: `exit ${verify?.exitCode ?? "?"}` });
        if (exhausted) { stopReason = RSI_STOP.RSI_EXHAUSTED; break; }
        noImproveCount += 1;
        if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
        if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
        continue;
      }

      const bench = await measureMetric(runBench, benchCommand, runs, parseOptions, { remainingMs, benchTimeoutMs });
      if (branchChanged()) {
        error = makeBranchError();
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "BRANCH_CHANGED", note: error });
        stopReason = RSI_STOP.BRANCH_CHANGED;
        break;
      }
      if (bench.deadlineExceeded) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "DEADLINE_EXCEEDED", note: bench.error });
        stopReason = RSI_STOP.DEADLINE_EXCEEDED;
        break;
      }
      if (!bench.ok) {
        git.revert(bestSha);
        iterations.push({ iter, metric: null, deltaPct: null, tokens, outcome: "BENCH_FAILED", note: bench.error });
        if (exhausted) { stopReason = RSI_STOP.RSI_EXHAUSTED; break; }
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
        let sha;
        try {
          sha = git.commit(message);
        } catch (commitErr) {
          git.revert(bestSha);
          const note = commitErr instanceof Error ? commitErr.message : String(commitErr);
          iterations.push({ iter, metric: candidate, deltaPct, tokens, outcome: "COMMIT_FAILED", note });
          if (exhausted) { stopReason = RSI_STOP.RSI_EXHAUSTED; break; }
          noImproveCount += 1;
          if (noImproveCount >= maxNoImprove) { stopReason = RSI_STOP.MAX_NO_IMPROVE; break; }
          if (budgetTokens != null && totalTokens >= budgetTokens) { stopReason = RSI_STOP.BUDGET_EXCEEDED; break; }
          continue;
        }
        // Discard any untracked/modified artifacts left behind by verify/benchmark.
        git.discardArtifacts?.(sha);
        bestMetric = candidate;
        bestSha = sha;
        noImproveCount = 0;
        keptCommits.push({ iter, sha, before, after: candidate, message });
        iterations.push({ iter, metric: candidate, deltaPct, tokens, outcome: "KEPT", note: exhausted ? `${sha}; RSI_EXHAUSTED` : sha });
        if (targetReached(bestMetric, { goal, target })) {
          stopReason = RSI_STOP.TARGET_REACHED;
          break;
        }
        if (exhausted) {
          stopReason = RSI_STOP.RSI_EXHAUSTED;
          break;
        }
      } else {
        git.revert(bestSha);
        iterations.push({ iter, metric: candidate, deltaPct, tokens, outcome: "REVERTED", note: exhausted ? `best ${formatNum(bestMetric)}; RSI_EXHAUSTED` : `best ${formatNum(bestMetric)}` });
        if (exhausted) {
          stopReason = RSI_STOP.RSI_EXHAUSTED;
          break;
        }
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
    keptCommits,
    ...(error ? { error } : {})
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
