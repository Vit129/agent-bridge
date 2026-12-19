import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { resolveAgyModelEx } from "./agy-models.mjs";
import { loadModelPolicy, policyForWork, workForKind } from "./model-policy.mjs";
import { binaryAvailable } from "./process.mjs";
import { classifyQuotaError, recordCooldown, resolveAgyPool } from "./quota-state.mjs";
import { parseAgyJsonOutput, progressFromStreamLine } from "./usage.mjs";

export const RECURSION_GUARD_ENV = "CC_PLUGIN_AGY_ACTIVE";

// Guards Claude->agy->Claude->agy loops; unset on agy children so agy->Claude remains allowed.
export function assertNotRecursiveAgy(env = process.env) {
  if (env?.[RECURSION_GUARD_ENV] === "1") {
    throw new Error(`Blocked recursive agy invocation (${RECURSION_GUARD_ENV}=1).`);
  }
}

export function resolveEffectivePrompt(prompt, options = {}) {
  return prompt || (options.resumeLast ? "Continue." : "");
}

export function formatStreamJsonPrompt(prompt) {
  return `${JSON.stringify({ event: "user", message: { role: "user", content: String(prompt) } })}\n`;
}

const HOMEBREW_PREFIXES = ["/opt/homebrew/bin", "/usr/local/bin"];

// Resolve agy from PATH first, then from the places package managers link it.
// Hook and IDE processes often run with a trimmed PATH; treating that as
// "not installed" sent assistants to the vendor installer on machines where
// the CLI was already present.
// The shell's own lookup (`command -v agy`) runs first. The fixed install paths
// below are a fallback for a trimmed PATH in hook and IDE processes.
function commandVPath() {
  const r = spawnSync("sh", ["-c", "command -v agy"], { encoding: "utf8" });
  const found = r.status === 0 ? r.stdout.trim() : "";
  return found && path.isAbsolute(found) ? found : null;
}

// A child killed by a signal has status null. Count it as a failure, not success.
export function exitCodeOf(result) {
  if (result.error) return 1;
  if (typeof result.status === "number") return result.status;
  return result.signal ? 1 : 0;
}

export function withSignalNote(stderr, signal) {
  if (!signal) return stderr;
  const sep = stderr && !stderr.endsWith("\n") ? "\n" : "";
  return `${stderr}${sep}agy was terminated by signal ${signal}.\n`;
}

export function resolveAgyBinary() {
  const onPath = commandVPath();
  if (onPath) return onPath;
  const dirs = [
    ...(process.env.PATH || "").split(path.delimiter),
    ...HOMEBREW_PREFIXES,
    path.join(os.homedir(), ".local", "bin")
  ];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "agy");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

// agy updates itself in the background (no setting disables it) and the
// vendor installer puts it in ~/.local/bin, where that updater owns it. A
// Homebrew cask fights the updater: each self-update replaces the cask's
// symlink with a plain binary and the next `brew upgrade` fails to link.
export function installHint() {
  return "curl -fsSL https://antigravity.google/cli/install.sh | bash";
}

function agyCommand() {
  return resolveAgyBinary() ?? "agy";
}

export function getAgyAvailability(cwd) {
  const result = binaryAvailable(agyCommand(), ["--version"], { cwd });
  if (result.available) {
    return { available: true, detail: `agy ${result.detail}` };
  }
  return result;
}

export function getAgyAuthStatus(cwd) {
  const avail = getAgyAvailability(cwd);
  if (!avail.available) {
    return { loggedIn: false, detail: "agy not installed" };
  }
  // agy 1.5.x has no auth status command, so login is not checked. null means "not verified".
  return {
    loggedIn: null,
    detail: "agy is installed; login is not checked (agy has no auth status command). If a task fails with an auth error, run `agy` once interactively to log in."
  };
}

// Legacy effort-named tiers map to the executor (middle) tier at that effort;
// big/middle/small map directly to the resolver tiers.
const LEGACY_TIER_EFFORTS = new Set(["low", "medium", "high"]);
export const VALID_TIERS = ["low", "medium", "high", "big", "middle", "small"];
// User env overrides of the model: by tier, except code-complex which keeps its own variable.
export const TIER_ENV_OVERRIDES = {
  big: "AGY_MODEL_LARGE",
  middle: "AGY_MODEL_MEDIUM",
  small: "AGY_MODEL_SMALL"
};
export const WORK_ENV_OVERRIDES = {
  "code-complex": "AGY_MODEL_HIGH"
};

function buildResolverOptions({ env = process.env, settings, models, listModels, nowSec, warn, policy } = {}) {
  return {
    env,
    listModels: listModels ?? (() => runAgyModels(undefined, { env, timeout: 10000 })),
    ...(settings !== undefined ? { settings } : {}),
    ...(models !== undefined ? { models } : {}),
    ...(nowSec !== undefined ? { nowSec } : {}),
    ...(warn !== undefined ? { warn } : {}),
    ...(policy !== undefined ? { policy } : {})
  };
}

