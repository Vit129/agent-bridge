import assert from "node:assert/strict";
import test from "node:test";

import { selectAgyModel } from "../plugins/agy/scripts/lib/agy.mjs";

const SETTINGS = {
  model: "Orchestrator (Neon)",
  orchestrator: {
    planner: "Gemini 4 Neon (Medium)",
    executor: "Gemini Helium (Medium)"
  }
};

const MODELS = [
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
  { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)" },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" }
];

const fixture = { settings: SETTINGS, models: MODELS, warn: () => {} };

test("[TC-AUT-01][BE-UT] selectAgyModel picks by work policy (never prompt length) and respects explicit/env overrides", () => {
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 50, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "middle",
    work: "code",
    effort: "medium",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 20_000, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "middle",
    work: "code",
    effort: "medium",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "command", promptLength: 100, ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    work: "command",
    effort: "low",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "test", promptLength: 5_000, ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    work: "command",
    effort: "low",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "review", promptLength: 100, ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "big",
    work: "review",
    effort: "medium",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "handoff", promptLength: 500, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "middle",
    work: "code",
    effort: "medium",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "handoff", promptLength: 500, deep: true, ...fixture }), {
    model: "gemini-helium-high",
    tier: "middle",
    work: "code-complex",
    effort: "high",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "adversarial-review", promptLength: 100, ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "big",
    work: "review",
    effort: "medium",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(
    selectAgyModel({
      kind: "adversarial-review",
      promptLength: 100,
      ...fixture,
      settings: {
        model: "Orchestrator (Neon)",
        orchestrator: { planner: "Gemini 4 Neon (High)", executor: "Gemini Helium (Medium)" }
      }
    }),
    {
      model: "gemini-4-neon-high",
      tier: "big",
      work: "review",
      effort: "high",
      auto: true,
      modelSource: "app"
    }
  );
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, effort: "high", ...fixture }), {
    model: "gemini-helium-high",
    tier: "middle",
    work: "code",
    effort: "high",
    auto: true,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, model: "custom-model", ...fixture }), {
    model: "custom-model",
    tier: "explicit",
    work: "code",
    effort: "medium",
    auto: false,
    modelSource: "explicit"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "low", ...fixture }), {
    model: "gemini-helium-low",
    tier: "low",
    work: null,
    effort: null,
    auto: false,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "high", ...fixture }), {
    model: "gemini-helium-high",
    tier: "high",
    work: null,
    effort: null,
    auto: false,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "big", ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "big",
    work: null,
    effort: null,
    auto: false,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "small", ...fixture }), {
    model: "gemini-helium-medium",
    tier: "small",
    work: null,
    effort: null,
    auto: false,
    modelSource: "app"
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "small", effort: "low", ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    work: null,
    effort: null,
    auto: false,
    modelSource: "app"
  });
  assert.equal(
    selectAgyModel({ kind: "task", promptLength: 100, env: { AGY_MODEL_MEDIUM: "custom-medium" }, ...fixture }).model,
    "custom-medium"
  );
  assert.equal(
    selectAgyModel({ kind: "command", promptLength: 100, env: { AGY_MODEL_SMALL: "custom-small" }, ...fixture }).model,
    "custom-small"
  );
  assert.equal(
    selectAgyModel({ kind: "adversarial-review", promptLength: 100, env: { AGY_MODEL_LARGE: "custom-large" }, ...fixture }).model,
    "custom-large"
  );
  assert.equal(
    selectAgyModel({ kind: "task", promptLength: 100, settings: null, models: MODELS, warn: () => {} }).model,
    null
  );
});
