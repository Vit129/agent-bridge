import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { syncSharedLibs } from "./build-cc-for-agy.mjs";

const REPO_SLUG = "Vit129/agent-bridge";

// ZIP stores local-time DOS timestamps; 1980-01-01 is the earliest it can hold.
const ZIP_EPOCH_MS = Date.UTC(1980, 0, 1);

function listSorted(dir, rel = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const child = path.posix.join(rel, entry.name);
    out.push(child);
    if (entry.isDirectory()) out.push(...listSorted(dir, child));
  }
  return out.sort();
}

// Same source tree gives the same bytes: stage a copy with fixed mtime and modes,
// then zip in sorted order without extra attributes (-X) or directory entries (-D).
// Honors SOURCE_DATE_EPOCH (seconds), clamped to the ZIP minimum.
export function buildReproducibleZip(pluginDir, zipPath) {
  const epochMs = process.env.SOURCE_DATE_EPOCH
    ? Math.max(Number(process.env.SOURCE_DATE_EPOCH) * 1000, ZIP_EPOCH_MS)
    : ZIP_EPOCH_MS;
  if (!Number.isFinite(epochMs)) throw new Error(`Invalid SOURCE_DATE_EPOCH: ${process.env.SOURCE_DATE_EPOCH}`);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "cc-for-agy-zip-"));
  try {
    fs.cpSync(pluginDir, stage, { recursive: true });
    const files = listSorted(stage);
    const when = new Date(epochMs);
    for (const rel of [...files].reverse()) {
      const full = path.join(stage, rel);
      const stat = fs.statSync(full);
      const executable = stat.isDirectory() || (stat.mode & 0o111) !== 0;
      fs.chmodSync(full, executable ? 0o755 : 0o644);
      fs.utimesSync(full, when, when);
    }
    fs.rmSync(zipPath, { force: true });
    execFileSync("zip", ["-qX", "-D", zipPath, "-@"], {
      cwd: stage,
      input: `${files.join("\n")}\n`,
      env: { ...process.env, TZ: "UTC" }
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export function packageCcForAgy(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  syncSharedLibs(root);

  const pluginDir = path.join(root, "plugins/cc-for-agy");
  const pluginManifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
  const version = pluginManifest.version;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error(`Invalid plugins/cc-for-agy/plugin.json version: ${version}`);
  }

  const distDir = path.join(root, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const zipName = `cc-for-agy-${version}.zip`;
  const zipPath = path.join(distDir, zipName);
  buildReproducibleZip(pluginDir, zipPath);

  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");

  const marketplaceDir = path.join(root, ".agy-plugin");
  fs.mkdirSync(marketplaceDir, { recursive: true });
  const marketplacePath = path.join(marketplaceDir, "marketplace.json");
  const marketplace = {
    name: "agent-bridge",
    owner: {
      name: "Supavit Cho",
      url: "https://github.com/supavit-cho"
    },
    metadata: {
      description: "Claude Code CLI integration for Antigravity (agy)",
      version
    },
    plugins: [
      {
        name: pluginManifest.name,
        description:
          "Antigravity (agy) native plugin to delegate, cold-review, handoff, and quota-route tasks to Claude Code CLI.",
        version,
        author: "Vit129",
        source: {
          url: `https://github.com/${REPO_SLUG}/releases/download/v${version}/${zipName}`,
          sha256
        }
      }
    ]
  };
  fs.writeFileSync(marketplacePath, `${JSON.stringify(marketplace, null, 2)}\n`);

  return { version, zipPath, sha256, marketplacePath };
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const { zipPath, sha256, marketplacePath } = packageCcForAgy();
  console.log(`zip: ${path.relative(process.cwd(), zipPath)}`);
  console.log(`sha256: ${sha256}`);
  console.log(`marketplace: ${path.relative(process.cwd(), marketplacePath)}`);
}
