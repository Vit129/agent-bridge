// Run: npm test   (node:test, no dependencies)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { buildAgyArgs, runAgyTask, runAgyTaskSync } from "../plugins/agy/scripts/lib/agy.mjs";
import { runCommand } from "../plugins/agy/scripts/lib/process.mjs";

import { parseArgs, splitRawArgumentString } from "../plugins/agy/scripts/lib/args.mjs";
import { fileURLToPath } from "node:url";

const PLUGIN_DATA_ENV = "CLAUDE_PLUGIN_DATA";
const state = await import("../plugins/agy/scripts/lib/state.mjs");
const { runningLoad } = await import("../plugins/agy/scripts/lib/running-load.mjs");

const config = {
  valueOptions: ["model", "tag"],
  booleanOptions: ["json", "wait"],
  repeatableOptions: ["tag"],
  aliasMap: { m: "model" }
};

test("[TC-LIB-01][BE-UT] parseArgs: value, boolean, alias, inline and repeatable options", () => {
  const { options, positionals } = parseArgs(
    ["--model", "fast", "--json", "-m", "slow", "--tag=a", "--tag", "b", "hello"],
    config
  );
  assert.equal(options.model, "slow");
  assert.equal(options.json, true);
  assert.deepEqual(options.tag, ["a", "b"]);
  assert.deepEqual(positionals, ["hello"]);
});

test("[TC-LIB-02][BE-UT] parseArgs: -- passes everything through as positionals", () => {
  const { options, positionals } = parseArgs(["--json", "--", "--model", "x"], config);
  assert.equal(options.json, true);
  assert.deepEqual(positionals, ["--model", "x"]);
});

test("[TC-LIB-03][BE-UT] parseArgs: boolean --flag=false, unknown flags stay positional, missing value throws", () => {
  assert.equal(parseArgs(["--json=false"], config).options.json, false);
  assert.deepEqual(parseArgs(["--unknown"], config).positionals, ["--unknown"]);
  assert.throws(() => parseArgs(["--model"], config), /Missing value for --model/);
});

test("[TC-LIB-04][BE-UT] splitRawArgumentString: quotes, escapes and whitespace", () => {
  assert.deepEqual(splitRawArgumentString(`a "b c" 'd e'  f\\ g`), ["a", "b c", "d e", "f g"]);
  assert.deepEqual(splitRawArgumentString("   "), []);
  assert.deepEqual(splitRawArgumentString("trailing\\"), ["trailing\\"]);
});