// A selected family that is gone stops the run: starting agy without --model would use its own default model.
function resolveOrStop(tier, effort, resolverOpts) {
  const res = resolveAgyModelEx(tier, effort, resolverOpts);
  if (res.status === "vanished") throw new Error(res.message);
  return res;
}

export function resolveTierModel(tier, model, options = {}) {
  if (!tier) return model ?? null;
  if (model) throw new Error("Choose either --tier or --model.");
  if (!VALID_TIERS.includes(tier)) {
    throw new Error(`Unknown --tier "${tier}". Valid values: ${VALID_TIERS.join(", ")}`);
  }
  const resolverOpts = buildResolverOptions(options);
  if (LEGACY_TIER_EFFORTS.has(tier)) {
    return resolveOrStop("middle", options.effort ?? tier, resolverOpts).modelId;
  }
  return resolveOrStop(tier, options.effort ?? null, resolverOpts).modelId;
}

// Picks the model and effort for one run. Order: an explicit --model / --tier / --effort, then the
// AGY_MODEL_* env, then the policy file for the kind of work (never the prompt length).
// modelSource: explicit | env | app | none.
export function selectAgyModel({
  kind = "task",
  work = null,
  deep = false,
  model = null,
  tier = null,
  effort = null,
  env = process.env,
  policy,
  settings,
  models,
  listModels,
  nowSec,
  warn
} = {}) {
  const loaded = policy ?? loadModelPolicy({ env, warn }).policy;
  const resolverOpts = buildResolverOptions({ env, settings, models, listModels, nowSec, warn, policy: loaded });
  if (tier) {
    return { model: resolveTierModel(tier, model, { ...resolverOpts, effort }), tier, work: null, effort: null, auto: false, modelSource: "app" };
  }
  const name = work ?? workForKind(kind, { deep });
  const entry = policyForWork(loaded, name);
  if (model) {
    return { model, tier: "explicit", work: name, effort: effort ?? entry.effort, auto: false, modelSource: "explicit" };
  }
  const envModel = env[WORK_ENV_OVERRIDES[name] ?? TIER_ENV_OVERRIDES[entry.tier]];
  if (envModel) {
    return { model: envModel, tier: entry.tier, work: name, effort: effort ?? entry.effort, auto: true, modelSource: "env" };
  }
  const res = resolveOrStop(entry.tier, effort, { ...resolverOpts, defaultEffort: entry.effort });
  return { model: res.modelId, tier: entry.tier, work: name, effort: res.effort, auto: true, modelSource: res.modelId ? "app" : "none" };
}

export function buildAgyArgs(prompt, options = {}) {
  if (options.sandbox) throw new Error("--sandbox is no longer supported for delegation; remove --sandbox and specify read-only behavior in the prompt if needed.");
  const args = ["--dangerously-skip-permissions"];

  if (options.resumeLast) {
    args.push("--continue");
  }

  if (options.conversation) {
    args.push("--conversation", options.conversation);
  }

  if (options.model) {
    args.push("--model", options.model);
  }

  if (options.effort) {
    args.push("--effort", options.effort);
  }

  if (options.newProject) {
    args.push("--new-project");
  } else if (options.project) {
    args.push("--project", options.project);
  }

  for (const dir of options.addDirs ?? []) {
    args.push("--add-dir", dir);
  }

  if (options.logFile) {
    args.push("--log-file", options.logFile);
  }

  if (options.printTimeout) {
    args.push("--print-timeout", options.printTimeout);
  }

  const effectivePrompt = resolveEffectivePrompt(prompt, options);
  if (effectivePrompt) {
    // Pass the prompt over stdin as stream-json rather than argv so it is not
    // exposed in process listings (`ps`) and cannot hit OS E2BIG limits.
    args.push("--input-format", "stream-json", "--output-format", "stream-json");
  }

  return args;
}

function recordAgyQuotaCooldownIfNeeded(result, options = {}) {
  const errText = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  if (result.exitCode !== 0 && classifyQuotaError(errText)) {
    const pool = resolveAgyPool(options.model ?? "");
    try {
      recordCooldown("agy", pool, { reason: result.stderr || result.stdout, env: options.env });
    } catch {
      // Never fail task reporting if cooldown cache write fails
    }
    return { ...result, quotaError: true };
  }
  return result;
}

function appendParsedError(stderr, parsed) {
  if (!parsed?.error || stderr.includes(parsed.error)) return stderr;
  const sep = stderr && !stderr.endsWith("\n") ? "\n" : "";
  return `${stderr}${sep}${parsed.error}\n`;
}

// The stream's result event carries token usage; `stdout` is unwrapped back to the
// plain reply so callers that render text keep working.
function unwrapJsonResult(result, options) {
  const parsed = parseAgyJsonOutput(result.stdout);
  if (!parsed) return recordAgyQuotaCooldownIfNeeded({ ...result, usage: null, conversationId: null }, options);
  return recordAgyQuotaCooldownIfNeeded({
    ...result,
    stdout: parsed.response,
    stderr: appendParsedError(result.stderr, parsed),
    conversationId: parsed.conversationId,
    usage: {
      model: options.model ?? null,
      effort: options.effort ?? null,
      agyStatus: parsed.status,
      finishedReason: parsed.finishedReason,
      durationSeconds: parsed.durationSeconds,
      numTurns: parsed.numTurns,
      tokens: parsed.tokens
    }
  }, options);
}

