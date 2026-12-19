import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { POLICY_EFFORTS, installedPolicyPath, loadModelPolicy, resolveClaudeHome, tierDefaultEffort } from "./model-policy.mjs";

export const AGY_MODELS_CACHE_TTL_SEC = 24 * 60 * 60;
export const AGY_TIERS = ["big", "middle", "small"];
export const AGY_EFFORTS = POLICY_EFFORTS;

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
  const match = /^(.*?)\s*\((low|medium|high|xhigh|max)\)\s*$/i.exec(trimmed);
  if (!match) {
    return { family: trimmed, effort: null };
  }
  return { family: match[1].trim(), effort: match[2].toLowerCase() };
}

const VERSION_TOKEN_RE = /(?<!\S)\d+(?:\.\d+)*(?!\S)/;
const ID_VERSION_RE = /(?<![a-z\d])\d+(?:[-._]\d+)*(?![a-z\d])/i;

export function normalizeFamily(family) {
  return String(family ?? "")
    .toLowerCase()
    .replace(new RegExp(VERSION_TOKEN_RE.source, "g"), "")
    .replace(/\s+/g, " ")
    .trim();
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

// { ok, models, fetched }: the 24h cache is used unless `refresh`; an injected list is final.
function loadModels({ models, listModels, env, currentSec, refresh = false }) {
  if (models !== undefined) {
    if (!Array.isArray(models)) return { ok: false, error: "injected models list is invalid" };
    const valid = models.filter(isValidModelEntry).map((m) => ({ id: m.id.trim(), label: m.label.trim() }));
    return valid.length > 0 ? { ok: true, models: valid, fetched: true } : { ok: false, error: "no agy models available" };
  }
  const cachePath = resolveAgyModelsCachePath(env);
  const cached = refresh ? null : readModelsCache(cachePath, currentSec);
  if (cached) return { ok: true, models: cached, fetched: false };

  const listed = invokeListModels(listModels, env);
  if (listed.ok) {
    writeModelsCacheAtomic(cachePath, currentSec, listed.models);
  }
  return { ...listed, fetched: true };
}

function familyKey(label) {
  return normalizeFamily(splitLabelEffort(label).family);
}

function familyDisplay(label) {
  return splitLabelEffort(label).family.replace(new RegExp(VERSION_TOKEN_RE.source, "g"), " ").replace(/\s+/g, " ").trim();
}

// Version from the label first, else from the id ("4-10" or "4.10" is [4, 10]); [] when neither has one.
// shortcut: the first number run in the id is the version (a date stamp before it would fool this); upgrade when a listed id carries one.
function versionOf(label, id) {
  const raw = splitLabelEffort(label).family.toLowerCase().replace(/\s+/g, " ").trim();
  const inLabel = VERSION_TOKEN_RE.exec(raw);
  if (inLabel) return inLabel[0].split(".").map(Number);
  const inId = ID_VERSION_RE.exec(String(id ?? ""));
  return inId ? inId[0].split(/[-._]/).map(Number) : [];
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// 5 and 5.0 are the same version: drop trailing zeros before comparing.
function trimVersion(version) {
  const v = [...version];
  while (v.length && v[v.length - 1] === 0) v.pop();
  return v;
}

// Entries of one family at its highest listed version.
function familyEntries(key, models) {
  const rows = models
    .filter(isValidModelEntry)
    .filter((m) => familyKey(m.label) === key)
    .map((m) => ({ version: versionOf(m.label, m.id), effort: splitLabelEffort(m.label).effort, model: m }));
  if (rows.length === 0) return [];
  const best = rows.map((r) => r.version).reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
  return rows.filter((r) => compareVersions(r.version, best) === 0);
}

// Why the selected label no longer fits the listing, or null. A label with a version needs a listed
// version at least as new: otherwise the answer would be a silent downgrade.
function labelGone(label, models) {
  const rows = familyEntries(familyKey(label), models);
  if (rows.length === 0) return familyDisplay(label);
  const wanted = versionOf(label, "");
  if (wanted.length && compareVersions(trimVersion(rows[0].version), trimVersion(wanted)) < 0) {
    return `${familyDisplay(label)} ${wanted.join(".")} (newest listed: ${rows[0].version.join(".") || "unversioned"})`;
  }
  return null;
}

function matchModelByLabel(label, targetEffort, models) {
  const key = familyKey(label);
  const rows = key ? familyEntries(key, models) : [];
  const exact = rows.find((r) => r.effort === targetEffort);
  if (exact) return exact.model.id;
  const want = AGY_EFFORTS.indexOf(targetEffort);
  let lower = null;
  let lowerIdx = -1;
  for (const row of rows) {
    const idx = AGY_EFFORTS.indexOf(row.effort);
    if (idx >= 0 && idx < want && idx > lowerIdx) {
      lower = row;
      lowerIdx = idx;
    }
  }
  if (lower) return lower.model.id;
  return rows.length ? rows[0].model.id : null;
}

function listedFamilies(models) {
  const out = new Map();
  for (const m of models.filter(isValidModelEntry)) {
    if (m.label.startsWith("Orchestrator")) continue;
    const key = familyKey(m.label);
    if (!out.has(key)) out.set(key, familyDisplay(m.label));
  }
  return [...out.values()].sort();
}

// The selected label(s): one for a single model, planner and executor for an Orchestrator.
function selectionLabels(settings) {
  const label = settings.model.trim();
  if (!label.startsWith("Orchestrator")) return { orchestrator: false, labels: [label] };
  const orch = settings.orchestrator && typeof settings.orchestrator === "object" ? settings.orchestrator : {};
  const labels = ["planner", "executor"].map((role) => orch[role]).filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim());
  return { orchestrator: true, labels };
}

// The reason, the choices and how to choose. agent-bridge never writes AODD's state; AODD's session start asks.
function vanishedMessage({ gone, settings, models, env }) {
  const { orchestrator } = selectionLabels(settings);
  const available = listedFamilies(models);
  const modelPolicyScript = path.join(resolveClaudeHome(env), "scripts", "model_policy.py");
  const how = fs.existsSync(installedPolicyPath(env)) && fs.existsSync(modelPolicyScript)
    ? `Choose with: python3 ${modelPolicyScript} choose ${orchestrator ? '--planner "<family>" --executor "<family>"' : '--model "<family>"'}`
    : "Select a model in the Antigravity app, then run the command again.";
  return [
    `The selected agy model is no longer listed: ${gone.join(", ")}. Not starting agy, because it would run its own default model.`,
    `Available: ${available.join(", ") || "(none)"}.`,
    how
  ].join("\n");
}

// The cached list is refreshed once (cache bypassed) when it lacks a selected family or version.
// A failed or empty refresh is never "gone": when the cached list still fits `label` it is used, else unavailable.
function listModelsFor(labels, label, ctx) {
  const first = loadModels(ctx);
  if (!first.ok) return first;
  if (first.fetched || !labels.some((l) => labelGone(l, first.models))) return first;
  const fresh = loadModels({ ...ctx, refresh: true });
  if (fresh.ok) return fresh;
  return labelGone(label, first.models) ? { ok: false, error: fresh.error } : first;
}

function unavailable(warn, message, effort = null) {
  emitWarning(warn, message);
  return { modelId: null, status: "unavailable", message, effort, effortSource: null };
}

// Resolve an exact listed model id for (tier, effort). Never throws.
// status: ok | vanished (selected family gone; `message` has the reason, the choices and how to choose) | unavailable | error.
// effort: the one asked for. Source: explicit | app (a big tier keeps the effort in the app label) | policy.
export function resolveAgyModelEx(tier, effort = null, {
  settings,
  models,
  listModels,
  env = process.env,
  nowSec = () => Math.floor(Date.now() / 1000),
  warn: injectedWarn,
  policy,
  defaultEffort
} = {}) {
  const warn = injectedWarn ?? ((line) => process.stderr.write(`${line}\n`));
  try {
    if (!AGY_TIERS.includes(tier)) return unavailable(warn, `unknown agy tier "${tier}"`);
    const explicit = effort == null || effort === "" ? null : String(effort).toLowerCase();
    if (explicit !== null && !AGY_EFFORTS.includes(explicit)) return unavailable(warn, `unknown agy effort "${effort}"`);

    const loadedPolicy = policy ?? loadModelPolicy({ env, warn: injectedWarn }).policy;
    const role = String(loadedPolicy.tools.agy[tier]).replace(/^app:/, "");
    if (role !== "planner" && role !== "executor") return unavailable(warn, `models.json: tools.agy.${tier} must be app:planner or app:executor`);

    const settingsPath = resolveAgySettingsPath(env);
    const activeSettings = settings !== undefined ? settings : readSettings(settingsPath);
    if (!activeSettings || typeof activeSettings !== "object" || typeof activeSettings.model !== "string" || !activeSettings.model.trim()) {
      return unavailable(warn, `could not read selected agy model from ${settingsPath}`);
    }
    const selection = selectionLabels(activeSettings);
    let label = activeSettings.model.trim();
    if (selection.orchestrator) {
      const value = activeSettings.orchestrator?.[role];
      if (typeof value !== "string" || !value.trim()) return unavailable(warn, `missing orchestrator.${role} in ${settingsPath}`);
      label = value.trim();
    }

    const labelEffort = splitLabelEffort(label).effort;
    const bigFromApp = loadedPolicy.exceptions?.["agy-big-effort"] === "app";
    let target;
    let source;
    if (explicit) {
      [target, source] = [explicit, "explicit"];
    } else if (tier === "big" && bigFromApp && AGY_EFFORTS.includes(labelEffort)) {
      [target, source] = [labelEffort, "app"];
    } else {
      [target, source] = [defaultEffort || tierDefaultEffort(loadedPolicy, tier), "policy"];
    }

    const currentSec = typeof nowSec === "function" ? nowSec() : nowSec;
    const listed = listModelsFor(selection.labels, label, { models, listModels, env, currentSec });
    if (!listed.ok) return unavailable(warn, `could not list agy models (${listed.error})`, target);

    if (labelGone(label, listed.models)) {
      const gone = selection.labels.map((l) => labelGone(l, listed.models)).filter(Boolean);
      const message = vanishedMessage({ gone, settings: activeSettings, models: listed.models, env });
      return { modelId: null, status: "vanished", message, effort: target, effortSource: source };
    }
    const matched = matchModelByLabel(label, target, listed.models);
    if (!matched) return unavailable(warn, `no listed agy model matched "${label}"`, target);
    return { modelId: matched, status: "ok", message: "", effort: target, effortSource: source };
  } catch (error) {
    return unavailable(warn, `failed to resolve agy model (${error instanceof Error ? error.message : String(error)})`);
  }
}

// The id only, or null; a vanished family also returns null (use resolveAgyModelEx to tell them apart).
export function resolveAgyModel(tier, effort = null, options = {}) {
  const res = resolveAgyModelEx(tier, effort, options);
  if (res.status === "vanished") {
    const warn = options.warn ?? ((line) => process.stderr.write(`${line}\n`));
    emitWarning(warn, res.message.split("\n")[0]);
  }
  return res.modelId;
}
