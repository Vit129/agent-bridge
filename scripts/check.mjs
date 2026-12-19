import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mjsFiles(dir) {
  const full = path.join(ROOT, dir);
  return fs
    .readdirSync(full, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => path.join(dir, entry.name));
}

const files = [
  "plugins/agy/scripts/agy-companion.mjs",
  ...mjsFiles("plugins/agy/scripts/features"),
  "plugins/agy/scripts/lib/git-update-check.mjs",
  ...mjsFiles("plugins/agy/scripts/lib").filter((file) => path.basename(file).startsWith("team-")),
  "plugins/agy/scripts/session-lifecycle-hook.mjs",
  ...mjsFiles("plugins/cc-for-agy/scripts"),
  ...mjsFiles("plugins/cc-for-agy/scripts/lib"),
  "scripts/check.mjs",
  "scripts/set-release-version.mjs",
  "scripts/build-cc-for-agy.mjs",
  "scripts/check-aodd-drift.mjs",
  "scripts/package-cc-for-agy.mjs",
  "scripts/install.mjs",
  ...mjsFiles("apps/agent-usage"),
  ...mjsFiles("apps/agent-usage/ui"),
  ...mjsFiles("apps/agent-bridge")
];

for (const file of files) {
  const res = spawnSync(process.execPath, ["--check", path.join(ROOT, file)], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const versionRes = spawnSync(process.execPath, [path.join(ROOT, "scripts/check-version.mjs")], { stdio: "inherit" });
process.exit(versionRes.status ?? 1);
