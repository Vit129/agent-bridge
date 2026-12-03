import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runCli } from "../apps/agent-bridge/cli.mjs";
import { collectQuota, formatQuotaTable } from "../apps/agent-bridge/quota.mjs";

function makeFixtureEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bridge-quota-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const quotaDir = path.join(root, "quota");
  const stateDir = path.join(root, "state");
  return {
    root,
    quotaDir,
    stateDir,
    env: {
      AI_QUOTA_DIR: quotaDir,
      AGENT_USAGE_STATE_DIR: stateDir
    }
  };
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function captureIo(extra = {}) {
  let out = "";
  let err = "";
  return {
    get stdoutText() {
      return out;
    },
    get stderrText() {
      return err;
    },
    deps: {
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
      ...extra
    }
  };
}

test("[TC-QTA-01][BE-UT] empty or missing cache returns exit 0 with providers [] and clean human output", async (t) => {
  const { env } = makeFixtureEnv(t);
  const nowMs = 1_800_000_000_000;

  const io = captureIo({ env, now: () => nowMs });
  const exitCode = await runCli(["quota", "--json"], io.deps);
  assert.equal(exitCode, 0);
  assert.equal(io.stderrText, "");

  const parsed = JSON.parse(io.stdoutText);
  assert.equal(parsed.generatedAt, new Date(nowMs).toISOString());
  assert.deepEqual(parsed.providers, []);
  assert.equal(parsed.routing.claudeToAgy.routeStatus, "Allowed");
  assert.equal(parsed.routing.agyToClaude.routeStatus, "Allowed");
  assert.match(parsed.routing.claudeToAgy.reason, /fresh 5h and 7d quota/i);

  const tableIo = captureIo({ env, now: () => nowMs });
  const tableExit = await runCli(["quota"], tableIo.deps);
  assert.equal(tableExit, 0);
  assert.match(tableIo.stdoutText, /No cached quota data/i);
});

test("[TC-QTA-02][BE-UT] reads shared cache, applies Critical/Low thresholds, and computes routing", async (t) => {
  const { quotaDir, stateDir, env } = makeFixtureEnv(t);
  const nowSec = 1_800_000_000;
  const nowMs = nowSec * 1000;

  writeJson(path.join(stateDir, "settings.json"), {
    watch: 80,
    low: 60,
    critical: 40,
    cost: 5,
    target: 6,
    refreshMinutes: 1,
    providers: { claude: true, agy: true, copilot: true, codex: false }
  });

  writeJson(path.join(quotaDir, "claude.json"), {
    schema_version: 1,
    provider: "claude",
    captured_at: nowSec - 30,
    pools: {
      default: {
        "5h": { used_pct: 12, remaining_pct: 88, resets_at: nowSec + 3600 },
        "7d": { used_pct: 71, remaining_pct: 29, resets_at: nowSec + 86400 }
      }
    }
  });

  writeJson(path.join(quotaDir, "agy.json"), {
    schema_version: 1,
    provider: "agy",
    captured_at: nowSec - 60,
    active_pool: "gemini",
    pools: {
      gemini: {
        "5h": { used_pct: 9, remaining_pct: 91, resets_at: nowSec + 7200 },
        "7d": { used_pct: 54, remaining_pct: 46, resets_at: nowSec + 172800 }
      }
    }
  });

  const snapshot = await collectQuota({ env, now: () => nowMs });
  assert.equal(snapshot.providers.length, 2);

  const claude = snapshot.providers.find((p) => p.id === "claude");
  assert.equal(claude.name, "Claude Code");
  assert.equal(claude.enabled, true);
  assert.equal(claude.status, "critical"); // 29 <= 40
  assert.equal(claude.updatedAt, new Date((nowSec - 30) * 1000).toISOString());
  assert.deepEqual(claude.windows, [
    {
      label: "5h",
      usedPercent: 12,
      remainingPercent: 88,
      resetsAt: new Date((nowSec + 3600) * 1000).toISOString()
    },
    {
      label: "7d",
      usedPercent: 71,
      remainingPercent: 29,
      resetsAt: new Date((nowSec + 86400) * 1000).toISOString()
    }
  ]);

  const agy = snapshot.providers.find((p) => p.id === "agy");
  assert.equal(agy.name, "Antigravity · Gemini");
  assert.equal(agy.enabled, true);
  assert.equal(agy.status, "low"); // 46 <= 60 and > 40
  assert.equal(agy.windows[0].remainingPercent, 91);
  assert.equal(agy.windows[1].remainingPercent, 46);

  // Default route thresholds (5h critical 30, low 60; 7d critical 30, weeklyFloor 10)
  // Claude 7d=29 <= 30 while 5h=88 >= 60 -> not diverted (5h first rule)
  assert.equal(snapshot.routing.agyToClaude.target, "claude");
  assert.equal(snapshot.routing.agyToClaude.routeStatus, "Allowed");
  assert.equal(snapshot.routing.claudeToAgy.target, "agy");
  assert.equal(snapshot.routing.claudeToAgy.routeStatus, "Allowed");

  const table = formatQuotaTable(snapshot, { now: () => nowMs });
  assert.match(table, /Claude Code/);
  assert.match(table, /Antigravity · Gemini/);
  assert.match(table, /critical/);
  assert.match(table, /5h 88% · 7d 29%/);
  assert.match(table, /Routing:/);
});

