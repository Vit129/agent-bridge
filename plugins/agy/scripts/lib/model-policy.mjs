import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// The default tier, model and effort per kind of work live in one policy file (models.json) owned by
// the AODD workflow. This module reads it: AODD_MODELS_FILE, then the installed copy, then the copy
// bundled with the plugin (plugins/*/policy/models.json, byte-identical to the AODD file).
export const POLICY_SCHEMA = 1;
export const POLICY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const POLICY_TIERS = ["big", "middle", "small"];
const POLICY_TOOLS = ["claude", "agy", "codex"];
export const BUNDLED_POLICY_PATH = fileURLToPath(new URL("../../policy/models.json", import.meta.url));

const warnedLines = new Set();

export function resolveClaudeHome(env = process.env) {
  return env?.CLAUDE_HOME || path.join(os.homedir(), ".claude");
}

export function installedPolicyPath(env = process.env) {
  return path.join(resolveClaudeHome(env), "rules", "effort", "models.json");
}

function expandHome(p) {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function oneLine(text) {
  return String(text ?? "").split(/\r?\n/)[0];
}

// Same checks as AODD's model_policy.py; throws Error with one line.
export function validatePolicy(data, label = "model policy") {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${label} is not a JSON object`);
  if (data.schema !== POLICY_SCHEMA) {
    throw new Error(`${label}: unsupported schema ${JSON.stringify(data.schema)} (this plugin reads schema ${POLICY_SCHEMA})`);
  }
  const { work, tools } = data;
  if (!work || typeof work !== "object" || Array.isArray(work) || Object.keys(work).length === 0) {
    throw new Error(`${label}: missing 'work'`);
  }
  for (const [name, entry] of Object.entries(work)) {
    if (!entry || !POLICY_TIERS.includes(entry.tier) || !POLICY_EFFORTS.includes(entry.effort)) {
      throw new Error(`${label}: work "${name}" needs a tier (${POLICY_TIERS.join("/")}) and an effort (${POLICY_EFFORTS.join("/")})`);
    }
  }
  if (!tools || typeof tools !== "object") throw new Error(`${label}: missing 'tools'`);
  for (const tool of POLICY_TOOLS) {
    const row = tools[tool];
    if (!row || POLICY_TIERS.some((t) => typeof row[t] !== "string" || !row[t].trim())) {
      throw new Error(`${label}: tools.${tool} needs a model for each tier`);
    }
  }
  return data;
}

function readPolicyFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { missing: true };
    throw new Error(`cannot read model policy ${file}: ${oneLine(error.message)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`cannot read model policy ${file}: ${oneLine(error.message)}`);
  }
  return { policy: validatePolicy(parsed, `model policy ${file}`), text };
}

// Returns { policy, source: { kind: "env"|"installed"|"bundled", path }, fallback: { path, reason } | null }.
// An env or installed file that is unreadable or invalid falls back to the next one with one warning line;
// the bundled copy is part of the plugin, so a broken one throws.
export function loadModelPolicy({ env = process.env, warn } = {}) {
  const candidates = [];
  const fromEnv = String(env?.AODD_MODELS_FILE ?? "").trim();
  if (fromEnv) candidates.push({ kind: "env", path: path.resolve(expandHome(fromEnv)) });
  candidates.push({ kind: "installed", path: installedPolicyPath(env) });
  let fallback = null;
  for (const candidate of candidates) {
    try {
      const read = readPolicyFile(candidate.path);
      if (read.missing) {
        if (candidate.kind === "env") fallback ??= { path: candidate.path, reason: "file not found" };
        continue;
      }
      emitFallback(fallback, candidate, warn);
      return { policy: read.policy, source: { kind: candidate.kind, path: candidate.path }, fallback };
    } catch (error) {
      fallback ??= { path: candidate.path, reason: oneLine(error.message) };
    }
  }
  const bundled = readPolicyFile(BUNDLED_POLICY_PATH);
  if (bundled.missing) throw new Error(`bundled model policy is missing: ${BUNDLED_POLICY_PATH}`);
  const used = { kind: "bundled", path: BUNDLED_POLICY_PATH };
  emitFallback(fallback, used, warn);
  return { policy: bundled.policy, source: used, fallback };
}