function withTempState(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-plugin-test-"));
  const previous = process.env[PLUGIN_DATA_ENV];
  process.env[PLUGIN_DATA_ENV] = path.join(root, "data");
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(cwd);
  try {
    return fn(cwd);
  } finally {
    if (previous === undefined) delete process.env[PLUGIN_DATA_ENV];
    else process.env[PLUGIN_DATA_ENV] = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("[TC-LIB-05][BE-IT] state: empty workspace yields the default state", () => {
  withTempState((cwd) => {
    const s = state.loadState(cwd);
    assert.deepEqual(s.jobs, []);
    assert.equal(s.config.stopReviewGate, false);
  });
});

test("[TC-LIB-06][BE-IT] state: state dir lives under the plugin data dir and is stable per workspace", () => {
  withTempState((cwd) => {
    const dir = state.resolveStateDir(cwd);
    assert.ok(dir.startsWith(process.env[PLUGIN_DATA_ENV]));
    assert.equal(dir, state.resolveStateDir(cwd));
  });
});

test("[TC-LIB-07][BE-IT] state: upsertJob inserts then merges by id, newest first", () => {
  withTempState((cwd) => {
    state.upsertJob(cwd, { id: "a", status: "running", pid: process.pid });
    state.upsertJob(cwd, { id: "b", status: "running", pid: process.pid });
    state.upsertJob(cwd, { id: "a", status: "done" });
    const jobs = state.listJobs(cwd);
    assert.equal(jobs.length, 2);
    assert.equal(jobs.find((j) => j.id === "a").status, "done");
  });
});

test("[TC-LIB-08][BE-IT] state: listJobs marks and persists a running job whose worker is gone", () => {
  withTempState((cwd) => {
    state.upsertJob(cwd, { id: "stale", status: "running", pid: -1 });
    const job = state.listJobs(cwd)[0];
    assert.equal(job.status, "failed");
    assert.equal(job.phase, "failed");
    assert.match(job.note, /worker process is no longer running/);
    assert.equal(state.loadState(cwd).jobs[0].status, "failed");
  });
});

test("[TC-LIB-09][BE-IT] runCommand: signal termination is a failure and names the signal", { skip: process.platform === "win32" ? "POSIX signal termination" : false }, () => {
  const result = runCommand("sh", ["-c", "kill -TERM $$"]);
  assert.equal(result.status, 1);
  assert.equal(result.signal, "SIGTERM");
  assert.match(result.stderr, /signal SIGTERM/);
});

test("[TC-LIB-10][BE-IT] state: keeps at most 50 jobs", () => {
  withTempState((cwd) => {
    for (let i = 0; i < 55; i += 1) state.upsertJob(cwd, { id: `job-${i}` });
    assert.equal(state.listJobs(cwd).length, 50);
  });
});

test("[TC-LIB-16][BE-IT][Edge] state: pruning to 50 jobs never drops a queued job", () => {
  withTempState((cwd) => {
    state.upsertJob(cwd, { id: "job-active", status: "queued", updatedAt: "2026-01-01T00:00:00Z" });
    for (let i = 0; i < 55; i += 1) state.upsertJob(cwd, { id: `job-${i}`, status: "completed" });
    const jobs = state.listJobs(cwd);
    assert.equal(jobs.length, 50);
    assert.ok(jobs.some((job) => job.id === "job-active"));
  });
});

test("[TC-LIB-17][BE-UT] runningLoad sums only running and queued task jobs across workspaces", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-running-load-"));
  try {
    const writeState = (slug, jobs) => {
      const dir = path.join(root, slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ jobs }));
    };
    writeState("ws-a", [
      { kind: "task", status: "running", sessions: 2, costPerSession: 5 },
      { kind: "task", status: "done", sessions: 4, costPerSession: 5 },
      { kind: "review", status: "running", sessions: 9, costPerSession: 5 }
    ]);
    writeState("ws-b", [
      { kind: "task", status: "queued" },
      { kind: "task", status: "running", sessions: 3, costPerSession: 2 }
    ]);
    const corrupt = path.join(root, "ws-corrupt");
    fs.mkdirSync(corrupt, { recursive: true });
    fs.writeFileSync(path.join(corrupt, "state.json"), "{not json");

    // An empty registry dir of its own: the machine-wide one holds jobs other test files run at the same time.
    const env = { AGENT_USAGE_STATE_DIR: path.join(root, "registry") };
    assert.equal(runningLoad({ root, env }), 21, "10 + 5 (missing fields) + 6; done and non-task jobs excluded");
    assert.equal(runningLoad({ root: path.join(root, "missing"), env }), 0, "an unreadable root yields no reservation");
    assert.equal(runningLoad({ env: { ...env, CLAUDE_PLUGIN_DATA: path.join(root, "plugindata") } }), 0, "env selects the state root");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-LIB-11][BE-IT] state: a corrupt state file falls back to defaults", () => {
  withTempState((cwd) => {
    state.ensureStateDir(cwd);
    fs.writeFileSync(state.resolveStateFile(cwd), "{not json");
    assert.deepEqual(state.loadState(cwd).jobs, []);
  });
});

test("[TC-LIB-12][BE-UT] generateJobId: carries the prefix and is unique", () => {
  const a = state.generateJobId("review");
  assert.ok(a.startsWith("review-"));
  assert.notEqual(a, state.generateJobId("review"));
});


