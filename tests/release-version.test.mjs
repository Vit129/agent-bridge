import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkVersions } from "../scripts/check-version.mjs";
import { updateReleaseVersion } from "../scripts/set-release-version.mjs";

test("[TC-REL-01][BE-IT] release metadata updates semver and build surfaces together", (t) => {
  const tempRoot = path.join(process.cwd(), ".tmp");
  fs.mkdirSync(tempRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(tempRoot, "agy-release-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, value) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };

  write("package.json", '{"version":"1.5.1"}\n');
  write(".claude-plugin/plugin.json", '{"version":"1.5.1"}\n');
  write(".claude-plugin/marketplace.json", '{"metadata":{"version":"1.5.1"},"plugins":[{"version":"1.5.1"}]}\n');
  write(".agy-plugin/marketplace.json", '{"metadata":{"version":"1.5.1"},"plugins":[{"version":"1.5.1"}]}\n');
  write("plugins/agy/.claude-plugin/plugin.json", '{"version":"1.5.1"}\n');
  write("plugins/agy/.codex-plugin/plugin.json", '{"version":"1.5.1"}\n');
  write("plugins/cc-for-agy/.antigravity-plugin/plugin.json", '{"version":"1.5.1"}\n');
  write("plugins/cc-for-agy/package.json", '{"version":"1.5.1"}\n');
  write("plugins/cc-for-agy/README.md", "Antigravity (`agy`) native plugin (`v1.5.1`).\n");
  write("plugins/cc-for-agy/scripts/ask-claude-mcp.mjs", 'serverInfo: { name: "cc-plugin-agy", version: "1.5.1" }\n');
  write("version.json", '{"version":1,"updated":"2026-01-01"}\n');
  write("plugins/agy/scripts/lib/git-update-check.mjs", "export const CURRENT_VERSION = 1;\n");

  updateReleaseVersion(root, "1.5.2");

  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"))).version, "1.5.2");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/plugin.json"))).version, "1.5.2");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/marketplace.json"))).plugins[0].version, "1.5.2");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, ".agy-plugin/marketplace.json"))).plugins[0].version, "1.5.2");
  for (const nested of [
    "plugins/agy/.claude-plugin/plugin.json",
    "plugins/agy/.codex-plugin/plugin.json",
    "plugins/cc-for-agy/.antigravity-plugin/plugin.json",
    "plugins/cc-for-agy/package.json"
  ]) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, nested))).version, "1.5.2");
  }
  assert.match(fs.readFileSync(path.join(root, "plugins/cc-for-agy/README.md"), "utf8"), /`v1\.5\.2`/);
  assert.match(
    fs.readFileSync(path.join(root, "plugins/cc-for-agy/scripts/ask-claude-mcp.mjs"), "utf8"),
    /version: "1\.5\.2"/
  );
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "version.json"))).version, 2);
  assert.match(fs.readFileSync(path.join(root, "plugins/agy/scripts/lib/git-update-check.mjs"), "utf8"), /CURRENT_VERSION = 2/);
});

test("[TC-REL-02][BE-IT] checkVersions rejects .agy-plugin/marketplace.json when source.url version drifts", (t) => {
  const tempRoot = path.join(process.cwd(), ".tmp");
  fs.mkdirSync(tempRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(tempRoot, "agy-check-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, value) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };

  write("package.json", '{"version":"2.7.1"}\n');
  write(".claude-plugin/plugin.json", '{"version":"2.7.1"}\n');
  write(".claude-plugin/marketplace.json", '{"metadata":{"version":"2.7.1"},"plugins":[{"version":"2.7.1"}]}\n');
  write(
    ".agy-plugin/marketplace.json",
    JSON.stringify({
      metadata: { version: "2.7.1" },
      plugins: [
        {
          name: "cc",
          version: "2.7.1",
          source: {
            url: "https://github.com/Vit129/agent-bridge/releases/download/v2.6.4/cc-for-agy-2.6.4.zip",
            sha256: "abc"
          }
        }
      ]
    })
  );
  write("plugins/agy/.claude-plugin/plugin.json", '{"version":"2.7.1"}\n');
  write("plugins/agy/.codex-plugin/plugin.json", '{"version":"2.7.1"}\n');
  write("plugins/cc-for-agy/.antigravity-plugin/plugin.json", '{"version":"2.7.1"}\n');
  write("plugins/cc-for-agy/package.json", '{"version":"2.7.1"}\n');
  write("plugins/cc-for-agy/README.md", "Antigravity (`agy`) native plugin (`v2.7.1`).\n");
  write("plugins/cc-for-agy/scripts/ask-claude-mcp.mjs", 'serverInfo: { name: "cc-plugin-agy", version: "2.7.1" }\n');
  write("CHANGELOG.md", "## [2.7.1]\n");
  write("version.json", '{"version":43,"updated":"2026-01-01"}\n');
  write("plugins/agy/scripts/lib/git-update-check.mjs", "export const CURRENT_VERSION = 43;\n");

  assert.throws(() => checkVersions(root), /source\.url.*does not match version 2\.7\.1/);
  assert.doesNotThrow(() => checkVersions(root, { strictMarketplace: false }));  // between releases: warn only

  write(
    ".agy-plugin/marketplace.json",
    JSON.stringify({
      metadata: { version: "2.7.1" },
      plugins: [
        {
          name: "cc",
          version: "2.7.1",
          source: {
            url: "https://github.com/Vit129/agent-bridge/releases/download/v2.7.1/cc-for-agy-2.7.1.zip",
            sha256: "abc"
          }
        }
      ]
    })
  );
  assert.deepEqual(checkVersions(root), { packageVersion: "2.7.1", buildVersion: 43 });
});
