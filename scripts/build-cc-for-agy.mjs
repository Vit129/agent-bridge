import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// plugins/agy owns these; the cc-for-agy copies are generated. agy.mjs (with process.mjs and usage.mjs)
// lets a split plan sent from agy run its agy tasks.
export const SHARED_LIB_FILES = ["quota-route.mjs", "quota-state.mjs", "route-brief.mjs", "split-plan.mjs", "running-jobs.mjs", "agy.mjs", "agy-models.mjs", "model-policy.mjs", "process.mjs", "usage.mjs"];
// plugins/cc-for-agy owns these; the plugins/agy copy lets a split plan sent from Claude run its claude tasks.
export const REVERSE_LIB_FILES = ["claude.mjs"];

export const BUNDLED_POLICY_RELATIVE = "plugins/agy/policy/models.json";

export function syncSharedLibs(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  const agyLib = path.join(root, "plugins/agy/scripts/lib");
  const ccLib = path.join(root, "plugins/cc-for-agy/scripts/lib");
  fs.mkdirSync(ccLib, { recursive: true });
  const copied = [];
  const copy = (files, srcDir, destDir) => {
    for (const file of files) {
      const dest = path.join(destDir, file);
      fs.copyFileSync(path.join(srcDir, file), dest);
      copied.push(dest);
    }
  };
  copy(SHARED_LIB_FILES, agyLib, ccLib);
  copy(REVERSE_LIB_FILES, ccLib, agyLib);
  // The bundled model policy (a copy of AODD's models.json) ships in both plugins.
  const policyDest = path.join(root, "plugins/cc-for-agy/policy/models.json");
  fs.mkdirSync(path.dirname(policyDest), { recursive: true });
  fs.copyFileSync(path.join(root, BUNDLED_POLICY_RELATIVE), policyDest);
  copied.push(policyDest);
  return copied;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const copied = syncSharedLibs();
  for (const file of copied) {
    console.log(`synced ${path.relative(process.cwd(), file)}`);
  }
}
