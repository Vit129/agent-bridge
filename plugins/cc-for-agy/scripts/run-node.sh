#!/bin/sh
# Launch node for hooks/MCP when the host app gives us a trimmed PATH (desktop apps).
# Order: $AGENT_BRIDGE_NODE, node on PATH, then well-known install dirs.
# AGENT_BRIDGE_NODE_SEARCH (colon list) replaces the fixed dir list (tests, odd installs).
# Keep this file identical in plugins/agy and plugins/cc-for-agy (a test enforces it).

launch() {
  node_bin=$1
  shift
  exec "$node_bin" "$@"
}

if [ -n "$AGENT_BRIDGE_NODE" ] && [ -x "$AGENT_BRIDGE_NODE" ]; then
  launch "$AGENT_BRIDGE_NODE" "$@"
fi

found=$(command -v node 2>/dev/null)
if [ -n "$found" ] && [ -x "$found" ]; then
  launch "$found" "$@"
fi

home=${HOME:-}
fixed=${AGENT_BRIDGE_NODE_SEARCH:-"$home/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$home/.local/bin"}
old_ifs=$IFS
IFS=:
for dir in $fixed; do
  if [ -x "$dir/node" ]; then
    IFS=$old_ifs
    launch "$dir/node" "$@"
  fi
done
IFS=$old_ifs

# Version-managed installs: newest version wins. Globs are written inline so
# spaces in "Application Support" survive.
newest() {
  for d in "$@"; do [ -x "$d/node" ] && printf '%s\n' "$d"; done | sort -V 2>/dev/null | tail -n 1
}
best=$(newest "$home"/.nvm/versions/node/*/bin)
[ -z "$best" ] && best=$(newest "${FNM_DIR:-$home/.local/share/fnm}"/node-versions/*/installation/bin)
[ -z "$best" ] && best=$(newest "$home/Library/Application Support/fnm"/node-versions/*/installation/bin)
if [ -n "$best" ]; then
  launch "$best/node" "$@"
fi

echo "agent-bridge: node not found. Install Node 18.18+ or set AGENT_BRIDGE_NODE to its path." >&2
exit 127
