import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { syncSharedLibs } from "./build-cc-for-agy.mjs";

const REPO_SLUG = "Vit129/agent-bridge";

// ZIP stores DOS timestamps; 1980-01-01 is the earliest it can hold.
const ZIP_EPOCH_MS = Date.UTC(1980, 0, 1);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function listFiles(dir, rel = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(dir, child));
    else out.push(child);
  }
  return out.sort();
}

// Pure-JS writer instead of the system `zip`: Info-ZIP differs between macOS and
// Linux (host byte, extra fields), so only our own bytes are reproducible everywhere.
// Sorted entries, fixed mtime (1980-01-01 or SOURCE_DATE_EPOCH), modes 0644/0755,
// no directory entries, no extra fields. Honors SOURCE_DATE_EPOCH (seconds).
export function buildReproducibleZip(pluginDir, zipPath) {
  const epochMs = process.env.SOURCE_DATE_EPOCH
    ? Math.max(Number(process.env.SOURCE_DATE_EPOCH) * 1000, ZIP_EPOCH_MS)
    : ZIP_EPOCH_MS;
  if (!Number.isFinite(epochMs)) throw new Error(`Invalid SOURCE_DATE_EPOCH: ${process.env.SOURCE_DATE_EPOCH}`);
  const d = new Date(epochMs);
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const dosDate = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();

  const chunks = [];
  const central = [];
  let offset = 0;
  for (const rel of listFiles(pluginDir)) {
    const full = path.join(pluginDir, rel);
    const data = fs.readFileSync(full);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const name = Buffer.from(rel, "utf8");
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const mode = (fs.statSync(full).mode & 0o111) !== 0 ? 0o100755 : 0o100644;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4); // Unix host, spec 3.0
    local.copy(entry, 6, 4, 30); // version needed .. name length
    entry.writeUInt32LE(((mode << 16) >>> 0), 38);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(zipPath, Buffer.concat([...chunks, centralBuf, end]));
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
