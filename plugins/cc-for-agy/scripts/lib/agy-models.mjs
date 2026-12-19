import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

export const AGY_MODELS_CACHE_TTL_SEC = 24 * 60 * 60;
export const AGY_TIERS = ["big", "middle", "small"];
export const AGY_EFFORTS = ["low", "medium", "high", "xhigh"];

const DEFAULT_EFFORT_BY_TIER = {
  big: "medium",
  middle: "medium",
  small: "medium"
};

export function resolveAgySettingsPath(env = process.env) {
  return env?.AGY_SETTINGS_PATH || path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
}

export function resolveAgyModelsCachePath(env = process.env) {
  return env?.AGY_MODELS_CACHE || path.join(os.homedir(), ".local", "state", "agent-usage", "agy-models.json");
}

export function parseAgyModelsOutput(stdout = "") {
  const models = [];
  for (const rawLine of String(stdout ?? "").split(/\r?\n/)) {
    if (!rawLine.includes("\t")) continue;
    const parts = rawLine.split("\t");
    const id = parts[0].trim();
    const label = parts[1].trim();
    if (!id || !label) continue;
    models.push({ id, label });
  }
  return models;
}

export function splitLabelEffort(label) {
  const trimmed = String(label ?? "").trim();
  const match = /^(.*?)\s*\((low|medium|high|xhigh)\)\s*$/i.exec(trimmed);
  if (!match) {
    return { family: trimmed, effort: null };
  }
  return { family: match[1].trim(), effort: match[2].toLowerCase() };
}

const VERSION_TOKEN_RE = /(?<!\S)\d+(?:\.\d+)*(?!\S)/;

export function normalizeFamily(family) {
  return String(family ?? "")
    .toLowerCase()
    .replace(new RegExp(VERSION_TOKEN_RE.source, "g"), "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasVersionToken(family) {
  return VERSION_TOKEN_RE.test(family);
}

function isValidModelEntry(entry) {
  return Boolean(
    entry &&
    typeof entry === "object" &&
    typeof entry.id === "string" &&
    entry.id.trim() &&
    typeof entry.label === "string" &&
    entry.label.trim()
  );
}

function emitWarning(warn, message) {
  const oneLine = String(message ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!oneLine) return;
  try {
    warn(`warning: ${oneLine}; omitting --model.`);
  } catch {
    // Never raise.
  }
}

function readSettings(settingsPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function readModelsCache(cachePath, currentSec) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) return null;
    const ageSec = currentSec - parsed.at;
    if (ageSec < 0 || ageSec >= AGY_MODELS_CACHE_TTL_SEC) return null;
    if (!Array.isArray(parsed.models) || parsed.models.length === 0) return null;
    if (!parsed.models.every(isValidModelEntry)) return null;
    return parsed.models.map((m) => ({ id: m.id.trim(), label: m.label.trim() }));
  } catch {
    return null;
  }
}

