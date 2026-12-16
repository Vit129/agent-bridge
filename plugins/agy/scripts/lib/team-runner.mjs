import fs from "node:fs";
import path from "node:path";

import { assessPart } from "./quota-route.mjs";
import { MAX_TASK_MS_NO_USAGE, MAX_TURNS_NO_USAGE, overBudget, recordUsage, teamTokens, turnTokens } from "./team-budget.mjs";
import { addWorktree, git, integrationBranch, taskBranch } from "./team-git.mjs";
import { renderMail, send, takeMail } from "./team-mail.mjs";
import { mergeDone } from "./team-merge.mjs";
import { watchTurn } from "./team-stall.mjs";
import { appendBoard, claimTask, readTasks, setStatus, updateState, workerState } from "./team-store.mjs";

// Team scheduler: sendSplit-style (deps, concurrency cap, quota re-check before each start) over a
// claimable task list, one git worktree per task, session reuse, merge queue, budget and stall watch.
// ctx.runners: { claude(req), agy(req) } -> Promise<{ exitCode, rendered, sessionId?|conversationId?, usage? }>
// req: { prompt, cwd, model, resume, lean, signal, touch }. No model is called by this module itself.
// req.lean is honoured by team-adapters.mjs (claude: `--strict-mcp-config --setting-sources ""`).

export const HISTORY_CAP_TOKENS = 60_000;

const RULES = "You work in your own git worktree. Edit only your owned files. Do not run git: the runner commits your changes. Then reply with `[done] <summary, tests>`. Reply `[blocked] <reason>` if you cannot continue. Keep messages short.";

const brief = (task, mail) => [RULES, `Task ${task.id}: ${task.text}`, task.owned_files.length ? `Owned files: ${task.owned_files.join(", ")}` : "", renderMail(mail)].filter(Boolean).join("\n\n");

// One turn at a time per worker: a blocking wake waits for the worker's running turn instead of overlapping it.
async function withTurnLock(ctx, worker, fn) {
  ctx.turnLocks ??= new Map();
  const before = ctx.turnLocks.get(worker) ?? Promise.resolve();
  let release;
  ctx.turnLocks.set(worker, new Promise(resolve => { release = resolve; }));
  await before;
  try {
    return await fn();
  } finally {
    release();
  }
}

// One turn: budget gate, resume or fresh session, stall watch, usage record, session update.
export const runTurn = (ctx, turn) => withTurnLock(ctx, turn.worker, () => runTurnLocked(ctx, turn));

async function runTurnLocked(ctx, { worker, task, provider, prompt, cwd }) {
  if (overBudget(ctx.dir, ctx.budgetTokens)) return { over: true, exitCode: 1, rendered: "Token budget reached." };
  const session = updateState(ctx.dir, state => workerState(state, worker).session);
  const resume = session && session.provider === provider && session.tokens <= (ctx.historyCap ?? HISTORY_CAP_TOKENS) ? session.id : null;
  const result = await watchTurn(
    ({ signal, touch }) => ctx.runners[provider]({ prompt, cwd, model: task.model, resume, lean: provider === "claude", signal, touch }),
    {
      stallMs: (ctx.stallMinutes ?? 20) * 60_000,
      graceMs: (ctx.graceMinutes ?? 10) * 60_000,
      pollMs: ctx.pollMs,
      onStall: info => appendBoard(ctx.dir, { task: task.id, worker, event: "stalled", ...info })
    }
  );
  const tokens = turnTokens(result.usage);
  recordUsage(ctx.dir, { worker, task: task.id, tokens: tokens ?? 0, usage: tokens !== null });
  const id = result.sessionId ?? result.conversationId ?? null;
  if (id) updateState(ctx.dir, state => { workerState(state, worker).session = { id, provider, tokens: tokens ?? 0 }; });
  return { ...result, usageSeen: tokens !== null, resumed: Boolean(resume) };
}

// send() plus the short answer turn a blocking message earns (at most 2 per worker per task, coalesced in 30 s).
export async function sendAndWake(ctx, from, to, text, { blocking = false } = {}) {
  const sent = send(ctx.dir, from, to, text, { blocking });
  if (sent.wake !== "start") return sent;
  const task = readTasks(ctx.dir).find(t => t.owner === to && t.status === "claimed");
  if (!task) return { ...sent, wake: "idle" };
  const result = await runTurn(ctx, {
    worker: to, task, provider: task.provider,
    prompt: `Answer in one or two lines, do not start new work.\n\n${renderMail(takeMail(ctx.dir, to))}`,
    cwd: path.join(ctx.worktreeRoot, task.id)
  });
  if (result.exitCode === 0 && result.rendered) send(ctx.dir, to, from, String(result.rendered).replace(/\s+/g, " ").slice(0, 300));
  return sent;
}

