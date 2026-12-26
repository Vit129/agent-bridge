import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Compares the bundled model policy and the shared resolver cases with the files on AODD main.
// Network access is needed, so scripts/release.sh runs it and `npm test` never does. `--write` updates the local copies.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const AODD_RAW_BASE = "https://raw.githubusercontent.com/Vit129/aodd-aisdlc/main/";

// [local file, file in the AODD repository]
export const DRIFT_PAIRS = [
  ["plugins/agy/policy/models.json", "rules/effort/models.json"],
  ["plugins/cc-for-agy/policy/models.json", "rules/effort/models.json"],
  ["tests/fixtures/agy-model-cases.json", "scripts/agy-model-cases.json"]
];

// Local file names whose content differs from the remote text. Pure: no I/O.
export function findDrift(pairs, readLocal, remoteByPath) {
  return pairs.filter(([local, remote]) => readLocal(local) !== remoteByPath[remote]).map(([local, remote]) => `${local} differs from ${remote} on AODD main`);
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`cannot fetch ${url}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const remoteByPath = {};
  for (const remote of new Set(DRIFT_PAIRS.map((pair) => pair[1]))) {
    remoteByPath[remote] = await fetchText(AODD_RAW_BASE + remote);
  }
  const problems = findDrift(DRIFT_PAIRS, (file) => fs.readFileSync(path.join(ROOT, file), "utf8"), remoteByPath);
  if (problems.length && process.argv.includes("--write")) {
    for (const [local, remote] of DRIFT_PAIRS) fs.writeFileSync(path.join(ROOT, local), remoteByPath[remote]);
    console.log(`Updated from AODD main:\n${problems.join("\n")}`);
    return;
  }
  if (problems.length) {
    for (const line of problems) console.error(line);
    console.error("Update the local copies with: node scripts/check-aodd-drift.mjs --write");
    process.exit(1);
  }
  console.log(`In sync with AODD main: ${DRIFT_PAIRS.map((pair) => pair[0]).join(", ")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
