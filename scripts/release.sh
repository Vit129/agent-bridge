#!/bin/bash
# Bump version, add the new section to CHANGELOG.md via git-cliff, tag, and publish a GitHub
# Release. Usage: release.sh <patch|minor|major> or release.sh --version X.Y.Z
#
# Errors from gh release create/edit are NEVER silenced (2>/dev/null on both
# attempts hid every failure in an earlier version of this pattern elsewhere —
# 20 releases went out with empty stub bodies over several weeks before anyone
# noticed). Any release-publish failure here prints loudly; the tag/push already
# succeeded by that point regardless.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BRANCH="$(git branch --show-current)"
git fetch origin main --tags
[[ -z "$(git status --porcelain)" ]] || { echo "Release requires a clean working tree. Commit pending changes first." >&2; exit 1; }
if [[ "$BRANCH" == "main" ]]; then
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "Local main differs from origin/main; synchronize before release." >&2; exit 1; }
else
  git rebase origin/main
fi

if ! command -v git-cliff &>/dev/null; then
  echo "git-cliff not found. Install with: brew install git-cliff" >&2
  exit 1
fi

# The bundled model policy must match AODD main in every release.
node scripts/check-aodd-drift.mjs

CURRENT_VERSION="$(node -p "require('./package.json').version")"

if [[ "${1:-}" == "--version" ]]; then
  NEW_VERSION="$2"
else
  IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT_VERSION"
  case "${1:-patch}" in
    major) NEW_VERSION="$((MAJOR + 1)).0.0" ;;
    minor) NEW_VERSION="${MAJOR}.$((MINOR + 1)).0" ;;
    patch|*) NEW_VERSION="${MAJOR}.${MINOR}.$((PATCH + 1))" ;;
  esac
fi
TAG="v${NEW_VERSION}"
echo "Releasing $TAG (was $CURRENT_VERSION)..."
node scripts/set-release-version.mjs "$NEW_VERSION"
if node -e "const p=require('./package.json'); process.exit(p.scripts && p.scripts['package:cc-for-agy'] ? 0 : 1)"; then
  npm run package:cc-for-agy
fi
# Only the commits since the last tag: a full regeneration sorts by date and files a commit that was merged
# after the last release under that release.
git-cliff "v${CURRENT_VERSION}..HEAD" --tag "$TAG" --prepend CHANGELOG.md
# After git-cliff: the check compares CHANGELOG.md's newest heading with the bumped version.
node scripts/check-version.mjs --release
untracked="$(git ls-files --others --exclude-standard)"
if [[ -n "$untracked" ]]; then
  echo "Untracked files found; commit them yourself or remove/ignore them, then rerun:" >&2
  echo "$untracked" >&2
  exit 1
fi
tracked=()
while IFS= read -r -d '' file; do
  tracked+=("$file")
done < <(git ls-files -z --modified --deleted)
if ((${#tracked[@]})); then git add -- "${tracked[@]}"; fi
git commit -m "chore(release): ${TAG}"
npm run release:check
if [[ "$BRANCH" != "main" ]]; then
  # Same flow as kouen-terminal's commit-push-merge: push the branch, merge its PR into main, then tag main.
  git push -u origin "$BRANCH"
  PR_URL="$(gh pr view "$BRANCH" --json url --jq .url 2>/dev/null || gh pr create --base main --head "$BRANCH" --fill)"
  gh pr ready "$PR_URL" 2>/dev/null || true
  gh pr merge "$PR_URL" --merge
  git checkout main
  git pull --ff-only origin main
fi
git tag "$TAG" -m "$TAG"
git push origin main "refs/tags/$TAG"

PREV_TAG="$(git tag --sort=-v:refname | grep -v "^${TAG}$" | head -1)"
if [[ -n "$PREV_TAG" ]]; then
  NOTES="$(git-cliff "${PREV_TAG}..${TAG}" --strip header 2>/dev/null)"
else
  NOTES="$(git-cliff --tag "$TAG" --strip header 2>/dev/null)"
fi
# GitHub release-notes body caps at 125000 chars — a missing/wrong prev-tag range
# (e.g. an empty PREV_TAG dumping full history) silently 422s past this limit.
NOTES_LEN=$(echo -n "$NOTES" | wc -c | tr -d ' ')
if [[ $NOTES_LEN -gt 120000 ]]; then
  echo "generated notes are ${NOTES_LEN} chars, over the safe limit — truncating" >&2
  NOTES="$(echo "$NOTES" | head -c 119000)"$'\n\n'"...(truncated, see CHANGELOG.md for the rest)"
fi

create_err="$(gh release create "$TAG" --repo Vit129/agent-bridge --title "$TAG" --notes "$NOTES" 2>&1 >/dev/null)"
if [[ $? -ne 0 ]]; then
  edit_err="$(gh release edit "$TAG" --repo Vit129/agent-bridge --title "$TAG" --notes "$NOTES" 2>&1 >/dev/null)"
  if [[ $? -ne 0 ]]; then
    echo "GitHub release create AND edit both failed for $TAG:" >&2
    echo "  create: $create_err" >&2
    echo "  edit:   $edit_err" >&2
    exit 1
  fi
fi

# The agy marketplace installs cc-for-agy from this release asset; without it the listed url 404s.
CC_ZIP="dist/cc-for-agy-${NEW_VERSION}.zip"
if [[ -f "$CC_ZIP" ]]; then
  gh release upload "$TAG" "$CC_ZIP" --repo Vit129/agent-bridge --clobber || { echo "uploading $CC_ZIP to $TAG failed" >&2; exit 1; }
fi

echo "Released $TAG"

# Restart the local Agent Usage server so it serves the released version; launchd relaunches it after the kill.
if pids="$(pgrep -f 'apps/agent-usage/cli.mjs serve')"; then
  kill $pids
  for _ in $(seq 1 30); do
    served="$(curl -fs "http://127.0.0.1:43127/api/quota" 2>/dev/null | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).version' 2>/dev/null || true)"
    [[ "$served" == "$NEW_VERSION" ]] && break
    sleep 1
  done
  if [[ "$served" == "$NEW_VERSION" ]]; then
    echo "Dashboard server restarted at v$NEW_VERSION"
  else
    echo "Dashboard server did not come back at v$NEW_VERSION; check launchd or run: node apps/agent-usage/cli.mjs serve" >&2
  fi
fi

# The hosts run installed copies, not this checkout: reinstall so the release is what runs.
if node scripts/install.mjs --claude --agy; then
  echo "Plugins reinstalled at v$NEW_VERSION; restart Claude Code and agy to load them"
else
  echo "Plugin reinstall failed; run: make plugins" >&2
fi
