import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assessJob, assessPart, chooseRoute, planTasks, readRouteThresholds, splitSessions, resolveRouteThresholds, routeThresholdProblem } from "../plugins/agy/scripts/lib/quota-route.mjs";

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

test("[TC-QAR-14][BE-UT] reports the first threshold ordering violation with its window and numbers", () => {
  assert.equal(routeThresholdProblem(undefined), null);
  assert.deepEqual(routeThresholdProblem({ sevenDay: { weeklyFloor: 55 } }),
    { provider: "claude", window: "sevenDay", weeklyFloor: 55, critical: 30 });
  assert.deepEqual(routeThresholdProblem({ fiveHour: { critical: 70 } }),
    { provider: "claude", window: "fiveHour", critical: 70, low: 60 });
  assert.deepEqual(routeThresholdProblem({ sevenDay: { critical: 40, weeklyFloor: 40 } }),
    { provider: "claude", window: "sevenDay", weeklyFloor: 40, critical: 40 });
  assert.equal(routeThresholdProblem({ providers: { agy: { sevenDay: { weeklyFloor: 5 } } } }), null, "ordered override passes");
  assert.equal(routeThresholdProblem({ providers: { copilot: { sevenDay: { weeklyFloor: 90 } } } }), null, "unknown provider is ignored");
});

test("[TC-QAR-01][BE-UT] diverts a critical destination only to a fresh provider above low", () => {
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

test("[TC-QAR-02][BE-UT] keeps the destination with unavailable, stale, reset or critical alternate quota", () => {
  const settings = { thresholds: limits(20, 40) };
  for (const alternate of [undefined, { state: "aging", effectiveRemainingPct: 100 }, { state: "reset_assumed", effectiveRemainingPct: 100 }]) {
    assert.equal(chooseRoute(quota(alternate, live(0)), settings).target, "agy");
  }
  assert.equal(chooseRoute(quota(live(90), { state: "reset_assumed", effectiveRemainingPct: 100 }), settings).target, "agy");
  assert.equal(chooseRoute(quota(live(0), live(0)), { ...settings, requested: "claude" }).target, "claude");
  assert.equal(chooseRoute(windows({ c5: 20, a5: 0 }), settings).target, "agy");
});

test("[TC-QAR-09][BE-UT] checks 5h first and lets 7d divert only when 5h is also below Low" , () => {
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

test("[TC-QAR-13][BE-UT] lets per-provider thresholds change the decision and falls back to defaults when saved values are invalid", t => {
  assert.equal(chooseRoute(windows({ a5: 25 }), {}).target, "claude");
  const perAgy = resolveRouteThresholds({ providers: { agy: { fiveHour: { critical: 20 } } } });
  assert.equal(chooseRoute(windows({ a5: 25 }), { thresholds: perAgy }).target, "agy");
  const sevenDayOnly = resolveRouteThresholds({ sevenDay: { critical: 50 } });
  assert.equal(chooseRoute(windows({ a5: 50, a7: 45, c5: 90 }), { thresholds: sevenDayOnly }).target, "claude", "7d critical is separate from 5h");
  assert.equal(chooseRoute(windows({ a5: 50, a7: 45, c5: 90 }), {}).target, "agy", "default 7d critical stays at 30");

  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-route-thresholds-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { AGENT_USAGE_STATE_DIR: dir };
  const settingsFile = path.join(dir, "settings.json");
  fs.writeFileSync(settingsFile, JSON.stringify({ routeThresholds: {
    fiveHour: { critical: 20, low: 50 }, sevenDay: { weeklyFloor: 5 }, providers: { agy: { fiveHour: { critical: 25 } } }
  } }));
  assert.deepEqual(readRouteThresholds(env), {
    claude: { fiveHour: { critical: 20, low: 50 }, sevenDay: { critical: 30, weeklyFloor: 5 } },
    agy: { fiveHour: { critical: 25, low: 50 }, sevenDay: { critical: 30, weeklyFloor: 5 } }
  });
  fs.writeFileSync(settingsFile, JSON.stringify({ routeThresholds: { fiveHour: { critical: 60, low: 50 } } }));
  assert.deepEqual(readRouteThresholds(env), resolveRouteThresholds(undefined));
  fs.writeFileSync(settingsFile, "{not json");
  assert.deepEqual(readRouteThresholds(env), resolveRouteThresholds(undefined));
});

test("[TC-QAR-15][BE-UT] assesses each job against both providers: stay, alternate, split or none", () => {
  const job = (sessions, args) => assessJob(windows(args), { requested: "agy", sessions, costPerSession: 5 });
  assert.equal(job(1, { a5: 90, a7: 90, c5: 90, c7: 90 }).decision, "stay");
  assert.equal(job(1, { a5: 32, a7: 90, c5: 90, c7: 90 }).target, "claude", "agy 27% after the job, claude fits");
  assert.equal(job(4, { a5: 45, a7: 90, c5: 45, c7: 90 }).decision, "split", "each side takes half: 35% left");
  assert.equal(job(10, { a5: 35, a7: 90, c5: 35, c7: 90 }).decision, "none");
  assert.equal(assessJob({ agy: windows({ a5: 32, a7: 90 }).agy }, { requested: "agy", sessions: 1 }).decision, "none", "no fresh claude quota to receive the job");
});

test("[TC-QAR-18][BE-UT] reserved running-load subtracts from agy only and can flip the decision", () => {
  const job = (args, opts = {}) => assessJob(windows(args), { requested: "agy", sessions: 1, costPerSession: 5, ...opts });
  // agy lands at 42% after the job and claude at 85%: both fit, so stay.
  assert.equal(job({ a5: 47, c5: 90 }).decision, "stay");
  assert.equal(job({ a5: 47, c5: 90 }, { reserved: 0 }).decision, "stay", "reserved 0 keeps the current decision");
  // 25% already running pushes agy to 17%, below Critical; claude still fits.
  const diverted = job({ a5: 47, c5: 90 }, { reserved: 25 });
  assert.equal(diverted.decision, "alternate");
  assert.equal(diverted.target, "claude");
  // Enough reserved that neither side fits and the split halves fail too.
  const none = job({ a5: 47, c5: 32 }, { reserved: 30 });
  assert.equal(none.decision, "none");
  assert.equal(none.checks[1].five, 32 - 5, "the claude check ignores reserved");
  // A claude job is untouched by reserved (agy-only subtraction).
  assert.equal(assessJob(windows({ a5: 47, c5: 90 }), { requested: "claude", sessions: 1, costPerSession: 5, reserved: 40 }).decision, "stay");
});

test("[TC-QAR-16][BE-IT] route --sessions reports whether a job fits on either provider", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-job-route-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));
  const env = { ...process.env, CLAUDECODE: "1", AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, CLAUDE_PLUGIN_DATA: path.join(dir, "data") };
  const writeQuota = (provider, pool, remaining) => {
    const now = Math.floor(Date.now() / 1000);
    const window = { remaining_pct: remaining, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, `${provider}.json`), JSON.stringify({ captured_at: now, pools: { [pool]: { "5h": window, "7d": window } } }));
  };
  writeQuota("agy", "gemini", 40);
  writeQuota("claude", "default", 90);
  const run = (...args) => spawnSync(process.execPath, [script, "route", ...args], { cwd: dir, env, encoding: "utf8" });
  const job = (...args) => JSON.parse(run("--json", ...args).stdout).job;

  assert.equal(job("--sessions", "1").decision, "stay", "agy 35% after one 5% session");
  assert.equal(job("--sessions", "3").target, "claude", "agy 25% after three sessions, claude has room");
  assert.equal(run("--sessions", "0").status, 1);
});

