import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function checkVersions(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), { strictMarketplace = true } = {}) {
  const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(root, relative), "utf8"));
  const packageVersion = readJson("package.json").version;
  const semver = /^\d+\.\d+\.\d+$/;
  if (!semver.test(packageVersion)) throw new Error(`package.json has invalid semver: ${packageVersion}`);

  function collectVersions(value, found = []) {
    if (!value || typeof value !== "object") return found;
    for (const [key, item] of Object.entries(value)) {
      if (key === "version" && typeof item === "string") found.push(item);
      else collectVersions(item, found);
    }
    return found;
  }

  // The marketplaces install from plugins/agy, so its nested manifests are what
  // hosts actually read; they drifted to 1.5.1 once when only the root was bumped.
  for (const surface of [
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    ".agy-plugin/marketplace.json",
    "plugins/agy/.claude-plugin/plugin.json",
    "plugins/agy/.codex-plugin/plugin.json",
    "plugins/cc-for-agy/.antigravity-plugin/plugin.json",
    "plugins/cc-for-agy/package.json"
  ]) {
    const versions = collectVersions(readJson(surface));
    if (!versions.length || versions.some((version) => version !== packageVersion)) {
      throw new Error(`${surface} version(s) must match package.json ${packageVersion}; found ${versions.join(", ") || "none"}`);
    }
  }

  const agyMarketplace = readJson(".agy-plugin/marketplace.json");
  for (const plugin of agyMarketplace.plugins ?? []) {
    const url = plugin?.source?.url;
    if (typeof url === "string") {
      const tagVer = url.match(/\/releases\/download\/v(\d+\.\d+\.\d+)\//)?.[1];
      const fileVer = url.match(/cc-for-agy-(\d+\.\d+\.\d+)\.zip$/)?.[1];
      if (tagVer !== plugin.version || fileVer !== plugin.version) {
        const msg = `.agy-plugin/marketplace.json plugin "${plugin.name}" source.url (${url}) does not match version ${plugin.version}`;
        // A release refreshes the url and uploads the zip; between releases the drift is reported, not fatal,
        // so CI on ordinary PRs stays usable. release.sh runs this check with --release, where it is fatal.
        if (strictMarketplace) throw new Error(msg);
        console.warn(`warning: ${msg} (fixed by the next release)`);
      }
    }
  }

  const ccReadme = fs.readFileSync(path.join(root, "plugins/cc-for-agy/README.md"), "utf8");
  const ccReadmeVersion = ccReadme.match(/`v(\d+\.\d+\.\d+)`/)?.[1];
  if (ccReadmeVersion !== packageVersion) {
    throw new Error(`plugins/cc-for-agy/README.md version ${ccReadmeVersion ?? "missing"} does not match ${packageVersion}`);
  }

  const mcpServer = fs.readFileSync(path.join(root, "plugins/cc-for-agy/scripts/ask-claude-mcp.mjs"), "utf8");
  const mcpVersion = mcpServer.match(/serverInfo:\s*\{\s*name:\s*"cc-plugin-agy",\s*version:\s*"(\d+\.\d+\.\d+)"/)?.[1];
  if (mcpVersion !== packageVersion) {
    throw new Error(`plugins/cc-for-agy/scripts/ask-claude-mcp.mjs version ${mcpVersion ?? "missing"} does not match ${packageVersion}`);
  }

  const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const latest = changelog.match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1];
  if (latest !== packageVersion) throw new Error(`CHANGELOG.md latest version ${latest ?? "missing"} does not match ${packageVersion}`);

  const buildVersion = readJson("version.json").version;
  const updater = fs.readFileSync(path.join(root, "plugins/agy/scripts/lib/git-update-check.mjs"), "utf8");
  const updaterVersion = updater.match(/export const CURRENT_VERSION = (\d+);/)?.[1];
  if (!Number.isInteger(buildVersion) || Number(updaterVersion) !== buildVersion) {
    throw new Error(`version.json build ${buildVersion} does not match update-check build ${updaterVersion ?? "missing"}`);
  }

  return { packageVersion, buildVersion };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { packageVersion, buildVersion } = checkVersions(undefined, { strictMarketplace: process.argv.includes("--release") });
  console.log(`version surfaces agree: ${packageVersion} (build ${buildVersion})`);
}