function writeModelsCacheAtomic(cachePath, atSec, models) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmpPath = `${cachePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(tmpPath, `${JSON.stringify({ at: atSec, models })}\n`, "utf8");
      fs.renameSync(tmpPath, cachePath);
    } catch {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  } catch {
    // Cache failures never raise.
  }
}

function defaultListModels(env) {
  const agyBin = String(env?.AGY_BIN ?? "").trim() || "agy";
  const result = spawnSync(agyBin, ["models"], {
    env,
    encoding: "utf8",
    timeout: 30000
  });
  return {
    exitCode: result.error ? 1 : (result.status ?? (result.signal ? 1 : 0)),
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null
  };
}

function invokeListModels(listModels, env) {
  let result;
  try {
    result = listModels ? listModels() : defaultListModels(env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (Array.isArray(result)) {
    const valid = result.filter(isValidModelEntry).map((m) => ({ id: m.id.trim(), label: m.label.trim() }));
    return valid.length > 0 ? { ok: true, models: valid } : { ok: false, error: "agy models returned no models" };
  }
  if (!result || typeof result !== "object") {
    return { ok: false, error: "agy models returned no result" };
  }
  if (result.error || result.exitCode !== 0) {
    const reason = result.error?.message || String(result.stderr || "").trim() || `agy models exit ${result.exitCode ?? 1}`;
    return { ok: false, error: reason };
  }
  const parsed = parseAgyModelsOutput(result.stdout);
  return parsed.length > 0 ? { ok: true, models: parsed } : { ok: false, error: "agy models returned no models" };
}

function loadModels({ models, listModels, env, currentSec }) {
  if (models !== undefined) {
    if (!Array.isArray(models)) return { ok: false, error: "injected models list is invalid" };
    const valid = models.filter(isValidModelEntry).map((m) => ({ id: m.id.trim(), label: m.label.trim() }));
    return valid.length > 0 ? { ok: true, models: valid } : { ok: false, error: "no agy models available" };
  }
  const cachePath = resolveAgyModelsCachePath(env);
  const cached = readModelsCache(cachePath, currentSec);
  if (cached) return { ok: true, models: cached };

  const listed = invokeListModels(listModels, env);
  if (listed.ok) {
    writeModelsCacheAtomic(cachePath, currentSec, listed.models);
  }
  return listed;
}

function matchModelByLabel(targetLabel, targetEffort, models) {
  const parsedTarget = splitLabelEffort(targetLabel);
  const exactTarget = parsedTarget.family.toLowerCase().replace(/\s+/g, " ").trim();
  const normTarget = normalizeFamily(parsedTarget.family);
  if (!normTarget) return null;

  const targetHasVersion = hasVersionToken(exactTarget);

  const exactMatches = [];
  const aliasMatches = [];
  for (const m of models.filter(isValidModelEntry)) {
    const { family, effort } = splitLabelEffort(m.label);
    const exactFamily = family.toLowerCase().replace(/\s+/g, " ").trim();
    const normFamily = normalizeFamily(family);
    const candidate = { id: m.id.trim(), exactFamily, normFamily, effort };
    if (exactFamily === exactTarget) {
      exactMatches.push(candidate);
    } else if (normFamily === normTarget && targetHasVersion !== hasVersionToken(exactFamily)) {
      aliasMatches.push(candidate);
    }
  }

  let familyModels;
  if (exactMatches.length > 0) {
    familyModels = exactMatches;
  } else if (aliasMatches.length > 0) {
    const firstFamily = aliasMatches[0].exactFamily;
    familyModels = aliasMatches.filter((m) => m.exactFamily === firstFamily);
  } else {
    return null;
  }

  const exactEffort = familyModels.find((m) => m.effort === targetEffort);
  if (exactEffort) return exactEffort.id;

  const targetIdx = AGY_EFFORTS.indexOf(targetEffort);
  if (targetIdx > 0) {
    let bestLower = null;
    let bestIdx = -1;
    for (const candidate of familyModels) {
      const idx = AGY_EFFORTS.indexOf(candidate.effort);
      if (idx >= 0 && idx < targetIdx && idx > bestIdx) {
        bestLower = candidate;
        bestIdx = idx;
      }
    }
    if (bestLower) return bestLower.id;
  }

  return familyModels[0].id;
}

export function resolveAgyModel(tier, effort = null, {
  settings,
  models,
  listModels,
  env = process.env,
  nowSec = () => Math.floor(Date.now() / 1000),
  warn = (line) => process.stderr.write(`${line}\n`)
} = {}) {
  try {
    if (!AGY_TIERS.includes(tier)) {
      emitWarning(warn, `unknown agy tier "${tier}"`);
      return null;
    }

    const normalizedEffort = effort == null || effort === "" ? null : String(effort).toLowerCase();
    if (normalizedEffort !== null && !AGY_EFFORTS.includes(normalizedEffort)) {
      emitWarning(warn, `unknown agy effort "${effort}"`);
      return null;
    }

    const settingsPath = resolveAgySettingsPath(env);
    const activeSettings = settings !== undefined ? settings : readSettings(settingsPath);
    if (!activeSettings || typeof activeSettings !== "object" || typeof activeSettings.model !== "string" || !activeSettings.model.trim()) {
      emitWarning(warn, `could not read selected agy model from ${settingsPath}`);
      return null;
    }

    const selectedLabel = activeSettings.model.trim();
    const isOrchestrator = selectedLabel.startsWith("Orchestrator");
    let targetLabel;
    if (isOrchestrator) {
      const role = tier === "big" ? "planner" : "executor";
      targetLabel = activeSettings.orchestrator?.[role];
      if (typeof targetLabel !== "string" || !targetLabel.trim()) {
        emitWarning(warn, `missing orchestrator.${role} in ${settingsPath}`);
        return null;
      }
      targetLabel = targetLabel.trim();
    } else {
      targetLabel = selectedLabel;
    }

    let resolvedEffort = normalizedEffort;
    if (resolvedEffort === null) {
      if (tier === "big") {
        resolvedEffort = splitLabelEffort(targetLabel).effort ?? DEFAULT_EFFORT_BY_TIER.big;
      } else {
        resolvedEffort = DEFAULT_EFFORT_BY_TIER[tier];
      }
    }

    const currentSec = typeof nowSec === "function" ? nowSec() : nowSec;
    const loaded = loadModels({ models, listModels, env, currentSec });
    if (!loaded.ok) {
      emitWarning(warn, `could not list agy models (${loaded.error})`);
      return null;
    }

    const matched = matchModelByLabel(targetLabel, resolvedEffort, loaded.models);
    if (!matched) {
      emitWarning(warn, `no listed agy model matched "${targetLabel}"`);
      return null;
    }
    return matched;
  } catch (error) {
    emitWarning(warn, `failed to resolve agy model (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}