test("[TC-QAR-17][BE-IT] route --sessions names the open AODD task from the progress file", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-aodd-route-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plans = path.join(dir, "plans", "per-job-route");
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(path.join(plans, "ai-sdlc-task-progress.md"), "- [x] Done step\n- [ ] Wire the job panel\n");
  const script = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));
  const env = { ...process.env, CLAUDECODE: "1", AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, AGENT_MEMORY_ROOT: dir };
  const now = Math.floor(Date.now() / 1000);
  const window = { remaining_pct: 90, resets_at: now + 600 };
  fs.writeFileSync(path.join(dir, "claude.json"), JSON.stringify({ captured_at: now, pools: { default: { "5h": window, "7d": window } } }));
  fs.writeFileSync(path.join(dir, "agy.json"), JSON.stringify({ captured_at: now, pools: { gemini: { "5h": window, "7d": window } } }));
  const result = spawnSync(process.execPath, [script, "route", "--sessions", "1", "--json"], { cwd: dir, env, encoding: "utf8" });
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.aodd.nextTask, "Wire the job panel");
  assert.equal(payload.aodd.progressFile, path.join(plans, "ai-sdlc-task-progress.md"));
});

test("[TC-QAR-03][BE-IT] Claude companion diverts before spawning agy and honors an explicit override", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-auto-route-"));  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));  const log = path.join(dir, "calls");
  const data = path.join(dir, "data");
  const script = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));
  const env = {
    ...process.env, CLAUDECODE: "1", CLAUDE_PLUGIN_DATA: data, AI_QUOTA_DIR: dir,
    AGENT_USAGE_STATE_DIR: dir, PATH: dir + path.delimiter + process.env.PATH, AGY_STUB_LOG: log
  };
  fs.writeFileSync(path.join(dir, "agy"),
    '#!/bin/sh\nprintf "%s\\n" "$1" >> "$AGY_STUB_LOG"\nprintf "%s\\n" ok\n', { mode: 0o755 });
  const writeQuota = (provider, pool, remaining, expired = false) => {
    const now = Math.floor(Date.now() / 1000);
    const window = { remaining_pct: remaining, resets_at: now + (expired ? -1 : 600) };
    fs.writeFileSync(path.join(dir, provider + ".json"), JSON.stringify({
      captured_at: now, pools: { [pool]: { "5h": window, "7d": window } }
    }));
  };
  writeQuota("agy", "gemini", 12);
  writeQuota("claude", "default", 90);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: "utf8" });

  for (const command of ["task", "review", "adversarial-review"]) {
    const result = run(command, "--background", "--json", "Test delegation");
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stdout, result.stderr);
    const event = JSON.parse(result.stdout);
    assert.equal(event.status, "diverted");
    assert.equal(event.target, "claude");
    assert.match(event.message, /Recommend: run this job in Claude instead of agy.*not started.*12% remaining.*agy 5h 12%, 7d 12% \(Critical 30%, Low 60%, weekly floor 10%\).*--route off.*ask which/);
  }
  const rescue = run("task", "--route-check", "--json", "Test rescue");
  assert.equal(rescue.status, 1, rescue.stderr);
  assert.equal(JSON.parse(rescue.stdout).kind, "rescue");
  assert.equal(fs.existsSync(log), false, "even agy model/version discovery must be skipped");
  const [workspace] = fs.readdirSync(path.join(data, "state"));
  const ledgerPath = path.join(data, "state", workspace, "usage.jsonl");
  const events = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.map(({ kind, requested, target }) => [kind, requested, target]), [
    ["task", "agy", "claude"], ["review", "agy", "claude"], ["adversarial-review", "agy", "claude"], ["rescue", "agy", "claude"]
  ]);

  const bypass = run("task", "--route", "off", "Test override");
  assert.equal(bypass.status, 0, bypass.stderr);
  assert.match(fs.readFileSync(log, "utf8"), /--dangerously-skip-permissions/);
  assert.equal(run("task", "--route-check", "--route", "off", "Test rescue override").status, 0);
  fs.writeFileSync(path.join(dir, "route-off"), "");
  assert.equal(run("task", "--route-check", "Test persisted override").status, 0);
  fs.unlinkSync(path.join(dir, "route-off"));

  writeQuota("agy", "gemini", 1, true);
  assert.equal(run("task", "Test post-reset").status, 0);
  writeQuota("agy", "gemini", 90);
  writeQuota("claude", "default", 10);
  const recommendation = run("task", "Test recommendation");
  assert.equal(recommendation.status, 0);
  assert.match(recommendation.stderr, /recommends delegating to agy.*claude 5h/);
});

