import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runTeamCommand } from "../plugins/agy/scripts/features/team.mjs";
import { buildClaudeArgs } from "../plugins/agy/scripts/lib/claude.mjs";
import { createRealRunners } from "../plugins/agy/scripts/lib/team-adapters.mjs";
import { overBudget } from "../plugins/agy/scripts/lib/team-budget.mjs";
import { send, takeMail } from "../plugins/agy/scripts/lib/team-mail.mjs";
import { HISTORY_CAP_TOKENS, runTeam, runTurn, sendAndWake } from "../plugins/agy/scripts/lib/team-runner.mjs";
import { claimTask, initTeam, readTasks, setStatus } from "../plugins/agy/scripts/lib/team-store.mjs";
import { watchTurn } from "../plugins/agy/scripts/lib/team-stall.mjs";

const store = fileURLToPath(new URL("../plugins/agy/scripts/lib/team-store.mjs", import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(tmpdir(), "team-mode-"));
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const newRepo = () => {
  const repo = tmp();
  git(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@t"], ["user.name", "t"], ["core.autocrlf", "false"]]) git(repo, "config", k, v);
  fs.writeFileSync(path.join(repo, "shared.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return repo;
};
const newTeam = (tasks, extra = {}) => {
  const dir = path.join(tmp(), "team");
  initTeam(dir, tasks);
  return { dir, repo: newRepo(), teamId: "t", base: "main", concurrency: 1, pollMs: 10, ...extra };
};
const usage = total => ({ tokens: { total_tokens: total } });
const T = (id, extra = {}) => ({ id, text: `do ${id}`, owned_files: [`${id}.txt`], provider: "claude", ...extra });
// Stub model: writes <task>.txt in the worktree and says [done].
const writer = (log = [], total = 100) => async req => {
  const id = /Task (\w+):/.exec(req.prompt)?.[1];
  log.push({ id, resume: req.resume, prompt: req.prompt });
  if (id) fs.writeFileSync(path.join(req.cwd, `${id}.txt`), id);
  return { exitCode: 0, rendered: "[done] ok", sessionId: "s1", usage: usage(total) };
};

test("[TC-TEAM-01][BE-UT] claim is atomic across processes: one winner for one task", async () => {
  const dir = path.join(tmp(), "team");
  initTeam(dir, [T("a")]);
  const script = `import {claimTask} from ${JSON.stringify(pathToFileURL(store).href)}; console.log(JSON.stringify(claimTask(${JSON.stringify(dir)}, process.argv[1])))`;
  const outs = await Promise.all(["w1", "w2", "w3", "w4"].map(w => new Promise(resolve => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, w]);
    let out = "";
    child.stdout.on("data", d => { out += d; });
    child.on("close", () => resolve(JSON.parse(out)));
  })));
  assert.equal(outs.filter(Boolean).length, 1);
  assert.equal(readTasks(dir)[0].status, "claimed");
});

test("[TC-TEAM-02][BE-UT] a task is claimable only after its deps are merged", () => {
  const dir = path.join(tmp(), "team");
  initTeam(dir, [T("a"), T("b", { deps: ["a"] })]);
  assert.equal(claimTask(dir, "w1").id, "a");
  assert.equal(claimTask(dir, "w2"), null);
  setStatus(dir, "a", "done");
  assert.equal(claimTask(dir, "w2"), null);
  setStatus(dir, "a", "merged");
  assert.equal(claimTask(dir, "w2").id, "b");
});

test("[TC-TEAM-03][BE-UT] deps order through runTeam: a merges before b starts", async () => {
  const log = [];
  const ctx = newTeam([T("a"), T("b", { deps: ["a"] })], { concurrency: 2 });
  ctx.runners = { claude: writer(log), agy: writer(log) };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-merged", out.stopped);
  assert.deepEqual(log.map(l => l.id), ["a", "b"]);
  assert.ok(fs.existsSync(path.join(ctx.worktreeRoot, "integration", "b.txt")));
});

test("[TC-TEAM-04][BE-UT] mailbox: 300 chars, 5 per worker per task, delta delivery", () => {
  const dir = path.join(tmp(), "team");
  initTeam(dir, [T("a"), T("b")]);
  claimTask(dir, "w1");
  claimTask(dir, "w2");
  assert.throws(() => send(dir, "w1", "w2", "x".repeat(301)), /300/);
  for (let i = 1; i <= 5; i += 1) send(dir, "w1", "w2", `m${i}`);
  assert.throws(() => send(dir, "w1", "w2", "m6"), /already sent 5/);
  assert.deepEqual(takeMail(dir, "w2").map(m => m.text), ["m1", "m2", "m3", "m4", "m5"]);
  assert.deepEqual(takeMail(dir, "w2"), []);
  send(dir, "w2", "w1", "back");
  assert.deepEqual(takeMail(dir, "w1").map(m => m.text), ["back"]);
});

test("[TC-TEAM-05][BE-UT] blocking wakes: coalesced within 30 s, capped at 2 per task", () => {
  const dir = path.join(tmp(), "team");
  initTeam(dir, [T("a"), T("b")]);
  claimTask(dir, "w1");
  claimTask(dir, "w2");
  const wakes = [];
  const at = ms => ({ blocking: true, now: 1_000_000 + ms });
  wakes.push(send(dir, "w1", "w2", "q1", at(0)).wake);
  wakes.push(send(dir, "w1", "w2", "q2", at(10_000)).wake);
  wakes.push(send(dir, "w1", "w2", "q3", at(40_000)).wake);
  wakes.push(send(dir, "w1", "w2", "q4", at(80_000)).wake);
  assert.deepEqual(wakes, ["start", "coalesced", "start", "capped"]);
  assert.equal(takeMail(dir, "w2").length, 4);
});

test("[TC-TEAM-06][BE-UT] sendAndWake runs one short answer turn on the resumed session", async () => {
  const log = [];
  const ctx = newTeam([T("a"), T("b")]);
  claimTask(ctx.dir, "w1");
  claimTask(ctx.dir, "w2");
  ctx.worktreeRoot = path.join(ctx.dir, "worktrees");
  fs.mkdirSync(path.join(ctx.worktreeRoot, "b"), { recursive: true });
  ctx.runners = { claude: async req => { log.push(req); return { exitCode: 0, rendered: "yes, use v2", sessionId: "s9", usage: usage(50) }; } };
  await sendAndWake(ctx, "w1", "w2", "which api?", { blocking: true });
  assert.equal(log.length, 1);
  assert.match(log[0].prompt, /which api\?/);
  assert.deepEqual(takeMail(ctx.dir, "w1").map(m => m.text), ["yes, use v2"]);
  await sendAndWake(ctx, "w1", "w2", "again", { blocking: false });
  assert.equal(log.length, 1, "non-blocking mail starts no turn");
});

test("[TC-TEAM-07][BE-UT] session is resumed below the history cap and fresh above it", async () => {
  const seen = [];
  const ctx = newTeam([T("a")]);
  ctx.runners = { claude: async req => { seen.push(req.resume); return { exitCode: 0, rendered: "ok", sessionId: "S", usage: usage(seen.length === 1 ? 10_000 : HISTORY_CAP_TOKENS + 1) }; } };
  const turn = () => runTurn(ctx, { worker: "w1", task: { id: "a", model: null }, provider: "claude", prompt: "p", cwd: ctx.repo });
  await turn();
  await turn();
  await turn();
  assert.deepEqual(seen, [null, "S", null]);
  assert.equal(seen[0], null);
});

test("[TC-TEAM-08][BE-UT] owned_files: an edit outside the list blocks the task", async () => {
  const ctx = newTeam([T("a", { owned_files: ["only/"] })]);
  ctx.runners = { claude: writer() };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-stopped");
  const task = readTasks(ctx.dir)[0];
  assert.equal(task.status, "blocked");
  assert.match(task.reason, /outside owned_files: a\.txt/);
});

test("[TC-TEAM-09][BE-UT] merge queue is sequential; one conflict gets one fix turn then merges", async () => {
  const log = [];
  const ctx = newTeam([T("a", { owned_files: [] }), T("b", { owned_files: [] })], { concurrency: 2 });
  ctx.runners = {
    claude: async req => {
      log.push(req.prompt);
      if (/conflicted/.test(req.prompt)) {
        // The runner started the merge; the worker only edits the file (no git).
        assert.match(fs.readFileSync(path.join(req.cwd, "shared.txt"), "utf8"), /^<{7} /m);
        fs.writeFileSync(path.join(req.cwd, "shared.txt"), "fixed\n");
        return { exitCode: 0, rendered: "fixed", usage: usage(10) };
      }
      const id = /Task (\w+):/.exec(req.prompt)[1];
      fs.writeFileSync(path.join(req.cwd, "shared.txt"), `from ${id}\n`);
      return { exitCode: 0, rendered: "[done]", usage: usage(10) };
    }
  };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-merged", out.stopped);
  assert.equal(log.filter(l => /conflicted/.test(l)).length, 1);
  assert.equal(fs.readFileSync(path.join(ctx.worktreeRoot, "integration", "shared.txt"), "utf8"), "fixed\n");
  assert.deepEqual(readTasks(ctx.dir).map(t => t.status), ["merged", "merged"]);
});

test("[TC-TEAM-10][BE-UT] a second conflict stops the team for a human", async () => {
  const ctx = newTeam([T("a", { owned_files: [] }), T("b", { owned_files: [] })], { concurrency: 2 });
  ctx.runners = {
    claude: async req => {
      if (!/conflicted/.test(req.prompt)) fs.writeFileSync(path.join(req.cwd, "shared.txt"), `${/Task (\w+):/.exec(req.prompt)[1]}\n`);
      return { exitCode: 0, rendered: "[done]", usage: usage(10) };
    }
  };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-stopped");
  assert.match(out.stopped, /still conflicts after one fix turn/);
  assert.deepEqual(readTasks(ctx.dir).map(t => t.status), ["merged", "blocked"]);
  // A fix turn that leaves conflict markers is never committed as a resolution.
  const integration = fs.readFileSync(path.join(ctx.worktreeRoot, "integration", "shared.txt"), "utf8");
  assert.doesNotMatch(integration, /^<{7} /m);
});

test("[TC-TEAM-11][BE-UT] failing test command reverts the merge and blocks the task", async () => {
  const ctx = newTeam([T("a")], { testCommand: `node -e "process.exit(require('fs').existsSync('a.txt') ? 1 : 0)"` });
  ctx.runners = { claude: writer() };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-stopped");
  assert.equal(readTasks(ctx.dir)[0].status, "blocked");
  assert.ok(!fs.existsSync(path.join(ctx.worktreeRoot, "integration", "a.txt")));
});

test("[TC-TEAM-12][BE-UT] token budget: pause before the next turn and report", async () => {
  const log = [];
  const ctx = newTeam([T("a"), T("b")], { budgetTokens: 100 });
  ctx.runners = { claude: writer(log, 100) };
  const out = await runTeam(ctx);
  assert.equal(out.status, "team-stopped");
  assert.match(out.stopped, /Token budget reached/);
  assert.deepEqual(log.map(l => l.id), ["a"]);
  assert.ok(overBudget(ctx.dir, 100));
  assert.deepEqual(readTasks(ctx.dir).map(t => t.status), ["merged", "open"]);
});

test("[TC-TEAM-13][BE-UT] no usage data: turn cap of 3 blocks a task that keeps asking to continue", async () => {
  let turns = 0;
  const ctx = newTeam([T("a")]);
  ctx.runners = { claude: async () => { turns += 1; return { exitCode: 0, rendered: "[continue]" }; } };
  await runTeam(ctx);
  assert.equal(turns, 3);
  assert.equal(readTasks(ctx.dir)[0].status, "blocked");
});

test("[TC-TEAM-14][BE-UT] stall: reported after stall limit, stopped after grace", async () => {
  const reports = [];
  const result = await watchTurn(() => new Promise(() => {}), { stallMs: 30, graceMs: 60, pollMs: 5, onStall: r => reports.push(r) });
  assert.equal(reports.length, 1);
  assert.equal(result.stalled, true);
  assert.notEqual(result.exitCode, 0);
  const live = await watchTurn(async ({ touch }) => { for (let i = 0; i < 5; i += 1) { await new Promise(r => setTimeout(r, 15)); touch(); } return { exitCode: 0 }; }, { stallMs: 40, graceMs: 40, pollMs: 5, onStall: r => reports.push(r) });
  assert.equal(live.exitCode, 0);
  assert.equal(reports.length, 1);
});

test("[TC-TEAM-15][BE-UT] adapters map claude and agy results to the runner contract and pass resume, lean and signal", async () => {
  const seen = [];
  const runners = createRealRunners({
    runClaude: async (prompt, o) => { seen.push(["claude", prompt, o]); return { exitCode: 0, text: "[done] c", stderr: "", sessionId: "S1", usage: usage(5) }; },
    runAgy: async (cwd, prompt, o) => { seen.push(["agy", cwd, prompt, o]); return { exitCode: 1, stdout: "partial", stderr: "boom", conversationId: "C1", usage: usage(7) }; }
  });
  const signal = new AbortController().signal;
  const c = await runners.claude({ prompt: "p", cwd: "/w", resume: "S0", lean: true, signal, model: "haiku" });
  assert.deepEqual([c.exitCode, c.rendered, c.sessionId, c.usage.tokens.total_tokens], [0, "[done] c", "S1", 5]);
  assert.equal(seen[0][2].resume, "S0");
  assert.equal(seen[0][2].lean, true);
  assert.equal(seen[0][2].persist, true);
  assert.equal(seen[0][2].signal, signal);
  let touched = 0;
  const a = await runners.agy({ prompt: "q", cwd: "/w", resume: "C0", touch: () => { touched += 1; } });
  assert.deepEqual([a.exitCode, a.conversationId, a.rendered], [1, "C1", "partial\n\nboom"]);
  assert.equal(seen[1][3].conversation, "C0");
  seen[1][3].onProgress({});
  assert.equal(touched, 1);
});

test("[TC-TEAM-16][BE-UT] lean adds --setting-sources empty and the two claude.mjs copies stay identical", () => {
  const args = buildClaudeArgs({ lean: true });
  assert.deepEqual(args.slice(args.indexOf("--setting-sources"), args.indexOf("--setting-sources") + 2), ["--setting-sources", ""]);
  assert.ok(!buildClaudeArgs({}).includes("--setting-sources"));
  for (const lib of ["claude.mjs", "agy.mjs", "split-plan.mjs"]) {
    assert.equal(fs.readFileSync(new URL(`../plugins/agy/scripts/lib/${lib}`, import.meta.url), "utf8"), fs.readFileSync(new URL(`../plugins/cc-for-agy/scripts/lib/${lib}`, import.meta.url), "utf8"));
  }
});

test("[TC-TEAM-17][BE-UT] a blocking wake waits for the worker's running turn instead of overlapping it", async () => {
  const ctx = newTeam([T("a"), T("b")]);
  claimTask(ctx.dir, "w1");
  claimTask(ctx.dir, "w2");
  ctx.worktreeRoot = path.join(ctx.dir, "worktrees");
  fs.mkdirSync(path.join(ctx.worktreeRoot, "b"), { recursive: true });
  let active = 0;
  let overlap = false;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  ctx.runners = { claude: async req => {
    active += 1;
    if (active > 1) overlap = true;
    if (req.prompt === "long") await gate;
    active -= 1;
    return { exitCode: 0, rendered: "ok", sessionId: "S", usage: usage(1) };
  } };
  const running = runTurn(ctx, { worker: "w2", task: { id: "b", model: null }, provider: "claude", prompt: "long", cwd: ctx.repo });
  const woke = sendAndWake(ctx, "w1", "w2", "ping", { blocking: true });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(active, 1);
  release();
  await Promise.all([running, woke]);
  assert.equal(overlap, false);
});

test("[TC-TEAM-18][BE-UT] team command: start runs the tasks file with stub runners, status reports it", async () => {
  const repo = newRepo();
  const env = { ...process.env, AGENT_USAGE_STATE_DIR: tmp() };
  fs.writeFileSync(path.join(repo, "tasks.json"), JSON.stringify({ tasks: [T("a"), T("b", { deps: ["a"] })] }));
  const started = await runTeamCommand(["start", "--id", "demo", "--tasks-file", "tasks.json", "--cwd", repo, "--base", "main"], { runners: { claude: writer(), agy: writer() }, env });
  assert.equal(started.payload.status, "team-merged", started.payload.stopped);
  assert.match(started.rendered, /- b · merged/);
  const status = await runTeamCommand(["status", "--id", "demo", "--cwd", repo], { env });
  assert.deepEqual(status.payload.tasks.map(t => t.status), ["merged", "merged"]);
  assert.ok(status.payload.tokens > 0);
  await assert.rejects(runTeamCommand(["start", "--cwd", repo], { env }), /--id is required/);
});
