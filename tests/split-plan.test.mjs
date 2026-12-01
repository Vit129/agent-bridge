import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readProposal, readTasksInput, sendSplit } from "../plugins/agy/scripts/lib/split-plan.mjs";

const win = pct => ({ state: "live", effectiveRemainingPct: pct });
const quota = ({ c5 = 90, a5 = 90 } = {}) => ({
  claude: { pools: { default: { "5h": win(c5), "7d": win(90) } } },
  agy: { pools: { gemini: { "5h": win(a5), "7d": win(90) } } }
});
const part = (index, provider, extra = {}) => ({ index, provider, text: `task ${index}`, sessions: 1, dependsOn: [], ...extra });
const fakeRunners = (calls, exitCodes = {}) => ({
  claude: async p => { calls.push(["claude", p.index]); return { exitCode: exitCodes[p.index] ?? 0, rendered: "ok" }; },
  agy: async p => { calls.push(["agy", p.index]); return { exitCode: exitCodes[p.index] ?? 0, rendered: "ok" }; }
});

test("[TC-SPL-01][BE-UT] sendSplit sends each task to the provider it names and logs the source side", async () => {
  const calls = [];
  const events = [];
  const proposal = { from: "claude", agyPool: "gemini", costPerSession: 5, parts: [part(1, "claude"), part(2, "agy"), part(3, "claude")] };
  const outcome = await sendSplit(proposal, { runners: fakeRunners(calls), readQuota: () => quota(), ledger: e => events.push(e) });
  assert.deepEqual(calls, [["claude", 1], ["agy", 2], ["claude", 3]]);
  assert.equal(outcome.status, "split-sent");
  assert.ok(events.every(e => e.from === "claude"));
});

test("[TC-SPL-02][BE-UT] sendSplit re-checks quota with earlier tasks and stops instead of moving a task", async () => {
  const calls = [];
  // claude 5h 42%: task 1 (5%) leaves 37; task 2 would leave 32 then task 3 hits 27 <= Critical 30.
  const proposal = { from: "claude", agyPool: "gemini", costPerSession: 5, parts: [part(1, "claude"), part(2, "claude"), part(3, "claude")] };
  const outcome = await sendSplit(proposal, { runners: fakeRunners(calls), readQuota: () => quota({ c5: 42 }) });
  assert.deepEqual(calls.map(c => c[1]), [1, 2]);
  assert.equal(outcome.status, "split-stopped");
  assert.match(outcome.stopped, /Task 3 no longer fits on claude/);
});

test("[TC-SPL-03][BE-UT] a failed task stops the run and its dependents are not sent", async () => {
  const calls = [];
  const proposal = { from: "agy", agyPool: "gemini", costPerSession: 5, parts: [part(1, "agy"), part(2, "claude", { dependsOn: [1] })] };
  const outcome = await sendSplit(proposal, { runners: fakeRunners(calls, { 1: 2 }), readQuota: () => quota() });
  assert.deepEqual(calls, [["agy", 1]]);
  assert.match(outcome.stopped, /Task 1 failed on agy/);
});

test("[TC-SPL-04][BE-UT] task input and proposal files reject unknown providers and empty tasks", t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "split-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "bad.json"), JSON.stringify([{ text: "x", provider: "gpt" }]));
  assert.throws(() => readTasksInput({ tasksFile: "bad.json", cwd: dir }), /provider must be claude or agy/);
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ parts: [{ index: 1, provider: "claude", text: " " }] }));
  assert.throws(() => readProposal(path.join(dir, "plan.json")), /has no text/);
});

test("[TC-SPL-05][BE-IT] the agy-side companion proposes a plan from claude and refuses to send without --confirm", t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "cc-split-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Math.floor(Date.now() / 1000);
  for (const [file, pool, pct] of [["claude", "default", 90], ["native-agy", "gemini", 90]]) {
    const w = { remaining_pct: pct, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, `${file}.json`), JSON.stringify({ captured_at: now, pools: { [pool]: { "5h": w, "7d": w } } }));
  }
  const script = fileURLToPath(new URL("../plugins/cc-for-agy/scripts/claude-companion.mjs", import.meta.url));
  const env = { ...process.env, AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, PLUGIN_DATA: path.join(dir, "data") };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: "utf8" });
  const proposed = run("plan", "--sessions", "4", "--parts", "2", "--json", "Ship it");
  assert.equal(proposed.status, 0, proposed.stderr);
  const payload = JSON.parse(proposed.stdout);
  assert.equal(payload.from, "claude");
  assert.deepEqual(payload.parts.map(p => p.provider), ["claude", "claude"]);
  const refused = run("split", payload.proposalFile);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--confirm/);
});
