import assert from "node:assert/strict";
import { test } from "node:test";
import { runCli } from "../apps/agent-bridge/cli.mjs";
import { collectProcStats, formatProcStatsTable, parsePsOutput } from "../apps/agent-bridge/proc-stats.mjs";

const FIXTURE_PS = [
  "    1     0   0.4   19632 /sbin/launchd",
  "  100     1   1.2    8192 /bin/zsh",
  "  101   100  10.5  204800 /usr/local/bin/claude",
  "  102   101  24.3  512000 /opt/homebrew/bin/node",
  "  103   102   2.0   16384 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "  200     1   0.0    4096 /bin/zsh",
  "  201   200   0.0   65536 /usr/local/bin/codex",
  "  202   201   0.0  131072 /usr/bin/python3",
  "  300     1   0.1    2048 /usr/bin/tail"
].join("\n");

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

test("[TC-PST-01][BE-UT] takes one ps snapshot for multiple roots and sums CPU% and RSS over descendants", () => {
  const calls = [];
  const nowMs = 1_800_000_000_000;
  const io = captureIo({
    now: () => nowMs,
    run: (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: FIXTURE_PS, stderr: "", error: null };
    }
  });

  const exitCode = runCli(["proc-stats", "--pid", "100", "--pid", "300", "--pid", "100", "--json"], io.deps);
  assert.equal(exitCode, 0);
  assert.equal(io.stderrText, "");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "ps");
  assert.deepEqual(calls[0].args, ["-A", "-o", "pid=,ppid=,%cpu=,rss=,comm="]);

  const parsed = JSON.parse(io.stdoutText);
  assert.equal(parsed.generatedAt, new Date(nowMs).toISOString());
  assert.equal(parsed.roots.length, 2);

  const root100 = parsed.roots[0];
  assert.equal(root100.pid, 100);
  assert.equal(root100.alive, true);
  assert.equal(root100.cpuPercent, 38.0);
  assert.equal(root100.rssBytes, (8192 + 204800 + 512000 + 16384) * 1024);
  assert.equal(root100.processCount, 4);
  assert.deepEqual(root100.top, {
    pid: 102,
    command: "node",
    cpuPercent: 24.3,
    rssBytes: 512000 * 1024
  });

  const root300 = parsed.roots[1];
  assert.equal(root300.pid, 300);
  assert.equal(root300.alive, true);
  assert.equal(root300.cpuPercent, 0.1);
  assert.equal(root300.rssBytes, 2048 * 1024);
  assert.equal(root300.processCount, 1);
  assert.deepEqual(root300.top, {
    pid: 300,
    command: "tail",
    cpuPercent: 0.1,
    rssBytes: 2048 * 1024
  });
});

test("[TC-PST-02][BE-UT] selects heaviest descendant by RSS when CPU% ties and preserves spaces in comm", () => {
  const tree = parsePsOutput(FIXTURE_PS);
  assert.equal(tree.byPid.get(103).command, "Google Chrome");

  const snapshot = collectProcStats({
    pids: [200],
    now: () => 1_800_000_000_000,
    run: () => ({ status: 0, stdout: FIXTURE_PS, stderr: "", error: null })
  });

  assert.equal(snapshot.roots.length, 1);
  const root200 = snapshot.roots[0];
  assert.equal(root200.alive, true);
  assert.equal(root200.cpuPercent, 0);
  assert.equal(root200.rssBytes, (4096 + 65536 + 131072) * 1024);
  assert.equal(root200.processCount, 3);
  assert.deepEqual(root200.top, {
    pid: 202,
    command: "python3",
    cpuPercent: 0,
    rssBytes: 131072 * 1024
  });
});

