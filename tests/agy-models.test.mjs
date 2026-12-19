import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AGY_MODELS_CACHE_TTL_SEC,
  parseAgyModelsOutput,
  resolveAgyModel
} from "../plugins/agy/scripts/lib/agy-models.mjs";
import { buildAgyArgs } from "../plugins/agy/scripts/lib/agy.mjs";
import { applyAutoAgyModel, buildAgyRunOptions, ensureValidEffort } from "../plugins/agy/scripts/features/shared.mjs";
import { resolveAgyPool } from "../plugins/agy/scripts/lib/quota-state.mjs";

const ORCHESTRATOR_SETTINGS = {
  model: "Orchestrator (Neon)",
  orchestrator: {
    planner: "Gemini 4 Neon (Medium)",
    executor: "Gemini Helium (Medium)"
  }
};

const LISTED_MODELS = [
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
  { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)" },
  { id: "gemini-helium-xhigh", label: "Gemini Helium (XHigh)" },
  { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" }
];

function makeTempDir(prefix = "agy-models-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function captureWarn() {
  const warnings = [];
  return { warnings, warn: (line) => warnings.push(line) };
}

test("[TC-AGM-01][BE-UT] orchestrator selected routes big to planner keeping label effort and middle/small to executor", () => {
  const { warnings, warn } = captureWarn();
  assert.equal(
    resolveAgyModel("big", null, { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-4-neon-medium"
  );
  assert.equal(
    resolveAgyModel("big", "high", { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-4-neon-high"
  );
  assert.equal(
    resolveAgyModel("middle", null, { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-helium-medium"
  );
  assert.equal(
    resolveAgyModel("middle", "high", { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-helium-high"
  );
  assert.equal(
    resolveAgyModel("small", null, { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-helium-medium"
  );
  assert.equal(
    resolveAgyModel("small", "low", { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-helium-low"
  );
  assert.equal(
    resolveAgyModel("small", "xhigh", { settings: ORCHESTRATOR_SETTINGS, models: LISTED_MODELS, warn }),
    "gemini-helium-xhigh"
  );
  assert.deepEqual(warnings, []);
});

test("[TC-AGM-02][BE-UT] single model selected uses model for every tier; big keeps label effort (else medium)", () => {
  const settings = { model: "Gemini 4 Hydrogen (Low)" };
  const { warnings, warn } = captureWarn();
  assert.equal(resolveAgyModel("big", null, { settings, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-low");
  assert.equal(resolveAgyModel("big", "high", { settings, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-high");
  assert.equal(resolveAgyModel("big", null, { settings: { model: "Gemini 4 Hydrogen" }, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-medium");
  assert.equal(resolveAgyModel("middle", null, { settings, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-medium");
  assert.equal(resolveAgyModel("small", null, { settings, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-medium");
  assert.equal(resolveAgyModel("small", "low", { settings, models: LISTED_MODELS, warn }), "gemini-4-hydrogen-low");
  assert.deepEqual(warnings, []);
});

test("[TC-AGM-03][BE-UT] versionless alias matches, exact version wins, and newer major version in same family upgrades", () => {
  const { warnings, warn } = captureWarn();
  const settings = { model: "Gemini 4 Neon (High)" };
  const noVersionListed = [
    { id: "gemini-neon-low", label: "Gemini Neon (Low)" },
    { id: "gemini-neon-high", label: "Gemini Neon (High)" }
  ];
  // Settings asks for version 4 but only unversioned labels exist: never silently downgrade.
  assert.equal(resolveAgyModel("big", null, { settings, models: noVersionListed, warn }), null);
  assert.equal(warnings.length, 1);

  const c2 = captureWarn();
  const exactAndLower = [
    { id: "gemini-3-neon-high", label: "Gemini 3 Neon (High)" },
    { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }
  ];
  assert.equal(resolveAgyModel("big", null, { settings, models: exactAndLower, warn: c2.warn }), "gemini-4-neon-high");
  assert.equal(c2.warnings.length, 0);

  const c3 = captureWarn();
  const newerMajor = [
    { id: "gemini-3-neon-medium", label: "Gemini 3 Neon (Medium)" },
    { id: "gemini-5-neon-high", label: "Gemini 5 Neon (High)" }
  ];
  assert.equal(resolveAgyModel("big", null, { settings, models: newerMajor, warn: c3.warn }), "gemini-5-neon-high");
  assert.equal(c3.warnings.length, 0);
});

test("[TC-AGM-10][BE-UT] shared contract fixture (aodd-aisdlc/scripts/agy-model-cases.json)", () => {
  const fixturePath = new URL("./fixtures/agy-model-cases.json", import.meta.url);
  const { cases } = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  for (const c of cases) {
    const { warn } = captureWarn();
    const got = resolveAgyModel(c.tier, c.effort, { settings: c.settings, models: c.models, warn });
    assert.equal(got, c.expected, c.name);
  }
});

test("[TC-AGM-04][BE-UT] missing effort picks nearest lower effort, else first listed in family", () => {
  const { warnings, warn } = captureWarn();
  const sparse = [
    { id: "gemini-foo-medium", label: "Gemini Foo (Medium)" },
    { id: "gemini-foo-xhigh", label: "Gemini Foo (XHigh)" }
  ];
  const settings = { model: "Gemini Foo (Medium)" };
  assert.equal(resolveAgyModel("big", "high", { settings, models: sparse, warn }), "gemini-foo-medium");
  assert.equal(resolveAgyModel("small", "low", { settings, models: sparse, warn }), "gemini-foo-medium");
  assert.equal(resolveAgyModel("big", "xhigh", { settings, models: sparse, warn }), "gemini-foo-xhigh");
  assert.deepEqual(warnings, []);
});

test("[TC-AGM-05][BE-UT] missing settings, missing orchestrator role, or unknown family warns once and returns null", () => {
  const dir = makeTempDir();
  try {
    const missingEnv = {
      AGY_SETTINGS_PATH: path.join(dir, "does-not-exist.json"),
      AGY_MODELS_CACHE: path.join(dir, "cache.json")
    };
    const c1 = captureWarn();
    let listCalled = false;
    assert.equal(
      resolveAgyModel("middle", null, { env: missingEnv, listModels: () => { listCalled = true; return LISTED_MODELS; }, warn: c1.warn }),
      null
    );
    assert.equal(listCalled, false);
    assert.equal(c1.warnings.length, 1);
    assert.doesNotMatch(c1.warnings[0], /\n/);

    const c2 = captureWarn();
    assert.equal(
      resolveAgyModel("big", null, { settings: { model: "Orchestrator (Neon)" }, models: LISTED_MODELS, warn: c2.warn }),
      null
    );
    assert.equal(c2.warnings.length, 1);

    const c3 = captureWarn();
    assert.equal(
      resolveAgyModel("middle", null, { settings: { model: "Unknown Model (Medium)" }, models: LISTED_MODELS, warn: c3.warn }),
      null
    );
    assert.equal(c3.warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-AGM-06][BE-UT] CLI failure warns once, returns null, and does not overwrite existing cache", () => {
  const dir = makeTempDir();
  try {
    const cachePath = path.join(dir, "agy-models.json");
    const settingsPath = path.join(dir, "settings.json");
    fs.writeFileSync(settingsPath, JSON.stringify(ORCHESTRATOR_SETTINGS));
    const oldCache = JSON.stringify({ at: 100, models: LISTED_MODELS });
    fs.writeFileSync(cachePath, oldCache);

    const env = { AGY_SETTINGS_PATH: settingsPath, AGY_MODELS_CACHE: cachePath };
    const c1 = captureWarn();
    const res1 = resolveAgyModel("middle", null, {
      env,
      nowSec: 100 + AGY_MODELS_CACHE_TTL_SEC,
      listModels: () => ({ exitCode: 1, stdout: "", stderr: "boom\nsecond line", error: null }),
      warn: c1.warn
    });
    assert.equal(res1, null);
    assert.equal(c1.warnings.length, 1);
    assert.doesNotMatch(c1.warnings[0], /\n/);
    assert.equal(fs.readFileSync(cachePath, "utf8"), oldCache);

    const c2 = captureWarn();
    const res2 = resolveAgyModel("middle", null, {
      env,
      nowSec: 100 + AGY_MODELS_CACHE_TTL_SEC,
      listModels: () => { throw new Error("spawn ENOENT"); },
      warn: c2.warn
    });
    assert.equal(res2, null);
    assert.equal(c2.warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-AGM-07][BE-IT] cache honours 24h TTL, refreshes stale/corrupt cache atomically, and ignores cache write failures", () => {
  const dir = makeTempDir();
  try {
    const settingsPath = path.join(dir, "settings.json");
    const cachePath = path.join(dir, "agy-models.json");
    fs.writeFileSync(settingsPath, JSON.stringify(ORCHESTRATOR_SETTINGS));
    const env = { AGY_SETTINGS_PATH: settingsPath, AGY_MODELS_CACHE: cachePath };
    const now = 1_800_000_000;
    let calls = 0;
    const listModels = () => {
      calls += 1;
      return {
        exitCode: 0,
        stdout: "Header line ignored\ngemini-helium-medium\tGemini Helium (Medium)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\n",
        stderr: "",
        error: null
      };
    };

    // Corrupt cache -> triggers refresh and writes valid cache shape
    fs.writeFileSync(cachePath, "{not valid json");
    const { warnings, warn } = captureWarn();
    assert.equal(resolveAgyModel("middle", null, { env, nowSec: now, listModels, warn }), "gemini-helium-medium");
    assert.equal(calls, 1);
    const saved = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    assert.equal(saved.at, now);
    assert.deepEqual(saved.models, [
      { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
      { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" }
    ]);

    // Fresh cache -> does not call listModels
    assert.equal(resolveAgyModel("big", null, { env, nowSec: now + AGY_MODELS_CACHE_TTL_SEC - 1, listModels, warn }), "gemini-4-neon-medium");
    assert.equal(calls, 1);

    // Stale cache (exactly 24h) -> refreshes
    assert.equal(resolveAgyModel("middle", null, { env, nowSec: now + AGY_MODELS_CACHE_TTL_SEC, listModels, warn }), "gemini-helium-medium");
    assert.equal(calls, 2);

    // Unwritable cache path (parent is a file) -> never raises, still resolves
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "not a dir");
    const badEnv = { AGY_SETTINGS_PATH: settingsPath, AGY_MODELS_CACHE: path.join(blocker, "agy-models.json") };
    assert.equal(resolveAgyModel("middle", null, { env: badEnv, nowSec: now, listModels, warn }), "gemini-helium-medium");
    assert.equal(calls, 3);
    assert.deepEqual(warnings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-AGM-08][BE-UT] parseAgyModelsOutput parses id<TAB>label lines and ignores everything else", () => {
  const stdout = [
    "Fetching models...",
    "gemini-helium-low\tGemini Helium (Low)",
    "  ",
    "no-tab-here",
    "missing-label\t",
    "\tmissing-id",
    "gemini-pro-orchestrator-neon\tOrchestrator (Neon)"
  ].join("\n");
  assert.deepEqual(parseAgyModelsOutput(stdout), [
    { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
    { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" }
  ]);
});

test("[TC-AGM-09][BE-UT] buildAgyRunOptions and applyAutoAgyModel omit --effort with resolved ids and omit --model when null", () => {
  const dir = makeTempDir();
  const saved = {
    settings: process.env.AGY_SETTINGS_PATH,
    cache: process.env.AGY_MODELS_CACHE
  };
  try {
    const settingsPath = path.join(dir, "settings.json");
    const cachePath = path.join(dir, "agy-models.json");
    fs.writeFileSync(settingsPath, JSON.stringify(ORCHESTRATOR_SETTINGS));
    fs.writeFileSync(cachePath, JSON.stringify({ at: Math.floor(Date.now() / 1000), models: LISTED_MODELS }));
    process.env.AGY_SETTINGS_PATH = settingsPath;
    process.env.AGY_MODELS_CACHE = cachePath;

    const fromTier = buildAgyRunOptions(dir, { tier: "big", effort: "high" }, {});
    assert.equal(fromTier.model, "gemini-4-neon-high");
    assert.equal(fromTier.effort, null);
    const tierArgs = buildAgyArgs("hi", fromTier);
    assert.ok(tierArgs.includes("--model"));
    assert.equal(tierArgs.includes("--effort"), false);

    const fromTierXhigh = buildAgyRunOptions(dir, { tier: "small", effort: "xhigh" }, {});
    assert.equal(fromTierXhigh.model, "gemini-helium-xhigh");
    assert.equal(fromTierXhigh.effort, null);

    const fromExplicit = buildAgyRunOptions(dir, { model: "custom-model", effort: "xhigh" }, {});
    assert.equal(fromExplicit.model, "custom-model");
    assert.equal(fromExplicit.effort, "xhigh");
    assert.doesNotThrow(() => ensureValidEffort(fromExplicit));
    assert.throws(() => ensureValidEffort({ effort: "bogus" }), /Unknown --effort/);

    const autoOpts = buildAgyRunOptions(dir, { effort: "high" }, {});
    applyAutoAgyModel(dir, { effort: "high" }, autoOpts, { kind: "task", promptLength: 50 });
    assert.equal(autoOpts.model, "gemini-helium-high");
    assert.equal(autoOpts.effort, null);
    const autoArgs = buildAgyArgs("hi", autoOpts);
    assert.equal(autoArgs.includes("--effort"), false);

    assert.equal(resolveAgyPool(null), "gemini");
    const nullArgs = buildAgyArgs("hi", { model: null, effort: null });
    assert.equal(nullArgs.includes("--model"), false);
    assert.equal(nullArgs.includes("--effort"), false);
  } finally {
    if (saved.settings === undefined) delete process.env.AGY_SETTINGS_PATH;
    else process.env.AGY_SETTINGS_PATH = saved.settings;
    if (saved.cache === undefined) delete process.env.AGY_MODELS_CACHE;
    else process.env.AGY_MODELS_CACHE = saved.cache;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
