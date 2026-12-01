import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chooseRoute, resolveRouteThresholds } from "../plugins/cc-for-agy/scripts/lib/quota-route.mjs";
import { resolveStateDir } from "../plugins/cc-for-agy/scripts/lib/state.mjs";
import { REVERSE_LIB_FILES, SHARED_LIB_FILES } from "../scripts/build-cc-for-agy.mjs";

const live = effectiveRemainingPct => ({ state: "live", effectiveRemainingPct });
// Same critical for both windows, so the cases below keep their original meaning.
const limits = (critical, low) => resolveRouteThresholds({ fiveHour: { critical, low }, sevenDay: { critical } });
const quota = (claude, agy) => ({
  claude: { pools: { default: { "5h": live(90), "7d": claude } } },
  agy: { pools: { gemini: { "5h": agy, "7d": live(90) } } }
});
// Per-window builder: values are remaining % (or a quota object for a stale window).
const win = value => (typeof value === "number" ? live(value) : value);
const windows = ({ c5 = 90, c7 = 90, a5 = 90, a7 = 90 }) => ({
  claude: { pools: { default: { "5h": win(c5), "7d": win(c7) } } },
  agy: { pools: { gemini: { "5h": win(a5), "7d": win(a7) } } }
});

test("[TC-QAR-05][BE-UT] diverts a critical destination only to a fresh provider above low", () => {
  const settings = { thresholds: limits(20, 40) };
  assert.deepEqual(chooseRoute(quota(live(41), live(20)), settings), {
    target: "claude",
    reason: "agy 5h quota is critical (20% remaining).",
    detail: { five: 20, week: 90, critical: 20, low: 40, weeklyFloor: 10 }
  });
  assert.equal(chooseRoute(windows({ c5: 40, a5: 20 }), settings).target, "agy");
  assert.equal(chooseRoute(quota(live(20), live(21)), settings).target, "agy");
  assert.equal(chooseRoute(windows({ c5: 20, a5: 80 }), { ...settings, requested: "claude" }).target, "agy");
});

test("[TC-QAR-06][BE-UT] keeps the destination with unavailable, stale, reset or critical alternate quota", () => {
  const settings = { thresholds: limits(20, 40) };
  for (const alternate of [undefined, { state: "aging", effectiveRemainingPct: 100 }, { state: "reset_assumed", effectiveRemainingPct: 100 }]) {
    assert.equal(chooseRoute(quota(alternate, live(0)), settings).target, "agy");
  }
  assert.equal(chooseRoute(quota(live(90), { state: "reset_assumed", effectiveRemainingPct: 100 }), settings).target, "agy");
  assert.equal(chooseRoute(quota(live(0), live(0)), { ...settings, requested: "claude" }).target, "claude");
  assert.equal(chooseRoute(windows({ c5: 20, a5: 0 }), settings).target, "agy");
});

test("[TC-QAR-10][BE-UT] checks 5h first and lets 7d divert only when 5h is also below Low" , () => {
  const settings = { thresholds: limits(40, 60) };
  const expectStay = (parts, reason) => {
    const route = chooseRoute(windows(parts), settings);
    assert.equal(route.target, "agy");
    if (reason) assert.match(route.reason, reason);
  };
  assert.deepEqual(chooseRoute(windows({ a5: 40 }), settings), {
    target: "claude", reason: "agy 5h quota is critical (40% remaining).",
    detail: { five: 40, week: 90, critical: 40, low: 60, weeklyFloor: 10 }
  });
  expectStay({ a5: 93, a7: 31 }, /not critical/);
  expectStay({ a5: 60, a7: 11 }, /not critical/);
  assert.deepEqual(chooseRoute(windows({ a5: 59, a7: 40 }), settings), {
    target: "claude", reason: "agy 7d quota is critical (40% remaining) and 5h is below Low (59% remaining).",
    detail: { five: 59, week: 40, critical: 40, low: 60, weeklyFloor: 10 }
  });
  expectStay({}, /not critical/);
  assert.equal(chooseRoute(windows({ a5: 100, a7: 5 }), settings).reason, "agy 7d quota is at the weekly floor (5% remaining, floor 10%).");
  assert.equal(chooseRoute(windows({ a5: 100, a7: 5 }), settings).target, "claude");
  expectStay({ a5: 100, a7: 95 }, /not critical/);
  assert.match(chooseRoute(windows({ a5: 0, a7: 5 }), settings).reason, /^agy 5h quota is critical/);
  expectStay({ a5: 100, a7: 5, c5: 60 }, /claude 5h quota is not above Low/);
  expectStay({ a5: 20, c5: 60 }, /claude 5h quota is not above Low/);
  assert.equal(chooseRoute(windows({ a5: 20, c5: 90, c7: 5 }), settings).target, "claude", "alternate 7d does not block a diversion");
  expectStay({ a5: 20, a7: { state: "aging", effectiveRemainingPct: 100 } }, /fresh/);
  expectStay({ a5: 20, c7: { state: "reset_assumed", effectiveRemainingPct: 100 } }, /fresh/);
});