test("[TC-PST-03][BE-UT] reports alive:false with zeros for missing pids and formats human table", () => {
  const io = captureIo({
    now: () => 1_800_000_000_000,
    run: () => ({ status: 0, stdout: FIXTURE_PS, stderr: "", error: null })
  });

  const exitCode = runCli(["proc-stats", "--pid", "100", "--pid", "99999"], io.deps);
  assert.equal(exitCode, 0);
  assert.equal(io.stderrText, "");

  assert.match(io.stdoutText, /^PID\s+Alive\s+CPU%\s+Memory\s+Procs\s+Top/m);
  assert.match(io.stdoutText, /^100\s+yes\s+38\.0%\s+724 MB\s+4\s+node \(24\.3%\)/m);
  assert.match(io.stdoutText, /^99999\s+no\s+0\.0%\s+0 B\s+0\s+—/m);

  const jsonSnapshot = collectProcStats({
    pids: [99999],
    now: () => 1_800_000_000_000,
    run: () => ({ status: 0, stdout: FIXTURE_PS, stderr: "", error: null })
  });
  assert.deepEqual(jsonSnapshot.roots, [
    {
      pid: 99999,
      alive: false,
      cpuPercent: 0,
      rssBytes: 0,
      processCount: 0,
      top: null
    }
  ]);
  assert.equal(formatProcStatsTable({ roots: [] }), "No root PIDs requested.");
});

test("[TC-PST-04][BE-UT] rejects invalid arguments with exit 1 and no stack trace", () => {
  const cases = [
    ["proc-stats"],
    ["proc-stats", "--pid"],
    ["proc-stats", "--pid", "abc"],
    ["proc-stats", "--pid", "0"],
    ["proc-stats", "--pid", "-12"],
    ["proc-stats", "--pid", "100", "--unknown"],
    ["proc-stats", "--pid", "100", "extra"]
  ];

  for (const argv of cases) {
    const io = captureIo({
      run: () => {
        throw new Error("ps must not be called on invalid args");
      }
    });
    const exitCode = runCli(argv, io.deps);
    assert.equal(exitCode, 1, `Expected exit 1 for ${argv.join(" ")}`);
    assert.notEqual(io.stderrText.trim(), "");
    assert.doesNotMatch(io.stderrText, /^\s+at\s+/m);
  }
});

test("[TC-PST-05][BE-UT] guards against ppid cycles, handles ps errors with exit 0, and stays fast for 50 roots", () => {
  const cyclicPs = [
    "  10  20  1.5  1024 /bin/a",
    "  20  10  2.5  2048 /bin/b"
  ].join("\n");

  const cyclic = collectProcStats({
    pids: [10],
    now: () => 1_800_000_000_000,
    run: () => ({ status: 0, stdout: cyclicPs, stderr: "", error: null })
  });
  assert.equal(cyclic.roots[0].processCount, 2);
  assert.equal(cyclic.roots[0].cpuPercent, 4.0);
  assert.equal(cyclic.roots[0].rssBytes, 3072 * 1024);

  const failedPsIo = captureIo({
    run: () => ({ status: 1, stdout: "", stderr: "ps failed", error: null })
  });
  const failedExit = runCli(["proc-stats", "--pid", "10", "--json"], failedPsIo.deps);
  assert.equal(failedExit, 0);
  assert.equal(JSON.parse(failedPsIo.stdoutText).roots[0].alive, false);

  const lines = [];
  const pids = [];
  for (let i = 1; i <= 50; i += 1) {
    const root = i * 100;
    pids.push(root);
    lines.push(`  ${root}  1  1.0  4096 /bin/zsh`);
    for (let c = 1; c <= 10; c += 1) {
      lines.push(`  ${root + c}  ${root}  0.5  2048 /usr/bin/worker`);
    }
  }
  const bigPs = lines.join("\n");
  const start = performance.now();
  const many = collectProcStats({
    pids,
    run: () => ({ status: 0, stdout: bigPs, stderr: "", error: null })
  });
  const elapsedMs = performance.now() - start;
  assert.equal(many.roots.length, 50);
  assert.equal(many.roots[0].processCount, 11);
  assert.equal(many.roots[0].cpuPercent, 6.0);
  assert.ok(elapsedMs < 500, `Expected <500ms, got ${elapsedMs}ms`);
});