function emitFallback(fallback, used, warn) {
  if (!fallback) return;
  const line = `warning: model policy ${fallback.path} not used (${fallback.reason}); using ${used.kind === "bundled" ? "the bundled copy" : used.path}.`;
  if (warn) return void warn(line);
  if (warnedLines.has(line)) return;
  warnedLines.add(line);
  process.stderr.write(`${line}\n`);
}

export function workNames(policy) {
  return Object.keys(policy.work);
}

export function assertKnownWork(policy, work) {
  if (!Object.hasOwn(policy.work, work)) {
    throw new Error(`Unknown --work "${work}". Valid values: ${workNames(policy).join(", ")}`);
  }
}

// { tier, effort } the policy gives one kind of work.
export function policyForWork(policy, work) {
  assertKnownWork(policy, work);
  return policy.work[work];
}

// The kind of work a command or caller stands for when --work is not given.
const WORK_BY_KIND = {
  task: "code",
  handoff: "code",
  review: "review",
  "adversarial-review": "review",
  command: "command",
  test: "command",
  ask: "read"
};

// `deep` on a task or handoff asks for the harder kind of coding work; `edit` turns an ask into coding work.
export function workForKind(kind, { deep = false, edit = false } = {}) {
  if (!Object.hasOwn(WORK_BY_KIND, kind)) throw new Error(`Unknown kind "${kind}". Valid values: ${Object.keys(WORK_BY_KIND).join(", ")}`);
  if (kind === "ask") return edit ? "code" : "read";
  if (deep && (kind === "task" || kind === "handoff")) return "code-complex";
  return WORK_BY_KIND[kind];
}

// Effort of the first kind of work listed for the tier (as AODD's tier_default_effort).
export function tierDefaultEffort(policy, tier) {
  for (const entry of Object.values(policy.work)) {
    if (entry.tier === tier) return entry.effort;
  }
  throw new Error(`model policy has no work for tier "${tier}"`);
}

export function claudeModelForTier(policy, tier) {
  return policy.tools.claude[tier];
}

// Dotted keys whose values differ between two policies (used by doctor and the drift check).
export function diffPolicyKeys(a, b) {
  const flat = (value, prefix, out) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, item] of Object.entries(value)) flat(item, prefix ? `${prefix}.${key}` : key, out);
    } else {
      out.set(prefix, JSON.stringify(value));
    }
    return out;
  };
  const left = flat(a, "", new Map());
  const right = flat(b, "", new Map());
  return [...new Set([...left.keys(), ...right.keys()])].filter((key) => left.get(key) !== right.get(key)).sort();
}

// What doctor shows: the source in use, and how the installed file differs from the bundled copy.
export function describePolicySource({ env = process.env, warn = () => {} } = {}) {
  const loaded = loadModelPolicy({ env, warn });
  const report = {
    source: loaded.source.kind === "bundled" ? "bundled copy" : loaded.source.path,
    kind: loaded.source.kind,
    fallback: loaded.fallback,
    differsFromBundled: false,
    differingKeys: []
  };
  if (loaded.source.kind !== "bundled") {
    const bundled = validatePolicy(JSON.parse(fs.readFileSync(BUNDLED_POLICY_PATH, "utf8")), "bundled model policy");
    report.differingKeys = diffPolicyKeys(loaded.policy, bundled);
    report.differsFromBundled = report.differingKeys.length > 0;
  }
  return report;
}

// Doctor lines for describePolicySource().
export function policyDoctorText(report) {
  const lines = [`Model policy: ${report.source}`];
  if (report.fallback) lines.push(`Model policy warning: ${report.fallback.path} not used (${report.fallback.reason})`);
  if (report.differsFromBundled) {
    lines.push(`Model policy differs from the bundled copy (the file in use wins): ${report.differingKeys.join(", ")}`);
  }
  return lines.join("\n");
}
