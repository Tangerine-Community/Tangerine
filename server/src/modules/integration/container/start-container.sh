#!/usr/bin/env bash
#
# Start (or bounce) the integration worker: stop/rm by name, build, run. Called from ./start.sh and runnable by hand.
# `./start.sh` pulls the Tangerine image; this builds the worker locally, so the two upgrade separately.
#
# Run from the repo root -- the build context is the repo root so the image keeps the repo's layout.

set -euo pipefail

# - Git Bash on Windows rewrites POSIX-looking paths in arguments (`/data/dead` becomes a `C:/Program Files/Git/...` path), so disable that.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

cd "$(dirname "$0")/../../../../.."   # server/src/modules/integration/container -> repo root

source ./server/src/modules/integration/container/config.defaults.sh
if [ -f "./config.sh" ]; then
  source ./config.sh
else
  echo "You have no config.sh. Copy config.defaults.sh to config.sh, change the passwords and try again." && exit 1;
fi

# One state directory per process name (one container per pipeline and source db, each with its own checkpoint).
# - A directory, never a pre-created state.json: seeding `{}` leaves state empty and wedge crash-loops with `ERR_INVALID_ARG_TYPE`.
STATE_DIR="data/integration/state/${T_INTEGRATION_PROCESS_NAME}"
mkdir -p "data/integration/dead" "$STATE_DIR"
# state.json holds the full credentialed url that wedge writes into it.
chmod 700 "$STATE_DIR"

docker build -t "${T_INTEGRATION_PROCESS_NAME}:local" -f server/src/modules/integration/container/Dockerfile .

[ "$(docker ps -q -f name="^${T_INTEGRATION_PROCESS_NAME}$")" ] && docker stop "$T_INTEGRATION_PROCESS_NAME"
[ "$(docker ps -aq -f name="^${T_INTEGRATION_PROCESS_NAME}$")" ] && docker rm "$T_INTEGRATION_PROCESS_NAME"

# --restart unless-stopped is deliberately NOT what the wedge example does: without it a host reboot
# or a crashed worker needs a human before any coach sees a digest again.
docker run -d \
  --name "$T_INTEGRATION_PROCESS_NAME" \
  --restart unless-stopped \
  --link "${T_COUCHDB_CONTAINER_NAME:-couchdb}:couchdb" \
  -e URL="$T_INTEGRATION_SOURCE_URL" \
  -e T_INTEGRATION_DEST_ENDPOINT="$T_INTEGRATION_DEST_ENDPOINT" \
  -e T_INTEGRATION_DEST_GROUP="$T_INTEGRATION_DEST_GROUP" \
  -e T_INTEGRATION_TZ_OFFSET_MINUTES="$T_INTEGRATION_TZ_OFFSET_MINUTES" \
  -e T_INTEGRATION_RETRY_TIMEOUT_MS="$T_INTEGRATION_RETRY_TIMEOUT_MS" \
  -e T_INTEGRATION_SERVICE_PROFILE_ID="$T_INTEGRATION_SERVICE_PROFILE_ID" \
  -e T_INTEGRATION_DEAD_DIR="/data/dead" \
  -e T_INTEGRATION_IDENTITY_PATH="/data/source-identity" \
  -e T_PAID_ALLOWANCE="${T_PAID_ALLOWANCE:-unlimited}" \
  -v "$(pwd)/${STATE_DIR}:/state" \
  -v "$(pwd)/data/integration:/data" \
  "${T_INTEGRATION_PROCESS_NAME}:local"

echo "Started ${T_INTEGRATION_PROCESS_NAME}. Liveness is endTime advancing in ${STATE_DIR}/state.json; dead letters are files under data/integration/dead/."