test("[TS-1001] [BE-UT] delegation arguments grant permissions without terminal sandbox for task and resume", () => {
  for (const options of [{}, { resumeLast: true }, { conversation: "existing" }, { dangerouslySkipPermissions: true }]) {
    const args = buildAgyArgs("review without modifying files", options);
    assert.equal(args.filter((arg) => arg === "--dangerously-skip-permissions").length, 1);
    assert.ok(!args.includes("--sandbox"));
  }
  assert.throws(() => buildAgyArgs("task", { sandbox: true }), /--sandbox is no longer supported/);
});

test("[TS-1002] [BE-IT] CLI rejects deprecated sandbox before launching a task or review", () => {
  const script = path.resolve("plugins/agy/scripts/agy-companion.mjs");
  for (const command of ["task", "review", "adversarial-review"]) {
    const result = spawnSync(process.execPath, [script, command, "--sandbox", "test"], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /--sandbox is no longer supported/);
  }
});


test("[TS-1003] [BE-IT] asynchronous task and synchronous stop-review launch pass permission arguments to agy", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, async () => {
  const tmpBase = path.resolve(".tmp");
  fs.mkdirSync(tmpBase, { recursive: true });
  const root = fs.mkdtempSync(path.join(tmpBase, "agy-stub-"));
  const stub = path.join(root, "agy");
  fs.writeFileSync(stub, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${root}${path.delimiter}${previousPath}`;
  try {
    for (const result of [await runAgyTask(root, "task", { resumeLast: true }), runAgyTaskSync(root, "review")]) {
      assert.equal(result.exitCode, 0, result.stderr);
      const args = JSON.parse(result.stdout);
      assert.ok(args.includes("--dangerously-skip-permissions"));
      assert.ok(!args.includes("--sandbox"));
    }
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const { resolveTierModel } = await import("../plugins/agy/scripts/lib/agy.mjs");
const { digestOutput } = await import("../plugins/agy/scripts/lib/render.mjs");

test("[TC-LIB-13][BE-UT] resolveTierModel: maps tiers via resolver, passes --model through, rejects conflicts and unknowns", () => {
  const fixture = {
    settings: {
      model: "Orchestrator (Neon)",
      orchestrator: { planner: "Gemini 4 Neon (High)", executor: "Gemini Helium (Medium)" }
    },
    models: [
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
      { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
      { id: "gemini-helium-high", label: "Gemini Helium (High)" }
    ],
    warn: () => {}
  };
  assert.equal(resolveTierModel("low", null, fixture), "gemini-helium-low");
  assert.equal(resolveTierModel("medium", null, fixture), "gemini-helium-medium");
  assert.equal(resolveTierModel("high", null, fixture), "gemini-helium-high");
  assert.equal(resolveTierModel("big", null, fixture), "gemini-4-neon-high");
  assert.equal(resolveTierModel("middle", null, fixture), "gemini-helium-medium");
  assert.equal(resolveTierModel("small", null, fixture), "gemini-helium-medium");
  assert.equal(resolveTierModel("small", null, { ...fixture, effort: "low" }), "gemini-helium-low");
  assert.equal(resolveTierModel("big", null, { ...fixture, settings: null }), null);
  assert.equal(resolveTierModel(null, "claude-sonnet-4-6"), "claude-sonnet-4-6");
  assert.equal(resolveTierModel(undefined, undefined), null);
  assert.throws(() => resolveTierModel("high", "x"), /either --tier or --model/);
  assert.throws(() => resolveTierModel("pro", null), /Unknown --tier "pro"/);
});

test("[TC-LIB-14][BE-UT] digestOutput: short output unchanged, long output truncated with path", () => {
  assert.deepEqual(digestOutput("hi", "/f", 10), { text: "hi", truncated: false });
  const result = digestOutput("x".repeat(25), "/tmp/full.md", 10);
  assert.equal(result.truncated, true);
  assert.ok(result.text.startsWith("x".repeat(10) + "\n\n[agy output truncated"));
  assert.match(result.text, /10 of 25 chars\. Full output: \/tmp\/full\.md/);
});

const { detectHost } = await import("../plugins/agy/scripts/features/info.mjs");

test("[TC-LIB-18][BE-IT] claude-companion route --sessions sizes a job from agy and counts agy jobs already running", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-job-route-"));
  try {
    const script = fileURLToPath(new URL("../plugins/cc-for-agy/scripts/claude-companion.mjs", import.meta.url));
    const env = { ...process.env, AI_QUOTA_DIR: dir, AGENT_USAGE_STATE_DIR: dir, CLAUDE_PLUGIN_DATA: path.join(dir, "data") };
    const now = Math.floor(Date.now() / 1000);
    const window = remaining => ({ remaining_pct: remaining, resets_at: now + 600 });
    fs.writeFileSync(path.join(dir, "agy.json"), JSON.stringify({ captured_at: now, pools: { gemini: { "5h": window(40), "7d": window(90) } } }));
    fs.writeFileSync(path.join(dir, "claude.json"), JSON.stringify({ captured_at: now, pools: { default: { "5h": window(90), "7d": window(90) } } }));
    const job = (...args) => JSON.parse(spawnSync(process.execPath, [script, "route", "--json", ...args], { cwd: dir, env, encoding: "utf8" }).stdout).job;

    assert.equal(job("--sessions", "1", "--from", "agy").decision, "stay", "agy 35% after one session");
    assert.equal(job("--sessions", "3", "--from", "agy").target, "claude", "agy 25% after three sessions");

    const stateDir = path.join(dir, "data", "state", "ws-1");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, "state.json"), JSON.stringify({ jobs: [{ id: "task-a", kind: "task", status: "running", sessions: 10, costPerSession: 5 }] }));
    assert.equal(job("--sessions", "1", "--from", "agy").target, "claude", "50% already running leaves agy below its limits");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-19][BE-IT] a running agy job is visible to the other plugin through the shared registry and clears on finish", async () => {
  const { upsertJob } = await import("../plugins/agy/scripts/lib/state.mjs");
  const { runningLoad } = await import("../plugins/agy/scripts/lib/running-load.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-shared-running-"));
  const saved = { data: process.env.CLAUDE_PLUGIN_DATA, usage: process.env.AGENT_USAGE_STATE_DIR };
  process.env.CLAUDE_PLUGIN_DATA = path.join(dir, "agy-data");
  process.env.AGENT_USAGE_STATE_DIR = path.join(dir, "usage");
  try {
    const workspace = path.join(dir, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const other = path.join(dir, "cc-data-state-empty");
    fs.mkdirSync(other, { recursive: true });

    upsertJob(workspace, { id: "task-shared", kind: "task", status: "running", sessions: 3, costPerSession: 5 });
    assert.equal(runningLoad({ root: other, env: { AGENT_USAGE_STATE_DIR: process.env.AGENT_USAGE_STATE_DIR } }), 15, "other plugin counts the job");

    upsertJob(workspace, { id: "task-shared", status: "done" });
    assert.equal(runningLoad({ root: other, env: { AGENT_USAGE_STATE_DIR: process.env.AGENT_USAGE_STATE_DIR } }), 0, "finished job releases its load");

    const stale = path.join(dir, "usage", "running-jobs");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "task-old.json"), JSON.stringify({ id: "task-old", provider: "agy", sessions: 9, costPerSession: 5, registeredAt: new Date(Date.now() - 7 * 3600_000).toISOString() }));
    assert.equal(runningLoad({ root: other, env: { AGENT_USAGE_STATE_DIR: process.env.AGENT_USAGE_STATE_DIR } }), 0, "entries older than six hours are ignored");
  } finally {
    for (const [key, value] of [["CLAUDE_PLUGIN_DATA", saved.data], ["AGENT_USAGE_STATE_DIR", saved.usage]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-20][BE-IT] auto-update fast-forwards a clean clone, leaves a dirty one alone, and can be switched off", async () => {
  const { applyGitCloneUpdate, autoUpdateEnabled } = await import("../plugins/agy/scripts/lib/git-update-check.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-auto-update-"));
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  try {
    const origin = path.join(dir, "agent-bridge.git");
    const work = path.join(dir, "work");
    const install = path.join(dir, "install");
    git(dir, "init", "-q", "--bare", origin);
    git(dir, "clone", "-q", origin, work);
    fs.writeFileSync(path.join(work, "a.txt"), "one\n");
    git(work, "add", "a.txt");
    git(work, "commit", "-q", "-m", "one");
    git(work, "push", "-q", "origin", "HEAD");
    git(dir, "clone", "-q", origin, install);
    fs.writeFileSync(path.join(work, "a.txt"), "two\n");
    git(work, "commit", "-q", "-am", "two");
    git(work, "push", "-q", "origin", "HEAD");
    const head = cwd => git(cwd, "rev-parse", "HEAD").stdout.trim();
    const remote = head(work);
    const report = { checked: true, updateAvailable: true, dismissed: false, dirty: false, gitRoot: install, currentVersion: 31, remoteVersion: 32 };

    fs.writeFileSync(path.join(install, "local.txt"), "edit\n");
    assert.equal(applyGitCloneUpdate({ ...report, dirty: true }).reason, "dirty-tree");
    assert.notEqual(head(install), remote, "a dirty clone is not touched");
    fs.rmSync(path.join(install, "local.txt"));

    assert.deepEqual(applyGitCloneUpdate(report), { applied: true, from: 31, to: 32 });
    assert.equal(head(install), remote);

    assert.equal(autoUpdateEnabled({ AGENT_BRIDGE_AUTO_UPDATE: "0" }), false);
    assert.equal(autoUpdateEnabled({}), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-21][BE-IT][Security] auto-update rejects non-agent-bridge origin and session-lifecycle-hook never pulls a fake cwd repo", async () => {
  const { applyGitCloneUpdate, checkGitCloneUpdate, extractRepoName } = await import("../plugins/agy/scripts/lib/git-update-check.mjs");
  assert.equal(extractRepoName("https://github.com/fork-user/agent-bridge.git"), "agent-bridge");
  assert.equal(extractRepoName("git@github.com:fork-user/agent-bridge.git"), "agent-bridge");
  assert.equal(extractRepoName("https://github.com/someone/other-repo.git"), "other-repo");
  assert.equal(extractRepoName("C:\\Users\\runner\\Temp\\agy-x\\agent-bridge.git"), "agent-bridge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-wrong-repo-"));
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  try {
    const origin = path.join(dir, "wrong-project.git");
    const work = path.join(dir, "work");
    const fakeCwd = path.join(dir, "fake-cwd");
    git(dir, "init", "-q", "--bare", origin);
    git(dir, "clone", "-q", origin, work);
    fs.writeFileSync(path.join(work, "a.txt"), "one\n");
    git(work, "add", "a.txt");
    git(work, "commit", "-q", "-m", "one");
    git(work, "push", "-q", "origin", "HEAD");
    git(dir, "clone", "-q", origin, fakeCwd);
    fs.writeFileSync(path.join(work, "a.txt"), "two\n");
    git(work, "commit", "-q", "-am", "two");
    git(work, "push", "-q", "origin", "HEAD");
    const head = cwd => git(cwd, "rev-parse", "HEAD").stdout.trim();
    const beforeHead = head(fakeCwd);
    const remoteHead = head(work);
    assert.notEqual(beforeHead, remoteHead);

    // 1. applyGitCloneUpdate must refuse to pull a repo whose origin is not agent-bridge
    const report = { checked: true, updateAvailable: true, dismissed: false, dirty: false, gitRoot: fakeCwd, currentVersion: 1, remoteVersion: 999 };
    const applied = applyGitCloneUpdate(report);
    assert.equal(applied.applied, false);
    assert.equal(head(fakeCwd), beforeHead, "wrong-repo origin must not be pulled");

    // 2. checkGitCloneUpdate on a wrong-repo directory must refuse
    const checked = await checkGitCloneUpdate(fakeCwd);
    assert.equal(checked.checked, false);

    // 3. session-lifecycle-hook SessionStart with fakeCwd must never pull fakeCwd
    const hookScript = path.resolve("plugins/agy/scripts/session-lifecycle-hook.mjs");
    const res = spawnSync(process.execPath, [hookScript, "SessionStart"], {
      cwd: fakeCwd,
      input: JSON.stringify({ session_id: "test-sess", cwd: fakeCwd }),
      encoding: "utf8",
      env: { ...process.env, AGENT_BRIDGE_AUTO_UPDATE: "1" }
    });
    assert.equal(res.status, 0);
    assert.equal(head(fakeCwd), beforeHead, "session-lifecycle-hook must never pull fake cwd repo");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-15][BE-UT] detectHost: Claude Code shells set CLAUDECODE, anything else is Codex", () => {
  assert.equal(detectHost({ CLAUDECODE: "1" }), "claude");
  assert.equal(detectHost({}), "codex");
});

test("[TC-LIB-22][BE-UT] enqueueBackgroundTask writes the job file before spawning and leaves the pid to the worker", async () => {
  const { enqueueBackgroundTask, buildTaskJob } = await import("../plugins/agy/scripts/features/shared.mjs");
  const { resolveJobsDir, readJobFile } = await import("../plugins/agy/scripts/lib/state.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-enqueue-order-"));
  const savedData = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = path.join(dir, "plugin-data");
  try {
    const job = buildTaskJob(dir, { title: "order-test", summary: "test" });
    const jobFile = path.join(resolveJobsDir(dir), `${job.id}.json`);
    let existedAtSpawn = false;
    const { payload } = enqueueBackgroundTask(dir, job, { kind: "task", prompt: "hi" }, {
      spawnWorker: () => {
        existedAtSpawn = fs.existsSync(jobFile);
        return { pid: 98765 };
      }
    });
    assert.equal(payload.status, "queued");
    assert.equal(existedAtSpawn, true, "job file must exist before worker is spawned");
    const stored = readJobFile(jobFile);
    // The worker records its own pid; a parent write here could overwrite a result the worker already saved.
    assert.equal(stored.status, "queued");
    assert.equal(stored.pid, null);
  } finally {
    if (savedData === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = savedData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-23][BE-UT] update check reads the repository root package.json", async () => {
  const { ROOT_PACKAGE_JSON } = await import("../plugins/agy/scripts/lib/git-update-check.mjs");
  assert.equal(path.dirname(ROOT_PACKAGE_JSON), path.resolve(import.meta.dirname, ".."));
  assert.ok(fs.existsSync(ROOT_PACKAGE_JSON));
});

test("[TC-LIB-24][BE-IT] a worker started for a job cancelled while queued exits without running it", async () => {
  const { writeJobFile, resolveJobsDir, readJobFile } = await import("../plugins/agy/scripts/lib/state.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cancelled-queued-"));
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: path.join(dir, "plugin-data") };
  const savedData = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = env.CLAUDE_PLUGIN_DATA;
  try {
    const record = { id: "task-cancelled-1", workspaceRoot: dir, status: "cancelled", phase: "cancelled", pid: null,
      request: { kind: "task", prompt: "must not run" } };
    writeJobFile(dir, record.id, record);
    const companion = path.resolve(import.meta.dirname, "../plugins/agy/scripts/agy-companion.mjs");
    const r = spawnSync(process.execPath, [companion, "task-worker", "--cwd", dir, "--job-id", record.id], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const stored = readJobFile(path.join(resolveJobsDir(dir), `${record.id}.json`));
    assert.equal(stored.status, "cancelled");
    assert.equal(stored.pid, null);
  } finally {
    if (savedData === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = savedData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[TC-LIB-25][BE-UT] buildAgyArgs and runAgyTask pass prompt via stdin stream-json instead of argv", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, async () => {
  const secretPrompt = "SECRET_PROMPT_NEVER_IN_ARGV";
  const args = buildAgyArgs(secretPrompt, { jsonOutput: true });
  assert.ok(!args.includes(secretPrompt), "prompt must not appear in argv");
  assert.ok(!args.includes("--print"), "prompt must not be passed via --print argv");
  assert.ok(args.includes("--input-format"));
  assert.ok(args.includes("--output-format"));
  assert.equal(args[0], "--dangerously-skip-permissions");

  const tmpBase = path.resolve(".tmp");
  fs.mkdirSync(tmpBase, { recursive: true });
  const root = fs.mkdtempSync(path.join(tmpBase, "agy-stdin-"));
  const stub = path.join(root, "agy");
  fs.writeFileSync(
    stub,
    `#!${process.execPath}\nimport fs from "node:fs";\nconst stdin = fs.readFileSync(0, "utf8");\nprocess.stdout.write(JSON.stringify({ argv: process.argv.slice(2), stdin }));\n`,
    { mode: 0o755 }
  );
  const previousPath = process.env.PATH;
  process.env.PATH = `${root}${path.delimiter}${previousPath}`;
  try {
    for (const result of [await runAgyTask(root, secretPrompt, {}), runAgyTaskSync(root, secretPrompt, {})]) {
      assert.equal(result.exitCode, 0, result.stderr);
      const captured = JSON.parse(result.stdout);
      assert.ok(!captured.argv.includes(secretPrompt), "prompt must not be in child argv");
      const line = JSON.parse(captured.stdin.trim());
      assert.equal(line.event, "user");
      assert.equal(line.message.role, "user");
      assert.equal(line.message.content, secretPrompt);
    }
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[TC-LIB-26][BE-IT] agy refuses to start when CC_PLUGIN_AGY_ACTIVE=1", async () => {
  const env = { ...process.env, CC_PLUGIN_AGY_ACTIVE: "1" };
  await assert.rejects(() => runAgyTask(process.cwd(), "hello", { env }), /CC_PLUGIN_AGY_ACTIVE=1/);
  assert.throws(() => runAgyTaskSync(process.cwd(), "hello", { env }), /CC_PLUGIN_AGY_ACTIVE=1/);

  const companion = path.resolve(import.meta.dirname, "../plugins/agy/scripts/agy-companion.mjs");
  const r = spawnSync(process.execPath, [companion, "task", "--route", "off", "hello"], { env, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /CC_PLUGIN_AGY_ACTIVE=1/);
});

test("[TC-LIB-27][BE-IT] runAgyTaskSync and runAgyTask({ jsonOutput: false }) surface parsed.error in stderr", { skip: process.platform === "win32" ? "POSIX #!/bin/sh stub" : false }, async () => {
  const tmpBase = path.resolve(".tmp");
  fs.mkdirSync(tmpBase, { recursive: true });
  const root = fs.mkdtempSync(path.join(tmpBase, "agy-err-envelope-"));
  const stub = path.join(root, "agy");
  fs.writeFileSync(
    stub,
    `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ event: "result", result: { status: "error", response: "", error: "Upstream quota exceeded" } }) + "\\n");\nprocess.exit(1);\n`,
    { mode: 0o755 }
  );
  const previousPath = process.env.PATH;
  process.env.PATH = `${root}${path.delimiter}${previousPath}`;
  try {
    const asyncRes = await runAgyTask(root, "hello", { jsonOutput: false });
    assert.equal(asyncRes.exitCode, 1);
    assert.equal(asyncRes.stdout, "");
    assert.match(asyncRes.stderr, /Upstream quota exceeded/);

    const syncRes = runAgyTaskSync(root, "hello");
    assert.equal(syncRes.exitCode, 1);
    assert.equal(syncRes.stdout, "");
    assert.match(syncRes.stderr, /Upstream quota exceeded/);
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
