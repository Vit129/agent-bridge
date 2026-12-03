import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runCli } from "../apps/agent-bridge/cli.mjs";
import {
  collectPrFeedback,
  extractActionsRunInfo,
  PrFeedbackError,
  tailLines
} from "../apps/agent-bridge/pr-feedback.mjs";

function makeFakeRunner(handlers) {
  const calls = [];
  const run = (command, args, options = {}) => {
    calls.push({ command, args, cwd: options.cwd });
    for (const handler of handlers) {
      const response = handler(command, args, options);
      if (response) {
        return {
          command,
          args,
          status: 0,
          signal: null,
          stdout: "",
          stderr: "",
          error: null,
          ...response
        };
      }
    }
    throw new Error(`Unexpected command in test: ${command} ${args.join(" ")}`);
  };
  return { run, calls };
}

function withTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-feedback-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("[TC-PRF-01][BE-UT] collects failed/cancelled checks, <=60 line Actions log tail, and unresolved GraphQL review threads", (t) => {
  const cwd = withTempDir(t);
  const longLog = Array.from({ length: 85 }, (_, index) => `line-${index + 1}`).join("\n") + "\n";
  const { run, calls } = makeFakeRunner([
    (cmd, args) =>
      cmd === "git" && args[0] === "rev-parse"
        ? { stdout: "aaaa1111bbbb2222cccc3333dddd4444eeee5555\n" }
        : null,
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "view"
        ? {
            stdout: JSON.stringify({
              number: 42,
              url: "https://github.com/Vit129/demo/pull/42",
              headRefOid: "aaaa1111bbbb2222cccc3333dddd4444eeee5555",
              headRefName: "feat/demo",
              state: "OPEN"
            })
          }
        : null,
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "checks"
        ? {
            status: 1,
            stdout: JSON.stringify([
              {
                name: "lint",
                state: "SUCCESS",
                bucket: "pass",
                link: "https://github.com/Vit129/demo/actions/runs/100/job/1"
              },
              {
                name: "unit-tests",
                state: "FAILURE",
                bucket: "fail",
                link: "https://github.com/Vit129/demo/actions/runs/100/job/202"
              },
              {
                name: "deploy-preview",
                state: "CANCELLED",
                bucket: "cancel",
                link: "https://ci.example.com/builds/9"
              }
            ])
          }
        : null,
    (cmd, args) =>
      cmd === "gh" && args[0] === "run" && args[1] === "view" && args[3] === "--job" && args[4] === "202"
        ? { stdout: longLog }
        : null,
    (cmd, args) => {
      if (cmd !== "gh" || args[0] !== "api" || args[1] !== "graphql") return null;
      const cursorArg = args.find((arg) => arg.startsWith("cursor="));
      if (!cursorArg) {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: true, endCursor: "c1" },
                    nodes: [
                      {
                        id: "t-resolved",
                        isResolved: true,
                        isOutdated: false,
                        path: "src/ignored.mjs",
                        line: 10,
                        comments: { nodes: [{ author: { login: "alice" }, body: "Already fixed", diffHunk: "@@ -1 +1 @@" }] }
                      },
                      {
                        id: "t-open-1",
                        isResolved: false,
                        isOutdated: false,
                        path: "src/app.mjs",
                        line: 18,
                        comments: {
                          nodes: [
                            { author: { login: "bob" }, body: "Guard against null here.", diffHunk: "@@ -17,2 +17,3 @@\n+const x = y;" },
                            { author: { login: "carol" }, body: "Agreed, add a test too." }
                          ]
                        }
                      }
                    ]
                  }
                }
              }
            }
          })
        };
      }
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "t-open-2",
                      isResolved: false,
                      isOutdated: true,
                      path: "src/legacy.mjs",
                      line: null,
                      originalLine: 7,
                      comments: {
                        nodes: [{ author: { login: "dana" }, body: "Rename variable.", diffHunk: "@@ -7 +7 @@\n-old\n+new" }]
                      }
                    }
                  ]
                }
              }
            }
          }
        })
      };
    }
  ]);

  const result = collectPrFeedback({ cwd, run });
  assert.deepEqual(result.pr, {
    number: 42,
    url: "https://github.com/Vit129/demo/pull/42",
    headSha: "aaaa1111bbbb2222cccc3333dddd4444eeee5555",
    headRefName: "feat/demo"
  });
  assert.equal(result.localHead, "aaaa1111bbbb2222cccc3333dddd4444eeee5555");
  assert.equal(result.stale, false);
  assert.equal(result.failedChecks.length, 2);
  assert.equal(result.failedChecks[0].name, "unit-tests");
  assert.equal(result.failedChecks[0].conclusion, "FAILURE");
  assert.equal(result.failedChecks[0].logTail.split("\n").length, 60);
  assert.ok(result.failedChecks[0].logTail.startsWith("line-26"));
  assert.ok(result.failedChecks[0].logTail.endsWith("line-85"));
  assert.equal(result.failedChecks[1].name, "deploy-preview");
  assert.equal(result.failedChecks[1].conclusion, "CANCELLED");
  assert.equal(result.failedChecks[1].logTail, null);

  assert.equal(result.threads.length, 2);
  assert.equal(result.threads[0].path, "src/app.mjs");
  assert.equal(result.threads[0].line, 18);
  assert.equal(result.threads[0].author, "bob");
  assert.match(result.threads[0].body, /Guard against null here\./);
  assert.match(result.threads[0].body, /@carol: Agreed, add a test too\./);
  assert.equal(result.threads[1].line, 7);
  assert.equal(result.threads[1].isOutdated, true);

  assert.match(result.prompt, /Fix these failing checks and address these review comments:/);
  assert.match(result.prompt, /src\/app\.mjs:18/);
  assert.match(result.prompt, /src\/legacy\.mjs:7 \(outdated\)/);
  assert.equal(calls.filter((c) => c.args[0] === "run").length, 1);
});