test("[TC-QTA-03][BE-UT] classifies stale, unknown, ok, and cooldown exhausted statuses accurately", async (t) => {
  const { quotaDir, stateDir, env } = makeFixtureEnv(t);
  const nowSec = 1_800_000_000;
  const nowMs = nowSec * 1000;

  writeJson(path.join(stateDir, "settings.json"), {
    watch: 80,
    low: 60,
    critical: 30,
    cost: 5,
    target: 6,
    refreshMinutes: 1,
    providers: { claude: true, agy: false, copilot: false, codex: false }
  });

  // Stale (> 300s old) agy snapshot, disabled in settings
  writeJson(path.join(quotaDir, "agy.json"), {
    schema_version: 1,
    provider: "agy",
    captured_at: nowSec - 600,
    pools: {
      gemini: {
        "5h": { used_pct: 5, remaining_pct: 95, resets_at: nowSec + 3600 },
        "7d": { used_pct: 10, remaining_pct: 90, resets_at: nowSec + 86400 }
      }
    }
  });

  // Live claude with all-ok windows
  writeJson(path.join(quotaDir, "claude.json"), {
    schema_version: 1,
    provider: "claude",
    captured_at: nowSec - 10,
    pools: {
      default: {
        "5h": { used_pct: 10, remaining_pct: 90, resets_at: nowSec + 3600 },
        "7d": { used_pct: 25, remaining_pct: 75, resets_at: nowSec + 86400 }
      }
    }
  });

  let snapshot = await collectQuota({ env, now: () => nowMs });
  assert.equal(snapshot.providers.find((p) => p.id === "claude").status, "ok");
  const disabledAgy = snapshot.providers.find((p) => p.id === "agy");
  assert.equal(disabledAgy.enabled, false);
  assert.equal(disabledAgy.status, "stale");

  // Unknown windows
  writeJson(path.join(quotaDir, "claude.json"), {
    schema_version: 1,
    provider: "claude",
    captured_at: nowSec - 10,
    pools: { default: {} }
  });
  snapshot = await collectQuota({ env, now: () => nowMs });
  assert.equal(snapshot.providers.find((p) => p.id === "claude").status, "unknown");

  // Cooldown overrides to critical even when cache is old
  writeJson(path.join(quotaDir, "cooldowns.json"), {
    "agy:gemini": {
      provider: "agy",
      pool: "gemini",
      recorded_at: nowSec - 20,
      cooldown_until: nowSec + 120,
      reason: "429"
    }
  });
  snapshot = await collectQuota({ env, now: () => nowMs });
  assert.equal(snapshot.providers.find((p) => p.id === "agy").status, "critical");
});

test("[TC-QTA-04][BE-UT] --refresh probes enabled providers via injected probe and updates native cache", async (t) => {
  const { quotaDir, stateDir, env } = makeFixtureEnv(t);
  const nowSec = 1_800_000_000;
  const nowMs = nowSec * 1000;

  writeJson(path.join(stateDir, "settings.json"), {
    watch: 80,
    low: 60,
    critical: 30,
    cost: 5,
    target: 6,
    refreshMinutes: 1,
    providers: { claude: true, agy: true, copilot: false, codex: false }
  });

  const probed = [];
  const io = captureIo({
    env,
    now: () => nowMs,
    probe: async (provider) => {
      probed.push(provider);
      if (provider === "claude") {
        return {
          captured: nowMs,
          windows: {
            "5h": { remaining: 75, resetsAt: nowSec + 1000 },
            "7d": { remaining: 50, resetsAt: nowSec + 20000 }
          }
        };
      }
      throw new Error("agy binary missing");
    }
  });

  const exitCode = await runCli(["quota", "--json", "--refresh"], io.deps);
  assert.equal(exitCode, 0);
  assert.deepEqual(probed.sort(), ["agy", "claude"]);
  assert.match(io.stderrText, /agy quota probe: agy binary missing/);
  assert.equal(fs.existsSync(path.join(quotaDir, "native-claude.json")), true);

  const parsed = JSON.parse(io.stdoutText);
  assert.equal(parsed.providers.length, 1);
  assert.equal(parsed.providers[0].id, "claude");
  assert.equal(parsed.providers[0].status, "low"); // 50 <= 60
  assert.equal(parsed.providers[0].windows[0].remainingPercent, 75);
});

test("[TC-QTA-05][BE-UT] rejects invalid quota arguments with exit 1 and no stack trace", async (t) => {
  const { env } = makeFixtureEnv(t);
  const io = captureIo({ env });

  const exitCode = await runCli(["quota", "--unknown-flag"], io.deps);
  assert.equal(exitCode, 1);
  assert.match(io.stderrText, /Unexpected argument: --unknown-flag/);
  assert.doesNotMatch(io.stderrText, /^\s+at\s+/m);
});

test("[TC-QTA-06][BE-UT] respects route-off marker in routing output", async (t) => {
  const { stateDir, env } = makeFixtureEnv(t);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "route-off"), "");

  const snapshot = await collectQuota({ env, now: () => 1_800_000_000_000 });
  assert.equal(snapshot.routing.claudeToAgy.routeStatus, "Off");
  assert.equal(snapshot.routing.agyToClaude.routeStatus, "Off");
});
