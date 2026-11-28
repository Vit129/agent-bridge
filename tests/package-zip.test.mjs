import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildReproducibleZip } from "../scripts/package-cc-for-agy.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("[TC-PKG-01][BE-IT] cc-for-agy zip is byte-identical across builds despite changed mtimes", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pkg-zip-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const src = path.join(tmp, "src");
  fs.cpSync(path.join(root, "plugins/cc-for-agy"), src, { recursive: true });

  const first = path.join(tmp, "a.zip");
  buildReproducibleZip(src, first);

  // Touch every file to a new time: the output must not depend on it.
  const later = new Date(Date.now() + 86_400_000);
  for (const entry of fs.readdirSync(src, { recursive: true })) fs.utimesSync(path.join(src, entry), later, later);
  const second = path.join(tmp, "b.zip");
  buildReproducibleZip(src, second);

  assert.equal(sha(first), sha(second));
});