test("[TC-PRF-02][BE-UT] sets stale=true when PR headRefOid differs from local git HEAD", (t) => {
  const cwd = withTempDir(t);
  const { run } = makeFakeRunner([
    (cmd, args) => (cmd === "git" && args[0] === "rev-parse" ? { stdout: "1111111111111111111111111111111111111111\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "view"
        ? {
            stdout: JSON.stringify({
              number: 9,
              url: "https://github.com/Vit129/demo/pull/9",
              headRefOid: "2222222222222222222222222222222222222222",
              headRefName: "feat/stale"
            })
          }
        : null,
    (cmd, args) => (cmd === "gh" && args[0] === "pr" && args[1] === "checks" ? { stdout: "[]" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "api" && args[1] === "graphql"
        ? { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } }) }
        : null
  ]);

  const result = collectPrFeedback({ cwd, run });
  assert.equal(result.stale, true);
  assert.equal(result.pr.headSha, "2222222222222222222222222222222222222222");
  assert.equal(result.localHead, "1111111111111111111111111111111111111111");
});

test("[TC-PRF-03][BE-UT] returns empty arrays and nothing-to-do prompt when PR has no failures or unresolved threads", (t) => {
  const cwd = withTempDir(t);
  const { run } = makeFakeRunner([
    (cmd, args) => (cmd === "git" && args[0] === "rev-parse" ? { stdout: "abcdef\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "view"
        ? {
            stdout: JSON.stringify({
              number: 7,
              url: "https://github.com/Vit129/demo/pull/7",
              headRefOid: "abcdef",
              headRefName: "feat/clean",
              state: "OPEN"
            })
          }
        : null,
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "checks"
        ? { stdout: JSON.stringify([{ name: "ci", state: "SUCCESS", bucket: "pass", link: "https://github.com/Vit129/demo/actions/runs/1" }]) }
        : null,
    (cmd, args) =>
      cmd === "gh" && args[0] === "api" && args[1] === "graphql"
        ? {
            stdout: JSON.stringify({
              data: {
                repository: {
                  pullRequest: {
                    reviewThreads: {
                      pageInfo: { hasNextPage: false },
                      nodes: [{ id: "1", isResolved: true, path: "a.js", line: 1, comments: { nodes: [] } }]
                    }
                  }
                }
              }
            })
          }
        : null
  ]);

  const result = collectPrFeedback({ cwd, run });
  assert.deepEqual(result.failedChecks, []);
  assert.deepEqual(result.threads, []);
  assert.match(result.prompt, /Nothing to do/i);
});

test("[TC-PRF-04][BE-UT] exits with code 2 when no open PR exists for the branch", (t) => {
  const cwd = withTempDir(t);
  const { run: noPrRun } = makeFakeRunner([
    (cmd, args) => (cmd === "git" ? { stdout: "abc\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr"
        ? { status: 1, stderr: 'no pull requests found for branch "feat/orphan"' }
        : null
  ]);
  assert.throws(
    () => collectPrFeedback({ cwd, run: noPrRun }),
    (err) => err instanceof PrFeedbackError && err.exitCode === 2
  );

  const { run: mergedPrRun } = makeFakeRunner([
    (cmd, args) => (cmd === "git" ? { stdout: "abc\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr"
        ? {
            stdout: JSON.stringify({
              number: 5,
              url: "https://github.com/Vit129/demo/pull/5",
              headRefOid: "abc",
              headRefName: "feat/merged",
              state: "MERGED"
            })
          }
        : null
  ]);
  assert.throws(
    () => collectPrFeedback({ cwd, run: mergedPrRun }),
    (err) => err instanceof PrFeedbackError && err.exitCode === 2
  );
});

test("[TC-PRF-05][BE-UT] exits with code 3 when gh is missing or unauthenticated", (t) => {
  const cwd = withTempDir(t);
  const { run: missingGhRun } = makeFakeRunner([
    (cmd) => (cmd === "git" ? { stdout: "abc\n" } : null),
    (cmd) => (cmd === "gh" ? { status: 1, error: Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" }) } : null)
  ]);
  assert.throws(
    () => collectPrFeedback({ cwd, run: missingGhRun }),
    (err) => err instanceof PrFeedbackError && err.exitCode === 3
  );

  const { run: unauthGhRun } = makeFakeRunner([
    (cmd) => (cmd === "git" ? { stdout: "abc\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr"
        ? { status: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" }
        : null
  ]);
  assert.throws(
    () => collectPrFeedback({ cwd, run: unauthGhRun }),
    (err) => err instanceof PrFeedbackError && err.exitCode === 3
  );

  const { run: authFallbackRun } = makeFakeRunner([
    (cmd) => (cmd === "git" ? { stdout: "abc\n" } : null),
    (cmd, args) => (cmd === "gh" && args[0] === "pr" ? { status: 1, stderr: "GraphQL error" } : null),
    (cmd, args) => (cmd === "gh" && args[0] === "auth" ? { status: 1, stderr: "You are not logged into any GitHub hosts." } : null)
  ]);
  assert.throws(
    () => collectPrFeedback({ cwd, run: authFallbackRun }),
    (err) => err instanceof PrFeedbackError && err.exitCode === 3
  );
});

test("[TC-PRF-06][BE-UT] CLI outputs JSON with --json, prompt-only without --json, and clean errors on bad input", (t) => {
  const cwd = withTempDir(t);
  const { run } = makeFakeRunner([
    (cmd) => (cmd === "git" ? { stdout: "sha1\n" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "pr" && args[1] === "view"
        ? { stdout: JSON.stringify({ number: 12, url: "https://github.com/Vit129/demo/pull/12", headRefOid: "sha1", headRefName: "feat/x", state: "OPEN" }) }
        : null,
    (cmd, args) => (cmd === "gh" && args[0] === "pr" && args[1] === "checks" ? { stdout: "[]" } : null),
    (cmd, args) =>
      cmd === "gh" && args[0] === "api"
        ? { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } }) }
        : null
  ]);

  let out = "";
  let err = "";
  const io = {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    run
  };

  assert.equal(runCli(["pr-feedback", "--cwd", cwd, "--json"], io), 0);
  const parsed = JSON.parse(out);
  assert.equal(parsed.pr.number, 12);
  assert.match(parsed.prompt, /Nothing to do/);

  out = "";
  assert.equal(runCli(["pr-feedback", "--cwd", cwd], io), 0);
  assert.equal(out.trim(), parsed.prompt);

  assert.equal(runCli(["unknown-cmd"], io), 1);
  assert.match(err, /Unknown command/);
});

test("[TC-PRF-07][BE-UT] tailLines caps at 60 lines and extractActionsRunInfo parses Actions URLs", () => {
  const lines = Array.from({ length: 100 }, (_, i) => `row-${i + 1}`).join("\r\n") + "\r\n\r\n";
  const tailed = tailLines(lines, 60).split("\n");
  assert.equal(tailed.length, 60);
  assert.equal(tailed[0], "row-41");
  assert.equal(tailed[59], "row-100");

  assert.deepEqual(extractActionsRunInfo("https://github.com/o/r/actions/runs/555/job/777"), {
    runId: "555",
    jobId: "777"
  });
  assert.deepEqual(extractActionsRunInfo("https://github.com/o/r/actions/runs/555"), {
    runId: "555",
    jobId: null
  });
  assert.equal(extractActionsRunInfo("https://circleci.com/gh/o/r/12"), null);
});
