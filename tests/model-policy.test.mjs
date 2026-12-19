import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveAgyModelEx } from "../plugins/agy/scripts/lib/agy-models.mjs";
import { selectAgyModel } from "../plugins/agy/scripts/lib/agy.mjs";
import { selectClaudeModel } from "../plugins/agy/scripts/lib/claude.mjs";
import { applyAutoAgyModel } from "../plugins/agy/scripts/features/shared.mjs";
import {
  BUNDLED_POLICY_PATH,
  describePolicySource,
  loadModelPolicy,
  policyDoctorText,
  workForKind
} from "../plugins/agy/scripts/lib/model-policy.mjs";

const FICTIONAL_SETTINGS = {
  model: "Orchestrator (Alpha)",
  orchestrator: {
    planner: "Gemini 4 Alpha (Medium)",
    executor: "Gemini Beta (Medium)"
  }
};

const FICTIONAL_MODELS = [
  { id: "gemini-4-alpha-medium", label: "Gemini 4 Alpha (Medium)" },
  { id: "gemini-4-alpha-high", label: "Gemini 4 Alpha (High)" },
  { id: "gemini-beta-low", label: "Gemini Beta (Low)" },
  { id: "gemini-beta-medium", label: "Gemini Beta (Medium)" },
  { id: "gemini-beta-high", label: "Gemini Beta (High)" },
  { id: "gemini-pro-orchestrator-alpha", label: "Orchestrator (Alpha)" }
];

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ab-model-policy-"));
}

function readBundledPolicy() {
  return JSON.parse(fs.readFileSync(BUNDLED_POLICY_PATH, "utf8"));
}

test("[TC-MPS-02][BE-UT] editing read.effort in policy file changes both Claude and agy defaults", () => {
  const dir = makeTempDir();
  try {
    const policy = readBundledPolicy();
    policy.work.read.effort = "high";
    const file = path.join(dir, "models.json");
    fs.writeFileSync(file, JSON.stringify(policy));
    const env = { AODD_MODELS_FILE: file, CLAUDE_HOME: path.join(dir, "no-claude") };

    const claude = selectClaudeModel({ kind: "ask", env });
    assert.equal(claude.work, "read");
    assert.equal(claude.effort, "high");

    const agy = selectAgyModel({
      kind: "ask",
      env,
      settings: FICTIONAL_SETTINGS,
      models: FICTIONAL_MODELS,
      warn: () => {}
    });
    assert.equal(agy.work, "read");
    assert.equal(agy.effort, "high");
    assert.equal(agy.model, "gemini-beta-high");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-MPS-03][BE-UT] explicit model or effort overrides only that field", () => {
  const claudeModelOnly = selectClaudeModel({ kind: "ask", model: "sonnet" });
  assert.equal(claudeModelOnly.model, "sonnet");
  assert.equal(claudeModelOnly.effort, "medium");

  const claudeEffortOnly = selectClaudeModel({ kind: "ask", effort: "low" });
  assert.equal(claudeEffortOnly.model, "haiku");
  assert.equal(claudeEffortOnly.effort, "low");

  const agyEffortOnly = selectAgyModel({
    kind: "task",
    effort: "high",
    settings: FICTIONAL_SETTINGS,
    models: FICTIONAL_MODELS,
    warn: () => {}
  });
  assert.equal(agyEffortOnly.model, "gemini-beta-high");
  assert.equal(agyEffortOnly.effort, "high");
  assert.equal(agyEffortOnly.modelSource, "app");
});