async function workTask(ctx, task, worker) {
  const cwd = addWorktree(ctx.repo, path.join(ctx.worktreeRoot, task.id), taskBranch(ctx.teamId, task.id), ctx.base);
  const startedAt = Date.now();
  for (let turn = 1; ; turn += 1) {
    const result = await runTurn(ctx, { worker, task, provider: task.provider, prompt: brief(task, takeMail(ctx.dir, worker)), cwd });
    if (result.over) {
      setStatus(ctx.dir, task.id, "open", { owner: null });
      ctx.stopped ??= `Token budget reached (${teamTokens(ctx.dir)} of ${ctx.budgetTokens}). Paused: raise the budget or stop.`;
      return;
    }
    const text = String(result.rendered ?? "");
    if (result.exitCode !== 0 || /^\s*\[blocked\]/.test(text)) {
      setStatus(ctx.dir, task.id, "blocked", { reason: result.stalled ? "stalled" : text.slice(0, 200) });
      appendBoard(ctx.dir, { task: task.id, event: "blocked", worker });
      return;
    }
    if (/^\s*\[continue\]/.test(text)) {
      const overCap = !result.usageSeen && (turn >= (ctx.maxTurns ?? MAX_TURNS_NO_USAGE) || Date.now() - startedAt > (ctx.maxTaskMs ?? MAX_TASK_MS_NO_USAGE));
      if (!overCap) continue;
      setStatus(ctx.dir, task.id, "blocked", { reason: "turn or time cap without usage data" });
      return;
    }
    if (git(cwd, ["status", "--porcelain"]).stdout) {
      git(cwd, ["add", "-A"]);
      git(cwd, ["commit", "-m", `task ${task.id}: ${task.title}`.slice(0, 100)]);
    }
    setStatus(ctx.dir, task.id, "done");
    appendBoard(ctx.dir, { task: task.id, event: "done", worker, summary: text.replace(/\s+/g, " ").slice(0, 300) });
    return;
  }
}

const MARKER = /^(<{7}|>{7})( |$)/m;

// One fix turn for a merge conflict. The runner owns git: it starts the merge in the task worktree,
// the worker only edits the conflicted files, then the runner commits. Markers left behind abort the
// merge, so the merge queue's retry still conflicts and the team stops for a human.
async function fixConflict(ctx, task, info) {
  const cwd = path.join(ctx.worktreeRoot, task.id);
  git(cwd, ["merge", "--no-edit", integrationBranch(ctx.teamId)], { allowFail: true });
  const conflicted = git(cwd, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout.split("\n").filter(Boolean);
  const result = await runTurn(ctx, {
    worker: task.owner, task, provider: task.provider, cwd,
    prompt: `Merging your branch into ${integrationBranch(ctx.teamId)} conflicted. The runner has started that merge in your worktree: edit ${conflicted.join(", ") || "the conflicted files"} to remove every conflict marker. Do not run git. One fix turn only.\n${String(info.conflict).slice(0, 300)}`
  });
  const unresolved = conflicted.filter(file => {
    const full = path.join(cwd, file);
    return fs.existsSync(full) && MARKER.test(fs.readFileSync(full, "utf8"));
  });
  if (unresolved.length) {
    git(cwd, ["merge", "--abort"], { allowFail: true });
    appendBoard(ctx.dir, { task: task.id, event: "fix-unresolved", files: unresolved });
    return result;
  }
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "--no-edit"], { allowFail: true });
  return result;
}

export async function runTeam(ctx) {
  const limit = Math.max(1, Math.floor(Number(ctx.concurrency)) || 1);
  ctx.worktreeRoot ??= path.join(ctx.dir, "worktrees");
  ctx.stopped = null;
  const integrationDir = addWorktree(ctx.repo, path.join(ctx.worktreeRoot, "integration"), integrationBranch(ctx.teamId), ctx.base);
  const free = Array.from({ length: limit }, (_, i) => `w${i + 1}`);
  const started = { claude: 0, agy: 0 };
  const running = new Set();
  let mergeChain = Promise.resolve();
  const queueMerge = () => {
    mergeChain = mergeChain.then(async () => {
      const out = await mergeDone({
        dir: ctx.dir, repo: ctx.repo, teamId: ctx.teamId, base: ctx.base, integrationDir, testCommand: ctx.testCommand,
        runFix: (task, info) => fixConflict(ctx, task, info)
      });
      if (out.stopped) ctx.stopped ??= out.stopped;
    });
    return mergeChain;
  };

  while (!ctx.stopped) {
    const worker = free[0];
    const task = worker ? claimTask(ctx.dir, worker) : null;
    if (task) {
      if (ctx.readQuota) {
        const load = (ctx.costPerSession ?? 5);
        const check = assessPart(ctx.readQuota(), { provider: task.provider, agyPool: ctx.agyPool, load, reserved: (ctx.reserved?.[task.provider] ?? 0) + started[task.provider], thresholds: ctx.thresholds });
        if (!check.fits) {
          setStatus(ctx.dir, task.id, "open", { owner: null });
          ctx.stopped = `Task ${task.id} no longer fits on ${task.provider} (${check.reason ?? "quota"}). Stopped before starting it.`;
          break;
        }
        started[task.provider] += load;
      }
      free.shift();
      const promise = workTask(ctx, task, worker)
        .catch(error => { setStatus(ctx.dir, task.id, "blocked", { reason: String(error.message ?? error).slice(0, 200) }); })
        .then(() => queueMerge())
        .then(() => { free.push(worker); running.delete(promise); });
      running.add(promise);
      continue;
    }
    if (running.size === 0) break;
    await Promise.race(running);
  }
  await Promise.all(running);
  await queueMerge();

  const tasks = readTasks(ctx.dir);
  const complete = !ctx.stopped && tasks.every(t => t.status === "merged");
  if (!complete && !ctx.stopped) {
    const left = tasks.filter(t => t.status !== "merged").map(t => `${t.id} (${t.status})`);
    ctx.stopped = `Not finished: ${left.join(", ")}.`;
  }
  return { status: complete ? "team-merged" : "team-stopped", stopped: ctx.stopped, tokens: teamTokens(ctx.dir), integrationBranch: integrationBranch(ctx.teamId), tasks };
}