test("[TC-QAR-11][BE-IT] a diversion recommends with the brief, and --route off overrides with a ledger note", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-route-brief-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const memory = path.join(dir, "memory");
  const progress = path.join(memory, "plans", "feature-x", "ai-sdlc-task-progress.md");
  fs.mkdirSync(path.dirname(progress), { recursive: true });
  fs.writeFileSync(progress, "- [x] Done task\n- [ ] Wire the recommendation\n- [ ] Later\n");
  const data = path.join(dir, "data");
  const script = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));
  const env = {
    ...process.env, CLAUDECODE: "1", CLAUDE_PLUGIN_DATA: data, AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir,
    AGENT_MEMORY_ROOT: memory, PATH: dir + path.delimiter + process.env.PATH
  };
  fs.writeFileSync(path.join(dir, "agy"), '#!/bin/sh\nprintf "%s\\n" ok\n', { mode: 0o755 });
  const now = Math.floor(Date.now() / 1000);
  for (const [provider, pool, remaining] of [["agy", "gemini", 12], ["claude", "default", 90]]) {
    const window = { remaining_pct: remaining, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, provider + ".json"), JSON.stringify({ captured_at: now, pools: { [pool]: { "5h": window, "7d": window } } }));
  }
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: "utf8" });

  const advised = run("task", "--background", "--json", "Test delegation");
  assert.equal(advised.status, 1, advised.stderr);
  const event = JSON.parse(advised.stdout);
  assert.equal(event.status, "diverted");
  assert.match(event.message, new RegExp(`Brief: read ${progress.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*first open task: Wire the recommendation`));

  const overridden = run("task", "--route", "off", "Test override");
  assert.equal(overridden.status, 0, overridden.stderr);
  assert.match(overridden.stderr, /Auto-Route override.*Wire the recommendation/);
  const [workspace] = fs.readdirSync(path.join(data, "state"));
  const ledger = fs.readFileSync(path.join(data, "state", workspace, "usage.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(ledger.map(({ status, requested, target }) => [status, requested, target]).slice(0, 2), [
    ["diverted", "agy", "claude"], ["overridden", "agy", "claude"]
  ]);
});

