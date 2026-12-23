import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { claudeModelForTier, loadModelPolicy, policyForWork, workForKind } from "./model-policy.mjs";
import { classifyQuotaError, recordCooldown } from "./quota-state.mjs";

export const RECURSION_GUARD_ENV = "CC_PLUGIN_AGY_ACTIVE";
const DEFAULT_READONLY_TOOLS = "Read,Grep,Glob";

// Env overrides of the model, by tier (CC_MODEL_*).
const CC_ENV_BY_TIER = { big: "CC_MODEL_LARGE", middle: "CC_MODEL_MEDIUM", small: "CC_MODEL_SMALL" };

// Picks the model and effort for one run. Order: an explicit --model / --effort, then the CC_MODEL_* env
// (model only), then the policy file for the kind of work (never the prompt length). Model and effort are
// overridden independently.
export function selectClaudeModel({
  kind = "ask",
  work = null,
  deep = false,
  edit = false,
  model = null,
  effort = null,
  env = process.env,
  policy
} = {}) {
  const loaded = policy ?? loadModelPolicy({ env }).policy;
  const name = work ?? workForKind(kind, { deep, edit });
  const entry = policyForWork(loaded, name);
  const picked = model || env[CC_ENV_BY_TIER[entry.tier]] || claudeModelForTier(loaded, entry.tier);
  return {
    model: picked,
    effort: effort ?? entry.effort,
    tier: model ? "explicit" : entry.tier,
    work: name,
    auto: !model
  };
}

const DESKTOP_CLAUDE_DIR = path.join(os.homedir(), "Library", "Application Support", "Claude", "claude-code");

function semverParts(v) {
  return v.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
}