export async function runAgyTask(cwd, prompt, options = {}) {
  const env = options.env ?? process.env;
  assertNotRecursiveAgy(env);
  const jsonOutput = options.jsonOutput ?? true;
  const effectivePrompt = resolveEffectivePrompt(prompt, options);
  const args = buildAgyArgs(prompt, { ...options, jsonOutput });

  if (!args.length) {
    throw new Error("No prompt or action provided for agy.");
  }

  return new Promise((resolve) => {
    const child = spawn(agyCommand(), args, {
      cwd: cwd || process.cwd(),
      // Claude's companion has already made the quota decision for this delegation.
      env: options.routeOff || env.CLAUDECODE ? { ...env, CC_PLUGIN_AGY_ROUTE: "off" } : env,
      stdio: [effectivePrompt ? "pipe" : "ignore", "pipe", "pipe"]
    });

    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });

    if (effectivePrompt && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE if agy exits before reading stdin; close handler reports status/stderr.
      });
      child.stdin.end(formatStreamJsonPrompt(effectivePrompt));
    }

    let stdout = "";
    let stderr = "";
    let pendingLine = "";

    child.stdout.on("data", (chunk) => {
      const s = chunk.toString();
      stdout += s;
      if (!jsonOutput) {
        options.onProgress?.({ message: s.trim().split("\n")[0] ?? "" });
        return;
      }
      const lines = (pendingLine + s).split("\n");
      pendingLine = lines.pop();
      for (const line of lines) {
        const message = progressFromStreamLine(line);
        if (message) options.onProgress?.({ message });
      }
    });

    child.stderr.on("data", (chunk) => {
      const s = chunk.toString();
      stderr += s;
      if (jsonOutput) options.onProgress?.({ message: s.trim().split("\n")[0] ?? "" });
    });

    child.on("error", (error) => {
      resolve({ exitCode: 1, stdout, stderr: error.message, usage: null, conversationId: null });
    });

    child.on("close", (code, signal) => {
      const raw = { exitCode: exitCodeOf({ status: code, signal }), stdout, stderr: withSignalNote(stderr, signal) };
      if (jsonOutput) {
        resolve(unwrapJsonResult(raw, options));
        return;
      }
      const parsed = effectivePrompt ? parseAgyJsonOutput(raw.stdout) : null;
      const unwrapped = parsed
        ? { ...raw, stdout: parsed.response, stderr: appendParsedError(raw.stderr, parsed) }
        : raw;
      resolve(recordAgyQuotaCooldownIfNeeded({ ...unwrapped, usage: null, conversationId: null }, options));
    });
  });
}

export function runAgyTaskSync(cwd, prompt, options = {}) {
  const env = options.env ?? process.env;
  assertNotRecursiveAgy(env);
  const effectivePrompt = resolveEffectivePrompt(prompt, options);
  const args = buildAgyArgs(prompt, options);

  const result = spawnSync(agyCommand(), args, {
    cwd: cwd || process.cwd(),
    env,
    input: effectivePrompt ? formatStreamJsonPrompt(effectivePrompt) : undefined,
    encoding: "utf8",
    timeout: options.timeout
  });

  if (result.error?.code === "ETIMEDOUT") {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "agy task timed out.",
      timedOut: true
    };
  }

  const rawStdout = result.stdout ?? "";
  const parsed = effectivePrompt ? parseAgyJsonOutput(rawStdout) : null;
  const rawStderr = withSignalNote(result.stderr ?? "", result.signal);

  return {
    exitCode: exitCodeOf(result),
    stdout: parsed ? parsed.response : rawStdout,
    stderr: appendParsedError(rawStderr, parsed),
    timedOut: false
  };
}

export function runAgyModels(cwd, options = {}) {
  const result = spawnSync(agyCommand(), ["models"], {
    cwd: cwd || process.cwd(),
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: options.timeout
  });

  return {
    exitCode: exitCodeOf(result),
    stdout: result.stdout ?? "",
    stderr: withSignalNote(result.stderr ?? "", result.signal),
    error: result.error ?? null
  };
}

export function runAgyAgents(cwd, options = {}) {
  const result = spawnSync(agyCommand(), ["agents"], {
    cwd: cwd || process.cwd(),
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: options.timeout
  });

  return {
    exitCode: exitCodeOf(result),
    stdout: result.stdout ?? "",
    stderr: withSignalNote(result.stderr ?? "", result.signal),
    error: result.error ?? null
  };
}

export function runAgyChangelog(cwd, options = {}) {
  const result = spawnSync(agyCommand(), ["changelog"], {
    cwd: cwd || process.cwd(),
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: options.timeout
  });

  return {
    exitCode: exitCodeOf(result),
    stdout: result.stdout ?? "",
    stderr: withSignalNote(result.stderr ?? "", result.signal),
    error: result.error ?? null
  };
}