test("[TC-QAR-19][BE-UT] planTasks assigns any number of tasks in order and subtracts each from the next", () => {
  // agy 5h 70%, claude 55%; six tasks at 5%/session, from claude (the source side is preferred).
  const tasks = [2, 1, 2, 1, 3, 2].map(sessions => ({ sessions, text: "t" }));
  const plan = planTasks(windows({ a5: 70, c5: 55 }), { requested: "claude", tasks, costPerSession: 5 });
  assert.deepEqual(plan.parts.map(part => part.provider), ["claude", "claude", "agy", "claude", "agy", "agy"]);
  assert.deepEqual(plan.parts.map(part => part.index), [1, 2, 3, 4, 5, 6]);
  assert.equal(plan.feasible, true);
  // claude 55 - 10 - 5 = 40; task 3 (10%) would leave 30 = Critical, so it goes to agy.
  assert.equal(plan.parts[2].five, 60);

  // A pinned task is never moved: it does not fit on its own side and the plan is infeasible.
  const pinned = planTasks(windows({ a5: 90, c5: 40 }), { requested: "agy", tasks: [{ sessions: 4, provider: "claude" }] });
  assert.deepEqual([pinned.parts[0].provider, pinned.parts[0].fits, pinned.parts[0].pinned, pinned.feasible], ["claude", false, true, false]);

  // Neither side clears Critical, so the task is marked as not fitting.
  const none = planTasks(windows({ a5: 40, c5: 40 }), { tasks: [{ sessions: 4 }] });
  assert.equal(none.feasible, false);

  // Load already running on agy pushes the first task to claude.
  const diverted = planTasks(windows({ a5: 47, c5: 90 }), { tasks: [{ sessions: 2 }], reserved: 20 });
  assert.equal(diverted.parts[0].provider, "claude");

  // --parts spreads sessions as evenly as possible and never makes an empty task.
  assert.deepEqual(splitSessions(7, 3), [3, 2, 2]);
  assert.deepEqual(splitSessions(2, 5), [1, 1]);

  // assessPart checks both windows: critical exactly on the 5h boundary does not fit.
  assert.equal(assessPart(windows({ a5: 35 }), { provider: "agy", load: 5 }).fits, false);
  assert.equal(assessPart(windows({ a5: 36 }), { provider: "agy", load: 5 }).fits, true);
});

test("[TC-QAR-20][BE-IT] plan proposes parts and task --split refuses to send without --confirm", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "agy-split-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../plugins/agy/scripts/agy-companion.mjs", import.meta.url));
  const data = path.join(dir, "data");
  const env = { ...process.env, CLAUDECODE: "1", AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, CLAUDE_PLUGIN_DATA: data };
  const writeQuota = (provider, pool, remaining) => {
    const now = Math.floor(Date.now() / 1000);
    const window = { remaining_pct: remaining, resets_at: now + 600 };
    fs.writeFileSync(path.join(dir, `${provider}.json`), JSON.stringify({ captured_at: now, pools: { [pool]: { "5h": window, "7d": window } } }));
  };
  writeQuota("agy", "gemini", 47);
  writeQuota("claude", "default", 90);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: "utf8" });

  const proposed = run("plan", "--sessions", "6", "--parts", "2", "--cost", "5", "--json", "Ship the feature");
  assert.equal(proposed.status, 0, proposed.stderr);
  const payload = JSON.parse(proposed.stdout);
  assert.equal(payload.status, "proposed");
  assert.equal(payload.feasible, true);
  assert.deepEqual(payload.parts.map(part => part.provider), ["agy", "claude"]);
  assert.ok(fs.existsSync(payload.proposalFile), "proposal file is written");
  assert.ok(payload.proposalFile.startsWith(path.join(dir, "plans") + path.sep), "the same folder the agy-side plugin uses");
  const stored = JSON.parse(fs.readFileSync(payload.proposalFile, "utf8"));
  assert.equal(stored.parts.length, 2);
  assert.match(stored.parts[0].text, /^Ship the feature/);

  const tasksFile = path.join(dir, "tasks.json");
  fs.writeFileSync(tasksFile, JSON.stringify([{ text: "a", sessions: 1 }, { text: "b", sessions: 1, provider: "claude" }, "c"]));
  const listed = JSON.parse(run("plan", "--tasks-file", tasksFile, "--json").stdout);
  assert.deepEqual(listed.parts.map(part => [part.text, part.provider]), [["a", "agy"], ["b", "claude"], ["c", "agy"]]);

  const refused = run("task", "--split", payload.proposalFile);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--confirm/);
});