function compareSemver(a, b) {
  const pa = semverParts(a);
  const pb = semverParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// Claude Desktop bundles its own claude under <base>/<ver>/<hash>/claude.app/Contents/MacOS/claude.
export function findDesktopClaudeBinary(baseDir = DESKTOP_CLAUDE_DIR) {
  let versions;
  try {
    versions = fs.readdirSync(baseDir).sort(compareSemver).reverse();
  } catch {
    return null;
  }
  for (const ver of versions) {
    let hashes;
    try {
      hashes = fs.readdirSync(path.join(baseDir, ver)).sort();
    } catch {
      continue;
    }
    for (const hash of hashes) {
      const bin = path.join(baseDir, ver, hash, "claude.app", "Contents", "MacOS", "claude");
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

export function resolveClaudeBinary(env = process.env, { desktopDir, platform = process.platform, homeDir } = {}) {
  if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
  const home = homeDir ?? os.homedir();
  if (platform === "win32") {
    const pathDirs = (env.PATH || env.Path || "").split(";").filter(Boolean);
    const localBin = path.join(env.USERPROFILE || home, ".local", "bin");
    const npmDirs = [
      env.npm_config_prefix,
      env.APPDATA ? path.join(env.APPDATA, "npm") : null
    ].filter(Boolean);
    const candidates = [
      ...pathDirs.flatMap((dir) => [path.join(dir, "claude.exe"), path.join(dir, "claude.cmd")]),
      path.join(localBin, "claude.exe"),
      path.join(localBin, "claude.cmd"),
      path.join(localBin, "claude"),
      ...npmDirs.flatMap((dir) => [path.join(dir, "claude.cmd"), path.join(dir, "claude.exe")])
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return findDesktopClaudeBinary(desktopDir) ?? "claude";
  }
  const candidates = [
    path.join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude"
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return findDesktopClaudeBinary(desktopDir) ?? "claude";
}

// CLAUDE_CODE_ENTRYPOINT is set by Claude Code ("cli" in a terminal); anything else is reported as-is.
export function describeSurface(env = process.env) {
  const entrypoint = env.CLAUDE_CODE_ENTRYPOINT || null;
  const surface = !entrypoint ? "unknown" : /desktop/i.test(entrypoint) ? "desktop" : entrypoint;
  return { surface, entrypoint };
}

export function buildClaudeArgs(options = {}) {
  const args = ["-p", "--output-format", "json"];

  // Keep throwaway one-shots off disk unless resuming or explicitly persisting for multi-turn.
  if (options.resume) {
    args.push("--resume", String(options.resume));
  } else if (!options.persist) {
    args.push("--no-session-persistence");
  }

  if (!options.withMcp) {
    args.push("--strict-mcp-config");
  }
  // Opt-in lean run: no user/project/local settings (hooks, memory, extra rules), a smaller prompt floor.
  if (options.lean) {
    args.push("--setting-sources", "");
  }
  if (options.model) {
    args.push("--model", options.model);
  }
  if (options.effort) {
    args.push("--effort", options.effort);
  }

  if (options.noTools) {
    args.push("--tools", "");
  } else if (options.edit) {
    args.push("--permission-mode", "acceptEdits");
  } else {
    args.push("--tools", options.tools ?? DEFAULT_READONLY_TOOLS);
  }

  return args;
}

export function normalizeClaudeUsage(rawUsage, meta = {}) {
  if (!rawUsage && !meta.durationMs && !meta.totalCostUsd) return null;
  const u = rawUsage ?? {};
  const inputTokens = Number(u.input_tokens) || 0;
  const outputTokens = Number(u.output_tokens) || 0;
  const cacheReadTokens = Number(u.cache_read_input_tokens ?? u.cache_read_tokens) || 0;
  const cacheCreateTokens = Number(u.cache_creation_input_tokens ?? u.cache_creation_tokens) || 0;
  return {
    model: meta.model ?? null,
    effort: meta.effort ?? null,
    durationSeconds: meta.durationMs ? Number(meta.durationMs) / 1000 : 0,
    numTurns: Number(meta.numTurns) || 1,
    totalCostUsd: typeof meta.totalCostUsd === "number" ? meta.totalCostUsd : null,
    tokens: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cache_read_tokens: cacheReadTokens,
      cache_creation_tokens: cacheCreateTokens,
      total_tokens: inputTokens + outputTokens + cacheReadTokens + cacheCreateTokens
    }
  };
}

export function parseClaudeJsonOutput(stdout = "", meta = {}) {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed);
    const resultText = typeof obj.result === "string" ? obj.result : "";
    const isError = Boolean(obj.is_error);
    return {
      result: resultText,
      isError,
      sessionId: obj.session_id ?? null,
      usage: normalizeClaudeUsage(obj.usage, {
        model: meta.model,
        effort: meta.effort,
        durationMs: obj.duration_ms,
        numTurns: obj.num_turns,
        totalCostUsd: obj.total_cost_usd
      }),
      totalCostUsd: obj.total_cost_usd ?? null,
      durationMs: obj.duration_ms ?? null,
      raw: obj
    };
  } catch {
    return null;
  }
}

export function runClaudeAvailability(env = process.env) {
  const bin = resolveClaudeBinary(env);
  const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5000, env });
  return {
    available: res.status === 0,
    binary: bin,
    version: (res.stdout || "").trim() || null
  };
}

export async function runClaudePrompt(prompt, options = {}) {
  const env = options.env ?? process.env;
  if (env[RECURSION_GUARD_ENV] === "1") {
    throw new Error("Blocked recursive claude invocation (CC_PLUGIN_AGY_ACTIVE=1).");
  }
  const textPrompt = String(prompt ?? "");
  if (!textPrompt.trim()) {
    throw new Error("Prompt must not be empty.");
  }

  const bin = resolveClaudeBinary(env);
  const args = buildClaudeArgs(options);
  const childEnv = { ...env, [RECURSION_GUARD_ENV]: "1" };

  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: options.cwd || process.cwd(),
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"]
    });

    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });

    let stdout = "";
    let stderr = "";
    let stdinError;
    let limitHit = false;
    const timeoutMs = options.timeoutMs ?? 300_000;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            // false when claude already exited, so only a run this timer stopped counts.
            limitHit = child.kill("SIGTERM");
          }, timeoutMs)
        : null;

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.stdin.on("error", (err) => {
      // Wait for close so Claude's exit status and stderr are available.
      stdinError = err;
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: 1,
        text: "",
        stderr: err.message,
        sessionId: null,
        usage: null,
        quotaError: false
      });
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      const parsed = parseClaudeJsonOutput(stdout, { model: options.model, effort: options.effort });
      const exitCode = code ?? 1;
      const responseText = parsed ? parsed.result : stdout.trim();
      const combinedErr = `${stderr}\n${parsed?.isError ? responseText : ""}`.trim();
      const isQuotaErr = (exitCode !== 0 || stdinError || parsed?.isError) && classifyQuotaError(combinedErr);

      if (isQuotaErr) {
        try {
          recordCooldown("claude", "default", { reason: combinedErr, env });
        } catch {
          // Non-fatal
        }
      }

      let diagnostic = stderr.trim();
      if (stdinError) {
        const status = signal ? `signal ${signal}` : `code ${exitCode}`;
        const message = stdinError.code === "EPIPE"
          ? "claude exited before reading the prompt"
          : `could not write the prompt to claude: ${stdinError.message}`;
        diagnostic = `${message} (${status})${diagnostic ? `: ${diagnostic}` : ""}`;
      }

      // A complete successful answer wins over a signal that arrived too late to stop it.
      const timedOut = limitHit && !(exitCode === 0 && parsed && !parsed.isError);

      resolve({
        exitCode: (stdinError || parsed?.isError || timedOut) && exitCode === 0 ? 1 : exitCode,
        ...(timedOut ? { timedOut, timeoutMs } : {}),
        text: responseText,
        stderr: diagnostic,
        sessionId: parsed?.sessionId ?? null,
        usage: parsed?.usage ?? null,
        durationMs: parsed?.durationMs ?? null,
        quotaError: isQuotaErr
      });
    });

    // Always pass prompt via stdin so leading `---` never parses as a CLI flag.
    child.stdin.end(textPrompt);
  });
}
