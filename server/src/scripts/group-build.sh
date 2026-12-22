#!/bin/bash
# Build a group's custom scripts (webpack over client/index.js) for a release. Usage: group-build.sh <group folder>
# client/ is editor-writable, so webpack uses the server-owned webpack.release.js (loader requests refused),
# --ignore-scripts and an emptied environment.
set -e

GROUP_DIR="$1"
RELEASE_CONFIG="$(dirname "$(readlink -f "$0")")/webpack.release.js"
if [ -z "$GROUP_DIR" ] || [ ! -d "$GROUP_DIR" ]; then
  echo "group-build: no such group folder: $GROUP_DIR" >&2
  exit 1
fi
cd "$GROUP_DIR"

# Groups without client/index.js (the default content set has none) have nothing to build.
if [ ! -f client/index.js ]; then
  echo "No client/index.js in $GROUP_DIR: skipping the group build"
  exit 0
fi

# Only a custom app is built: the group whose app opens on `custom-app`, the same test the client makes
# (class-header.component.ts). Older core groups carry a client/index.js of server-side CSV hooks
# (require('fs-extra'), module.exports) that webpack cannot bundle; they release as they always did.
if ! grep -Eq '"homeUrl"[[:space:]]*:[[:space:]]*"custom-app"' client/app-config.json 2>/dev/null; then
  echo "$GROUP_DIR is not a custom app (homeUrl is not custom-app): skipping the group build"
  exit 0
fi

if [ -n "$(find client -name node_modules -print -quit)" ]; then
  echo "group-build: refused. client/ must not contain a node_modules folder:" >&2
  find client -name node_modules -type d >&2
  exit 1
fi

# Skipped: the build's own output, client/custom-scripts.js (by exact path), // comment lines, and /* or * comment lines with no require/import/from/export.
LOADER_REQUEST="['\"\`][^'\"\`[:space:]]*![^'\"\`[:space:]]+['\"\`]"
if FOUND=$(grep -rEn "$LOADER_REQUEST" client \
    --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.jsx' --include='*.ts' \
    | grep -v '^client/custom-scripts\.js:' \
    | grep -vE '^[^:]+:[0-9]+:[[:space:]]*//' \
    | awk '!(/^[^:]+:[0-9]+:[[:space:]]*(\/\*+|\*)([[:space:]]|$)/ && !/\*\/[[:space:]]*[^[:space:]]/ && !/(require|import)[[:space:]]*\(|import[[:space:]]+[\047"`{*A-Za-z_$]|from[[:space:]]*[\047"`]|export[[:space:]]/)' \
    | grep .); then
  echo "group-build: refused. An inline webpack loader runs code at release time and is not allowed:" >&2
  echo "$FOUND" >&2
  exit 1
fi

# Two commands, not `a && b`: set -e ignores a failure on the left of &&.
npm run install-server -- --ignore-scripts
env -i PATH="$PATH" HOME="${HOME:-/root}" ./node_modules/.bin/webpack --config "$RELEASE_CONFIG"
