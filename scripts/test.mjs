import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testDir = path.join(ROOT, "tests");
const files = fs
  .readdirSync(testDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((entry) => path.join("tests", entry.name));

const res = spawnSync(process.execPath, ["--test", ...files, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: "inherit"
});
process.exit(res.status ?? 1);