test("[TC-QAR-07][BE-IT] companion and ask_claude refuse the critical destination before spawning Claude", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "claude-auto-route-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "claude");
  const calls = path.join(dir, "calls");
  const env = {
    ...process.env, CC_PLUGIN_AGY_ACTIVE: "", AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir,
    PLUGIN_DATA: dir, CLAUDE_BIN: binary, CLAUDE_STUB_LOG: calls
  };
  // Drain the prompt before exiting so the child cannot close stdin during the write.
  fs.writeFileSync(binary, `#!/bin/sh
printf 'called\\n' >> "$CLAUDE_STUB_LOG"
/bin/cat >/dev/null || exit 1
printf '%s\\n' '{"result":"ok"}'
`, { mode: 0o755 });
  const now = Math.floor(Date.now() / 1000);
  for (const [file, pool, remaining] of [["claude", "default", 16], ["native-agy", "gemini", 94]]) {
    const window = { remaining_pct: remaining, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, file + ".json"), JSON.stringify({
      captured_at: now, pools: { [pool]: { "5h": window, "7d": window } }
    }));
  }
  const companion = fileURLToPath(new URL("../plugins/cc-for-agy/scripts/claude-companion.mjs", import.meta.url));
  const mcp = fileURLToPath(new URL("../plugins/cc-for-agy/scripts/ask-claude-mcp.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [companion, "ask", "--json", ...args, "Test delegation"], { cwd: dir, env, encoding: "utf8" });
  const ask = (route) => {
    const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "ask_claude", arguments: { prompt: "Test MCP", route }
    } };
    const result = spawnSync(process.execPath, [mcp], { cwd: dir, env, input: JSON.stringify(request) + "\n", encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).result;
  };
  const refused = run("--background");
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(JSON.parse(refused.stdout).target, "agy");
  const reply = ask();
  assert.equal(reply.isError, true);
  assert.match(reply.content[0].text, /diverted to agy.*claude 5h quota is critical/);
  assert.equal(fs.existsSync(calls), false);

  const ledger = fs.readFileSync(path.join(resolveStateDir(dir, env), "usage.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(ledger.map(({ kind, status, target }) => [kind, status, target]), [
    ["ask", "diverted", "agy"], ["mcp:ask_claude", "diverted", "agy"]
  ]);
  const overridden = run("--route", "off");
  assert.equal(overridden.status, 0, overridden.stderr);
  assert.equal(ask("off").isError, false);
  assert.equal(fs.readFileSync(calls, "utf8"), "called\ncalled\n");
});

test("[TC-QAR-08][BE-IT] plugins/cc-for-agy shared libs match plugins/agy/scripts/lib/", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const file of [...SHARED_LIB_FILES, ...REVERSE_LIB_FILES]) {
    const src = fs.readFileSync(path.join(root, "plugins/agy/scripts/lib", file), "utf8");
    const copy = fs.readFileSync(path.join(root, "plugins/cc-for-agy/scripts/lib", file), "utf8");
    assert.equal(copy, src, `${file} differs between plugins/agy and plugins/cc-for-agy; run node scripts/build-cc-for-agy.mjs`);
  }
  assert.ok(SHARED_LIB_FILES.includes("split-plan.mjs") && REVERSE_LIB_FILES.includes("claude.mjs"));
});

test("[TC-QAR-12][BE-UT] --route off on a would-divert Claude job passes but is recorded as an override", t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "claude-route-override-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Math.floor(Date.now() / 1000);
  for (const [file, pool, remaining] of [["claude", "default", 10], ["native-agy", "gemini", 94]]) {
    const window = { remaining_pct: remaining, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, file + ".json"), JSON.stringify({ captured_at: now, pools: { [pool]: { "5h": window, "7d": window } } }));
  }
  const env = { ...process.env, AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, PLUGIN_DATA: dir, AGENT_MEMORY_ROOT: path.join(dir, "none") };
  const script = fileURLToPath(new URL("../plugins/cc-for-agy/scripts/claude-companion.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "ask", "--route", "off", "--dry-run", "--json", "Test"], { cwd: dir, env, encoding: "utf8" });
  assert.match(result.stderr, /Auto-Route override: running in Claude although the rule recommends agy/);
  const ledger = fs.readFileSync(path.join(resolveStateDir(dir, env), "usage.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(ledger.map(({ status, requested, target }) => [status, requested, target]).slice(0, 1), [["overridden", "claude", "agy"]]);
});
