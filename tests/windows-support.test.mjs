import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveClaudeBinary } from "../plugins/cc-for-agy/scripts/lib/claude.mjs";
import { notifyDesktop } from "../apps/agent-usage/server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CMD_LAUNCHERS = [
  "plugins/agy/scripts/run-node.cmd",
  "plugins/cc-for-agy/scripts/run-node.cmd"
].map((p) => path.join(ROOT, p));

function tmp() {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "win-support-")));
}

test("[TC-WIN-01][BE-UT] run-node.cmd launchers exist, are byte-identical, and work via POSIX sh", {
  skip: process.platform === "win32" ? "POSIX sh delegation test" : false
}, () => {
  for (const l of CMD_LAUNCHERS) {
    assert.ok(fs.existsSync(l), `Missing ${l}`);
    assert.ok(fs.statSync(l).mode & 0o111, `Expected executable bit on ${l}`);
  }
  assert.equal(fs.readFileSync(CMD_LAUNCHERS[0], "utf8"), fs.readFileSync(CMD_LAUNCHERS[1], "utf8"));

  const home = tmp();
  try {
    const binDir = path.join(home, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const fakeNode = path.join(binDir, "node");
    fs.writeFileSync(fakeNode, "#!/bin/sh\necho posix-cmd \"$@\"\n", { mode: 0o755 });

    for (const launcher of CMD_LAUNCHERS) {
      const r = spawnSync("/bin/sh", ["-c", `"${launcher}" a b`], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: home, AGENT_BRIDGE_NODE: fakeNode }
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "posix-cmd a b");
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[TC-WIN-02][BE-UT] hook configs invoke run-node.cmd rather than bare sh", () => {
  for (const f of [
    "plugins/agy/hooks.json",
    "plugins/agy/hooks/hooks.json",
    "plugins/cc-for-agy/hooks.json"
  ]) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.match(text, /run-node\.cmd/, f);
    assert.doesNotMatch(text, /"sh\s/, f);
  }
});

test("[TC-WIN-03][BE-UT] Windows run-node.cmd discovers node across PATH, AGENT_BRIDGE_NODE, Volta, nvm-windows, fnm, and ProgramFiles", {
  skip: process.platform !== "win32" ? "Windows cmd.exe launcher test" : false
}, () => {
  assert.equal(fs.readFileSync(CMD_LAUNCHERS[0], "utf8"), fs.readFileSync(CMD_LAUNCHERS[1], "utf8"));

  const base = tmp();
  try {
    const installNode = (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, "node.exe");
      fs.copyFileSync(process.execPath, target);
      return target;
    };

    const runWin = (launcher, env) =>
      spawnSync(process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", ["/c", launcher, "-e", "console.log(process.execPath + '|' + process.argv.slice(1).join(','))", "a", "b"], {
        encoding: "utf8",
        env: {
          SystemRoot: process.env.SystemRoot || "C:\\Windows",
          ComSpec: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
          PATH: "C:\\Windows\\System32",
          ...env
        }
      });

    const voltaDir = path.join(base, "localapp", "Volta", "bin");
    const voltaNode = installNode(voltaDir);
    const nvmDir = path.join(base, "nvm-symlink");
    const nvmNode = installNode(nvmDir);
    const fnmDir = path.join(base, "fnm-custom");
    const fnmNode20 = installNode(path.join(fnmDir, "node-versions", "v20.11.0", "installation"));
    installNode(path.join(fnmDir, "node-versions", "v18.19.0", "installation"));
    const appDataDir = path.join(base, "appdata");
    const fnmAppDataNode = installNode(path.join(appDataDir, "fnm", "node-versions", "v22.1.0", "installation"));
    const progFilesDir = path.join(base, "ProgramFiles");
    const progNode = installNode(path.join(progFilesDir, "nodejs"));
    const overrideNode = installNode(path.join(base, "override"));
    const pathDir = path.join(base, "onpath");
    const pathNode = installNode(pathDir);

    const launcher = CMD_LAUNCHERS[0];

    // 1. AGENT_BRIDGE_NODE wins
    let r = runWin(launcher, { AGENT_BRIDGE_NODE: overrideNode, PATH: pathDir });
    assert.equal(r.status, 0, r.error?.message || r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${overrideNode}|a,b`.toLowerCase());

    // 2. PATH wins over fixed dirs
    r = runWin(launcher, { PATH: `${pathDir};C:\\Windows\\System32`, LOCALAPPDATA: path.join(base, "localapp") });
    assert.equal(r.status, 0, r.error?.message || r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${pathNode}|a,b`.toLowerCase());

    // 3. Volta
    r = runWin(launcher, { LOCALAPPDATA: path.join(base, "localapp"), ProgramFiles: path.join(base, "missing-pf") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${voltaNode}|a,b`.toLowerCase());

    // 4. nvm-windows
    r = runWin(launcher, { NVM_SYMLINK: nvmDir, LOCALAPPDATA: path.join(base, "missing"), ProgramFiles: path.join(base, "missing-pf") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${nvmNode}|a,b`.toLowerCase());

    // 5. fnm via FNM_DIR (picks newest)
    r = runWin(launcher, { FNM_DIR: fnmDir, LOCALAPPDATA: path.join(base, "missing"), ProgramFiles: path.join(base, "missing-pf") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${fnmNode20}|a,b`.toLowerCase());

    // 6. fnm via APPDATA\fnm
    r = runWin(launcher, { APPDATA: appDataDir, LOCALAPPDATA: path.join(base, "missing"), ProgramFiles: path.join(base, "missing-pf") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${fnmAppDataNode}|a,b`.toLowerCase());

    // 7. ProgramFiles\nodejs
    r = runWin(launcher, { ProgramFiles: progFilesDir, LOCALAPPDATA: path.join(base, "missing"), APPDATA: path.join(base, "missing") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(), `${progNode}|a,b`.toLowerCase());

    // 8. Missing node exits non-zero with clear stderr
    r = runWin(launcher, {
      LOCALAPPDATA: path.join(base, "missing"),
      APPDATA: path.join(base, "missing"),
      ProgramFiles: path.join(base, "missing-pf"),
      "ProgramFiles(x86)": path.join(base, "missing-pf86")
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /node not found/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("[TC-WIN-04][BE-UT] resolveClaudeBinary finds Windows candidates without altering macOS/Linux order", () => {
  const base = tmp();
  try {
    const touch = (p) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, "");
      return p;
    };

    const pathDir = path.join(base, "path-bin");
    const userProfile = path.join(base, "user");
    const appData = path.join(base, "appdata");
    const npmPrefix = path.join(base, "npm-prefix");

    const pathExe = touch(path.join(pathDir, "claude.exe"));
    const localCmd = touch(path.join(userProfile, ".local", "bin", "claude.cmd"));
    const prefixCmd = touch(path.join(npmPrefix, "claude.cmd"));
    const appDataCmd = touch(path.join(appData, "npm", "claude.cmd"));

    // CLAUDE_BIN wins
    assert.equal(
      resolveClaudeBinary({ CLAUDE_BIN: "C:\\custom\\claude.exe", PATH: pathDir }, { platform: "win32", homeDir: userProfile }),
      "C:\\custom\\claude.exe"
    );

    // PATH claude.exe wins over .local/bin and npm prefix
    assert.equal(
      resolveClaudeBinary({ PATH: pathDir, USERPROFILE: userProfile, APPDATA: appData, npm_config_prefix: npmPrefix }, { platform: "win32", homeDir: userProfile }),
      pathExe
    );

    // %USERPROFILE%\.local\bin wins when not on PATH
    assert.equal(
      resolveClaudeBinary({ PATH: "", USERPROFILE: userProfile, APPDATA: appData, npm_config_prefix: npmPrefix }, { platform: "win32", homeDir: userProfile }),
      localCmd
    );

    // npm_config_prefix wins when .local\bin absent
    assert.equal(
      resolveClaudeBinary({ PATH: "", USERPROFILE: path.join(base, "empty-user"), APPDATA: appData, npm_config_prefix: npmPrefix }, { platform: "win32", homeDir: path.join(base, "empty-user") }),
      prefixCmd
    );

    // %APPDATA%\npm fallback
    assert.equal(
      resolveClaudeBinary({ PATH: "", USERPROFILE: path.join(base, "empty-user"), APPDATA: appData }, { platform: "win32", homeDir: path.join(base, "empty-user") }),
      appDataCmd
    );

    // Fallback to "claude" when nothing exists
    assert.equal(
      resolveClaudeBinary({ PATH: "", USERPROFILE: path.join(base, "empty-user"), APPDATA: path.join(base, "empty-appdata") }, { platform: "win32", homeDir: path.join(base, "empty-user"), desktopDir: path.join(base, "no-desktop") }),
      "claude"
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("[TC-WIN-05][BE-UT] node discovery on CLI (PATH) and Desktop app (trimmed PATH + fnm/search list)", {
  skip: process.platform === "win32" ? "POSIX sh node discovery test" : false
}, () => {
  const base = tmp();
  try {
    const fakeNode = (dir, tag) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "node");
      fs.writeFileSync(file, `#!/bin/sh\necho ${tag} "$@"\n`, { mode: 0o755 });
    };

    const runCmd = (launcher, env) =>
      spawnSync("/bin/sh", ["-c", `"${launcher}" x y`], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: base, ...env }
      });

    // CLI: node on PATH
    const cliBin = path.join(base, "cli-bin");
    fakeNode(cliBin, "cli-path");
    for (const launcher of CMD_LAUNCHERS) {
      const r = runCmd(launcher, { PATH: `${cliBin}:/usr/bin:/bin`, AGENT_BRIDGE_NODE_SEARCH: "/nonexistent" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "cli-path x y");
    }

    // Desktop app (trimmed PATH): AGENT_BRIDGE_NODE_SEARCH colon list
    const searchDir = path.join(base, "custom-search");
    fakeNode(searchDir, "desktop-search");
    for (const launcher of CMD_LAUNCHERS) {
      const r = runCmd(launcher, { AGENT_BRIDGE_NODE_SEARCH: `/nonexistent:${searchDir}` });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "desktop-search x y");
    }

    // Desktop app (trimmed PATH): fnm via FNM_DIR and macOS Application Support/fnm (newest version wins)
    const fnmDir = path.join(base, "fnm");
    fakeNode(path.join(fnmDir, "node-versions", "v18.19.0", "installation", "bin"), "fnm18");
    fakeNode(path.join(fnmDir, "node-versions", "v22.2.0", "installation", "bin"), "fnm22");
    for (const launcher of CMD_LAUNCHERS) {
      const r = runCmd(launcher, { AGENT_BRIDGE_NODE_SEARCH: "/nonexistent", FNM_DIR: fnmDir });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "fnm22 x y");
    }

    const macFnmBase = path.join(base, "Library", "Application Support", "fnm");
    fakeNode(path.join(macFnmBase, "node-versions", "v20.11.0", "installation", "bin"), "mac-fnm20");
    for (const launcher of CMD_LAUNCHERS) {
      const r = runCmd(launcher, { AGENT_BRIDGE_NODE_SEARCH: "/nonexistent", FNM_DIR: path.join(base, "missing-fnm") });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "mac-fnm20 x y");
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("[TC-WIN-06][BE-UT] run-node.cmd declares all required Windows node discovery sources", () => {
  for (const launcher of CMD_LAUNCHERS) {
    const text = fs.readFileSync(launcher, "utf8");
    for (const token of [
      "AGENT_BRIDGE_NODE",
      "where node.exe",
      "AGENT_BRIDGE_NODE_SEARCH",
      "Volta",
      "NVM_SYMLINK",
      "FNM_DIR",
      "APPDATA",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "exit /b 127"
    ]) {
      assert.ok(text.includes(token), `${launcher} missing ${token}`);
    }
  }
});

test("[TC-WIN-07][BE-UT] notifyDesktop dispatches to osascript on macOS, Toast via powershell on Windows, and notify-send on Linux", async () => {
  const calls = [];
  const fakeRunner = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
  };

  await notifyDesktop({ provider: "Claude", short: "5h", remaining: 18, level: "critical", sound: true }, { platform: "darwin", runner: fakeRunner });
  assert.equal(calls[0].cmd, "/usr/bin/osascript");
  assert.match(calls[0].args[1], /sound name "Glass"/);
  assert.equal(calls[0].args[2], "Claude 5h: 18% remaining (critical)");

  await notifyDesktop({ message: "Test toast", sound: false }, { platform: "win32", runner: fakeRunner, env: {} });
  assert.equal(calls[1].cmd, "powershell.exe");
  assert.equal(calls[1].opts.env.AGENT_USAGE_NOTIFY_MSG, "Test toast");
  assert.match(calls[1].args[3], /silent/);

  await notifyDesktop({ message: "Test linux" }, { platform: "linux", runner: fakeRunner });
  assert.equal(calls[2].cmd, "notify-send");
  assert.deepEqual(calls[2].args, ["Agent Usage", "Test linux"]);

  await assert.rejects(
    () => notifyDesktop({ message: "x" }, { platform: "aix", runner: fakeRunner }),
    /not supported on aix/
  );
});
