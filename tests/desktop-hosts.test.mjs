import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { findDesktopClaudeBinary, resolveClaudeBinary, describeSurface as ccSurface } from "../plugins/cc-for-agy/scripts/lib/claude.mjs";
import { buildDoctorReport, describeSurface as agySurface, renderDoctorReport } from "../plugins/agy/scripts/features/info.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAUNCHERS = ["plugins/agy/scripts/run-node.sh", "plugins/cc-for-agy/scripts/run-node.sh"].map((p) => path.join(ROOT, p));

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "desktop-hosts-"));
}
function fakeNode(dir, tag) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "node");
  fs.writeFileSync(file, `#!/bin/sh\necho ${tag} "$@"\n`, { mode: 0o755 });
}
function run(launcher, home, extraEnv = {}) {
  return spawnSync("/bin/sh", [launcher, "a", "b"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: home, AGENT_BRIDGE_NODE_SEARCH: path.join(home, ".volta/bin"), ...extraEnv }
  });
}

const IS_WIN = process.platform === "win32";
const SKIP_POSIX = IS_WIN ? "POSIX /bin/sh launcher test" : false;

test("[TC-DESKTOP-01][BE-UT] launchers are executable and identical", { skip: SKIP_POSIX }, () => {
  for (const l of LAUNCHERS) assert.ok(fs.statSync(l).mode & 0o111, l);
  assert.equal(fs.readFileSync(LAUNCHERS[0], "utf8"), fs.readFileSync(LAUNCHERS[1], "utf8"));
});

for (const launcher of LAUNCHERS) {
  const name = path.basename(path.dirname(path.dirname(launcher)));
  test(`[TC-DESKTOP-02][BE-UT] ${name} launcher finds Volta node on a trimmed PATH`, { skip: SKIP_POSIX }, () => {
    const home = tmp();
    try {
      fakeNode(path.join(home, ".volta/bin"), "volta");
      const r = run(launcher, home);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "volta a b");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test(`[TC-DESKTOP-03][BE-UT] ${name} launcher honors AGENT_BRIDGE_NODE and picks newest nvm`, { skip: SKIP_POSIX }, () => {
    const home = tmp();
    try {
      fakeNode(path.join(home, ".nvm/versions/node/v18.2.0/bin"), "nvm18");
      fakeNode(path.join(home, ".nvm/versions/node/v20.10.0/bin"), "nvm20");
      const nvm = run(launcher, home, { AGENT_BRIDGE_NODE_SEARCH: "/nonexistent" });
      assert.equal(nvm.stdout.trim(), "nvm20 a b");
      fakeNode(path.join(home, "custom"), "custom");
      const env = run(launcher, home, { AGENT_BRIDGE_NODE: path.join(home, "custom/node") });
      assert.equal(env.stdout.trim(), "custom a b");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test(`[TC-DESKTOP-04][BE-UT] ${name} launcher errors cleanly when node is missing`, { skip: SKIP_POSIX }, () => {
    const home = tmp();
    try {
      const r = run(launcher, home, { AGENT_BRIDGE_NODE_SEARCH: "/nonexistent" });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /node not found/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

test("[TC-DESKTOP-05][BE-UT] hook and MCP configs no longer run bare node", () => {
  for (const f of ["plugins/agy/hooks.json", "plugins/agy/hooks/hooks.json", "plugins/cc-for-agy/hooks.json", "plugins/cc-for-agy/mcp_config.json"]) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.doesNotMatch(text, /(^|[\s"])node [^-]/, f);
    assert.match(text, /run-node\.(sh|cmd)/, f);
  }
});

test("[TC-DESKTOP-06][BE-UT] Desktop bundle resolver picks the newest semver", () => {
  const base = tmp();
  try {
    for (const [ver, hash] of [["2.9.0", "aaa"], ["2.10.1", "bbb"], ["2.10.0", "ccc"]]) {
      const bin = path.join(base, ver, hash, "claude.app/Contents/MacOS/claude");
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.writeFileSync(bin, "");
    }
    assert.match(findDesktopClaudeBinary(base), /2\.10\.1[\\/]bbb[\\/]/);
    assert.equal(findDesktopClaudeBinary(path.join(base, "missing")), null);
    // CLAUDE_BIN still wins.
    assert.equal(resolveClaudeBinary({ CLAUDE_BIN: "/x/claude" }, { desktopDir: base }), "/x/claude");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("[TC-DESKTOP-07][BE-UT] surface detection from CLAUDE_CODE_ENTRYPOINT", () => {
  for (const describe of [ccSurface, agySurface]) {
    assert.deepEqual(describe({ CLAUDE_CODE_ENTRYPOINT: "cli" }), { surface: "cli", entrypoint: "cli" });
    assert.equal(describe({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }).surface, "desktop");
    assert.deepEqual(describe({}), { surface: "unknown", entrypoint: null });
  }
});

test("[TC-DESKTOP-08][BE-IT] doctor reports surface and node path in both plugins", () => {
  const report = buildDoctorReport(ROOT);
  assert.equal(report.nodePath, process.execPath);
  assert.ok("surface" in report);
  const text = renderDoctorReport(report);
  assert.match(text, /Surface: /);
  assert.ok(text.includes(`Node: ${process.execPath}`));

  const r = spawnSync(process.execPath, [path.join(ROOT, "plugins/cc-for-agy/scripts/claude-companion.mjs"), "doctor", "--json"], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: "cli" }
  });
  const json = JSON.parse(r.stdout);
  assert.equal(json.nodePath, process.execPath);
  assert.equal(json.surface, "cli");
});