test("[TC-MPS-05][BE-UT] invalid or unsupported schema in installed policy falls back to bundled with warning", () => {
  const dir = makeTempDir();
  try {
    const installedDir = path.join(dir, "rules", "effort");
    fs.mkdirSync(installedDir, { recursive: true });
    const badFile = path.join(installedDir, "models.json");
    fs.writeFileSync(badFile, JSON.stringify({ schema: 99, work: {}, tools: {} }));

    const warnings = [];
    const loaded = loadModelPolicy({
      env: { CLAUDE_HOME: dir },
      warn: (line) => warnings.push(line)
    });
    assert.equal(loaded.source.kind, "bundled");
    assert.equal(loaded.fallback?.path, badFile);
    assert.match(loaded.fallback?.reason ?? "", /unsupported schema 99/);
    assert.equal(warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-MPS-14][BE-UT] vanished selected family never falls back to Orchestrator and reports choices", () => {
  const dir = makeTempDir();
  try {
    const res = resolveAgyModelEx("middle", null, {
      env: { CLAUDE_HOME: dir },
      settings: {
        model: "Orchestrator (Ghost)",
        orchestrator: { planner: "Gemini 4 Ghost (Medium)", executor: "Gemini Phantom (Medium)" }
      },
      models: FICTIONAL_MODELS,
      warn: () => {}
    });
    assert.equal(res.status, "vanished");
    assert.equal(res.modelId, null);
    assert.match(res.message, /no longer listed/i);
    assert.match(res.message, /Gemini Beta/);
    assert.doesNotMatch(res.message, /gemini-pro-orchestrator-alpha/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-MPS-16][BE-UT] failed or empty agy models listing is unavailable, never vanished", () => {
  const resFail = resolveAgyModelEx("middle", null, {
    settings: FICTIONAL_SETTINGS,
    listModels: () => ({ exitCode: 1, stdout: "", stderr: "network error", error: null }),
    env: { AGY_MODELS_CACHE: path.join(os.tmpdir(), `ab-no-cache-${process.pid}.json`) },
    warn: () => {}
  });
  assert.equal(resFail.status, "unavailable");
  assert.equal(resFail.modelId, null);

  const resEmpty = resolveAgyModelEx("middle", null, {
    settings: FICTIONAL_SETTINGS,
    listModels: () => ({ exitCode: 0, stdout: "", stderr: "", error: null }),
    env: { AGY_MODELS_CACHE: path.join(os.tmpdir(), `ab-no-cache-empty-${process.pid}.json`) },
    warn: () => {}
  });
  assert.equal(resEmpty.status, "unavailable");
  assert.equal(resEmpty.modelId, null);
});

test("[TC-MPS-18][BE-UT] short and long code prompts both resolve to middle tier", () => {
  const shortRun = selectAgyModel({
    kind: "task",
    promptLength: 50,
    settings: FICTIONAL_SETTINGS,
    models: FICTIONAL_MODELS,
    warn: () => {}
  });
  const longRun = selectAgyModel({
    kind: "task",
    promptLength: 20_000,
    settings: FICTIONAL_SETTINGS,
    models: FICTIONAL_MODELS,
    warn: () => {}
  });
  assert.equal(shortRun.tier, "middle");
  assert.equal(longRun.tier, "middle");
});

test("[TC-MPS-19][BE-UT] default work mapping without --work matches contract", () => {
  assert.equal(workForKind("task"), "code");
  assert.equal(workForKind("handoff"), "code");
  assert.equal(workForKind("review"), "review");
  assert.equal(workForKind("ask"), "read");
  assert.equal(workForKind("ask", { edit: true }), "code");
  assert.equal(workForKind("task", { deep: true }), "code-complex");
});

test("[TC-MPS-20][BE-UT] missing installed AODD policy falls back to bundled copy and doctor names it", () => {
  const dir = makeTempDir();
  try {
    const report = describePolicySource({ env: { CLAUDE_HOME: dir } });
    assert.equal(report.kind, "bundled");
    assert.equal(report.source, "bundled copy");
    assert.match(policyDoctorText(report), /Model policy: bundled copy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-MPS-21][BE-UT] installed policy differing from bundled wins at runtime and doctor lists differing keys", () => {
  const dir = makeTempDir();
  try {
    const installedDir = path.join(dir, "rules", "effort");
    fs.mkdirSync(installedDir, { recursive: true });
    const modified = readBundledPolicy();
    modified.work.read.effort = "low";
    const file = path.join(installedDir, "models.json");
    fs.writeFileSync(file, JSON.stringify(modified));

    const env = { CLAUDE_HOME: dir };
    const report = describePolicySource({ env });
    assert.equal(report.kind, "installed");
    assert.equal(report.differsFromBundled, true);
    assert.deepEqual(report.differingKeys, ["work.read.effort"]);
    assert.match(policyDoctorText(report), /work\.read\.effort/);

    const claude = selectClaudeModel({ kind: "ask", env });
    assert.equal(claude.effort, "low");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-MPS-23][BE-UT] AGY_MODEL_* and CC_MODEL_* env overrides remain active", () => {
  assert.equal(
    selectAgyModel({
      kind: "task",
      env: { AGY_MODEL_MEDIUM: "env-agy-medium" },
      settings: FICTIONAL_SETTINGS,
      models: FICTIONAL_MODELS,
      warn: () => {}
    }).model,
    "env-agy-medium"
  );
  assert.equal(
    selectClaudeModel({
      kind: "ask",
      env: { CC_MODEL_SMALL: "env-cc-small" }
    }).model,
    "env-cc-small"
  );
});

test("[TC-MPS-04][BE-UT] shipped plugin scripts do not hardcode default Claude model names", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dirs = [
    path.join(root, "plugins/agy/scripts"),
    path.join(root, "plugins/cc-for-agy/scripts")
  ];
  const hardcoded = /["'](opus|sonnet|haiku)["']/;
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".mjs")) {
        const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (hardcoded.test(line)) hits.push(`${path.relative(root, full)}:${idx + 1}: ${line.trim()}`);
        });
      }
    }
  };
  for (const dir of dirs) walk(dir);
  assert.deepEqual(hits, []);
});

test("[TC-MPS-25][BE-UT] applyAutoAgyModel omits policy effort when explicit model id already carries effort", () => {
  const baked = { model: "gemini-4-alpha-high", effort: null };
  applyAutoAgyModel(process.cwd(), {}, baked, { kind: "task" });
  assert.equal(baked.model, "gemini-4-alpha-high");
  assert.equal(baked.effort, null);

  const bare = { model: "custom-model", effort: null };
  applyAutoAgyModel(process.cwd(), {}, bare, { kind: "task" });
  assert.equal(bare.model, "custom-model");
  assert.equal(bare.effort, "medium");

  const explicitEffort = { model: "gemini-4-alpha-high", effort: "low" };
  applyAutoAgyModel(process.cwd(), { effort: "low" }, explicitEffort, { kind: "task" });
  assert.equal(explicitEffort.effort, "low");
});
