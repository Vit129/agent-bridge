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

test("[TC-AUT-01][BE-UT] selectAgyModel picks by task size when model/tier omitted and respects explicit/env overrides", () => {
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "small",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "command", promptLength: 100, ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "test", promptLength: 5_000, ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "review", promptLength: 100, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "medium",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "handoff", promptLength: 500, ...fixture }), {
    model: "gemini-helium-medium",
    tier: "medium",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "handoff", promptLength: 500, deep: true, ...fixture }), {
    model: "gemini-helium-high",
    tier: "high",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "adversarial-review", promptLength: 100, ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "large",
    auto: true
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
      tier: "large",
      auto: true
    }
  );
  assert.deepEqual(selectAgyModel({ kind: "review", promptLength: 100, deep: true, ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "large",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 10_001, ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "large",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, effort: "high", ...fixture }), {
    model: "gemini-helium-high",
    tier: "small",
    auto: true
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, model: "custom-model", ...fixture }), {
    model: "custom-model",
    tier: "explicit",
    auto: false
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "low", ...fixture }), {
    model: "gemini-helium-low",
    tier: "low",
    auto: false
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "high", ...fixture }), {
    model: "gemini-helium-high",
    tier: "high",
    auto: false
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "big", ...fixture }), {
    model: "gemini-4-neon-medium",
    tier: "big",
    auto: false
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "small", ...fixture }), {
    model: "gemini-helium-medium",
    tier: "small",
    auto: false
  });
  assert.deepEqual(selectAgyModel({ kind: "task", promptLength: 100, tier: "small", effort: "low", ...fixture }), {
    model: "gemini-helium-low",
    tier: "small",
    auto: false
  });
  assert.equal(
    selectAgyModel({ kind: "task", promptLength: 100, env: { AGY_MODEL_SMALL: "custom-small" }, ...fixture }).model,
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
