#!/usr/bin/env bash

# On Windows/Git-Bash (MSYS), unix-style paths in `docker run -v host:/container` args get
# auto-mangled (the ":/container" separator is rewritten, e.g. to ";C:\Program Files\Git\...").
# That silently binds every volume to the wrong place: couch data falls back to an empty
# anonymous volume and /tangerine/groups is unmounted, so the server crash-loops and the device
# JWT secret file cannot be written (⇒ ephemeral secret ⇒ all device tokens die on restart).
# Disabling path conversion makes this script safe to run from Git-Bash. No-op on Linux/macOS.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

# Host folder for every -v mount. Docker Desktop on Windows keeps a mount source exactly as given, and a Git Bash
# "/d/..." or WSL "/mnt/d/..." source can stop resolving after a Docker or WSL restart: couchdb then restarts on an
# empty folder (a phantom mount) and Tangerine re-installs over it. A "D:/..." source survives. Linux/macOS: $PWD.
if pwd -W >/dev/null 2>&1; then HOST_DIR="$(pwd -W)"
elif [[ "$PWD" == /mnt/?/* ]] && command -v wslpath >/dev/null 2>&1; then HOST_DIR="$(wslpath -m "$PWD")"
else HOST_DIR="$PWD"; fi

#
# Set up data folders.
#

if [ ! -d data ]; then
  mkdir data
  IS_INSTALLING="true"
fi
if [ ! -d data/csv ]; then
  mkdir data/csv
fi
if [ ! -d data/archives ]; then
  mkdir data/archives
fi
mkdir -p data/signing-keystore
if [ ! -d data/client ]; then
  mkdir data/client
fi
if [ ! -d data/client/releases ]; then
  mkdir data/client/releases
fi
if [ ! -d data/client/releases/prod ]; then
  mkdir data/client/releases/prod
fi
if [ ! -d data/client/releases/prod/apks ]; then
  mkdir data/client/releases/prod/apks
fi
if [ ! -d data/client/releases/prod/pwas ]; then
  mkdir data/client/releases/prod/pwas
fi
if [ ! -d data/client/releases/qa ]; then
  mkdir data/client/releases/qa
fi
if [ ! -d data/client/releases/qa/apks ]; then
  mkdir data/client/releases/qa/apks
fi
if [ ! -d data/client/releases/qa/pwas ]; then
  mkdir data/client/releases/qa/pwas
fi
if [ ! -d data/client/releases/prod/dat ]; then
  mkdir data/client/releases/prod/dat
fi
if [ ! -d data/client/releases/qa/dat ]; then
  mkdir data/client/releases/qa/dat
fi
if [ ! -f data/id_rsa ]; then
  echo '' > data/id_rsa
fi
if [ ! -f data/id_rsa.pub ]; then
  echo '' > data/id_rsa.pub
fi
if [ ! -f data/reporting-worker-state.json ]; then
  echo '{}' > data/reporting-worker-state.json
fi
if [ ! -f data/paid-worker-state.json ]; then
  echo '{}' > data/paid-worker-state.json
fi
if [ ! -d data/dat-output ]; then
  mkdir data/dat-output
fi

#
# Load config.
#

source ./config.defaults.sh
if [ -f "./config.sh" ]; then
  source ./config.sh
else
  echo "You have no config.sh. Copy config.defaults.sh to config.sh, change the passwords and try again." && exit 1;
fi

if echo "$T_MODULES" | grep mysql; then
  ./mysql-create-dirs.sh
fi

if echo "$T_USE_MYSQL_CONTAINER" | grep "true"; then
    ./mysql-start-container.sh
    echo "Waiting 60 seconds for mysql container to start..."
        sleep 60
        ./mysql-setup.sh
fi

if echo "$T_MYSQL_PHPMYADMIN" | grep "TRUE"; then
  echo "Starting phpmyadmin..."
  ./phpmyadmin-start.sh
fi

#
# Get software and shut down existing containers if they exist.
#

# Allow to specify Tangerine Version as parameter in ./start.sh, other wise use the most recent tag.
if [ "$1" = "" ]; then
  if [ "$T_TAG" = "" ]; then
    T_TAG=$(git describe --tags --abbrev=0)
  else
    T_TAG="$T_TAG"
  fi
else
  T_TAG="$1"
fi

echo "Pulling $T_TAG"
docker pull tangerine/tangerine:$T_TAG

echo "Stopping $T_CONTAINER_NAME"
docker stop $T_CONTAINER_NAME > /dev/null 
echo "Removing $T_CONTAINER_NAME"
docker rm $T_CONTAINER_NAME > /dev/null 

#
# Set up couchdb
#

T_COUCHDB_ENDPOINT="http://$T_COUCHDB_USER_ADMIN_NAME:$T_COUCHDB_USER_ADMIN_PASS@couchdb:5984/"

if [ ! -d data/couchdb ]; then
  mkdir data/couchdb
fi
if [ ! -d data/couchdb/data ]; then
  mkdir data/couchdb/data
fi
if [ ! -d data/couchdb/local.d ]; then
  mkdir data/couchdb/local.d
fi
if [ ! -f data/couchdb/local.d/local.ini ]; then
  echo "
[chttpd]
bind_address = any

[httpd]
bind_address = any

[couch_httpd_auth]
require_valid_user = true

[chttpd]
require_valid_user = true
  " > data/couchdb/local.d/local.ini
fi

[ "$(docker ps | grep $T_COUCHDB_CONTAINER_NAME)" ] && docker stop $T_COUCHDB_CONTAINER_NAME
[ "$(docker ps -a | grep $T_COUCHDB_CONTAINER_NAME)" ] && docker rm $T_COUCHDB_CONTAINER_NAME

CMD="docker run -d \
   --restart on-failure \
   --ulimit nofile=65536:65536 \
   -e COUCHDB_USER=\"$T_COUCHDB_USER_ADMIN_NAME\" \
   -e COUCHDB_PASSWORD=\"$T_COUCHDB_USER_ADMIN_PASS\" \
   $T_COUCHDB_PORT_MAPPING \
   -v \"$HOST_DIR/data/couchdb/data:/opt/couchdb/data\" \
   -v \"$HOST_DIR/data/couchdb/local.d:/opt/couchdb/etc/local.d\" \
   --name \"$T_COUCHDB_CONTAINER_NAME\" \
   couchdb:3.3.3
"
echo $CMD
eval "$CMD"
sleep 10

# A marker written on the host must be visible inside couchdb. If it is not, couchdb is on an empty folder, and
# starting Tangerine would run install() against it. Stop before the Tangerine container exists.
MOUNT_MARK=".mount-check-$$"
touch "data/couchdb/data/$MOUNT_MARK"
if ! docker exec "$T_COUCHDB_CONTAINER_NAME" test -f "/opt/couchdb/data/$MOUNT_MARK"; then
  rm -f "data/couchdb/data/$MOUNT_MARK"
  docker stop "$T_COUCHDB_CONTAINER_NAME"
  echo "couchdb cannot see data/couchdb/data (mount source $HOST_DIR/data/couchdb/data). Tangerine not started." >&2
  exit 1
fi
rm -f "data/couchdb/data/$MOUNT_MARK"

#
# Start Tangerine.
#

RUN_OPTIONS="
  --link $T_COUCHDB_CONTAINER_NAME:couchdb \
  --name $T_CONTAINER_NAME \
  --restart unless-stopped \
  --env \"NODE_ENV=development\" \
  --env \"T_VERSION=$T_TAG\" \
  --env \"T_PROTOCOL=$T_PROTOCOL\" \
  --env \"T_USER1=$T_USER1\" \
  --env \"T_USER1_PASSWORD=$T_USER1_PASSWORD\" \
  --env \"T_HOST_NAME=$T_HOST_NAME\" \
  --env \"T_UPLOAD_TOKEN=$T_UPLOAD_TOKEN\" \
  --env \"T_COUCHDB_ENDPOINT=$T_COUCHDB_ENDPOINT\" \
  --env \"T_COUCHDB_USER_ADMIN_NAME=$T_COUCHDB_USER_ADMIN_NAME\" \
  --env \"T_COUCHDB_USER_ADMIN_PASS=$T_COUCHDB_USER_ADMIN_PASS\" \
  --env \"T_USER1_MANAGED_SERVER_USERS=$T_USER1_MANAGED_SERVER_USERS\" \
  --env \"T_HIDE_PROFILE=$T_HIDE_PROFILE\" \
  --env \"T_AUTO_COMMIT=$T_AUTO_COMMIT\" \
  --env \"T_AUTO_COMMIT_FREQUENCY=$T_AUTO_COMMIT_FREQUENCY\" \
  --env \"T_CSV_BATCH_SIZE=$T_CSV_BATCH_SIZE\" \
  --env \"T_REPORTING_DELAY=$T_REPORTING_DELAY\" \
  --env \"T_MODULES=$T_MODULES\" \
  --env \"T_INTEGRATION_CONTAINER=$T_INTEGRATION_CONTAINER\" \
  --env \"T_FORM_SHARING_LIBRARY_URL=$T_FORM_SHARING_LIBRARY_URL\" \
  --env \"T_FORM_SHARING_LIBRARY_SIGNING_KEY=$T_FORM_SHARING_LIBRARY_SIGNING_KEY\" \
  --env \"T_FORM_SHARING_MAX_COPY_BYTES=$T_FORM_SHARING_MAX_COPY_BYTES\" \
  --env \"T_TRUST_PROXY=$T_TRUST_PROXY\" \
  --env \"T_UPLOAD_MAX_BYTES=$T_UPLOAD_MAX_BYTES\" \
  --env \"T_RATE_LIMIT_DISABLED=$T_RATE_LIMIT_DISABLED\" \
  --env \"T_RATE_LIMIT_WINDOW_MS=$T_RATE_LIMIT_WINDOW_MS\" \
  --env \"T_RATE_LIMIT_MAX=$T_RATE_LIMIT_MAX\" \
  --env \"T_RATE_LIMIT_RESET_MAX=$T_RATE_LIMIT_RESET_MAX\" \
  --env \"T_RATE_LIMIT_REGISTRATION_MAX=$T_RATE_LIMIT_REGISTRATION_MAX\" \
  --env \"T_RATE_LIMIT_REGISTRATION_WINDOW_MS=$T_RATE_LIMIT_REGISTRATION_WINDOW_MS\" \
  --env \"T_RATE_LIMIT_ROSTER_WRITE_MAX=$T_RATE_LIMIT_ROSTER_WRITE_MAX\" \
  --env \"T_RATE_LIMIT_ROSTER_READ_MAX=$T_RATE_LIMIT_ROSTER_READ_MAX\" \
  --env \"T_RATE_LIMIT_FORM_SHARING_READ_MAX=$T_RATE_LIMIT_FORM_SHARING_READ_MAX\" \
  --env \"T_RATE_LIMIT_FORM_SHARING_WRITE_MAX=$T_RATE_LIMIT_FORM_SHARING_WRITE_MAX\" \
  --env \"T_CORS_ALLOWED_ORIGINS=$T_CORS_ALLOWED_ORIGINS\" \
  --env \"T_PAID_ALLOWANCE=$T_PAID_ALLOWANCE\" \
  --env \"T_PAID_MODE=$T_PAID_MODE\" \
  --env \"T_CATEGORIES=$T_CATEGORIES\" \
  --env \"T_LEGACY=$T_LEGACY\" \
  --env \"T_REGISTRATION_REQUIRES_SERVER_USER=$T_REGISTRATION_REQUIRES_SERVER_USER\" \
  --env \"T_CENTRALLY_MANAGED_USER_PROFILE=$T_CENTRALLY_MANAGED_USER_PROFILE\" \
  --env \"T_USER_SHORT_CODE_LENGTH=$T_USER_SHORT_CODE_LENGTH\" \
  --env \"T_ORIENTATION=$T_ORIENTATION\" \
  --env \"T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH=$T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH\" \
  --env \"T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH=$T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH\" \
  --env \"T_REPORTING_MARK_SKIPPED_WITH=$T_REPORTING_MARK_SKIPPED_WITH\" \
  --env \"T_REPORTING_MARK_UNDEFINED_WITH=$T_REPORTING_MARK_UNDEFINED_WITH\" \
  --env \"T_HIDE_SKIP_IF=$T_HIDE_SKIP_IF\" \
  --env \"T_ARCHIVE_APKS_TO_DISK=$T_ARCHIVE_APKS_TO_DISK\" \
  --env \"T_ARCHIVE_PWAS_TO_DISK=$T_ARCHIVE_PWAS_TO_DISK\" \
  --env \"T_PASSWORD_POLICY=$T_PASSWORD_POLICY\" \
  --env \"T_PASSWORD_RECIPE=$T_PASSWORD_RECIPE\" \
  --env \"T_CUSTOM_LOGIN_MARKUP=$T_CUSTOM_LOGIN_MARKUP\" \
  --env \"T_JWT_ISSUER=$T_JWT_ISSUER\" \
  --env \"T_JWT_EXPIRES_IN=$T_JWT_EXPIRES_IN\" \
  --env \"T_DEVICE_JWT_SECRET=$T_DEVICE_JWT_SECRET\" \
  --env \"T_SESSION_JWT_SECRET=$T_SESSION_JWT_SECRET\" \
  --env \"T_DEVICE_ACCESS_TOKEN_EXPIRES_IN=$T_DEVICE_ACCESS_TOKEN_EXPIRES_IN\" \
  --env \"T_DEVICE_REFRESH_TOKEN_EXPIRES_IN=$T_DEVICE_REFRESH_TOKEN_EXPIRES_IN\" \
  --env \"T_ONLY_PROCESS_THESE_GROUPS=$T_ONLY_PROCESS_THESE_GROUPS\" \
  --env \"T_LIMIT_NUMBER_OF_CHANGES=$T_LIMIT_NUMBER_OF_CHANGES\" \
  --env \"T_UPLOAD_WITHOUT_UPDATING_REV=$T_UPLOAD_WITHOUT_UPDATING_REV\" \
  --env \"T_LOCK_POLICY=$T_LOCK_POLICY\" \
  --env \"T_BODY_LIMIT=$T_BODY_LIMIT\" \
  --env \"T_BODY_LIMIT_LARGE=$T_BODY_LIMIT_LARGE\" \
  --env \"T_UPLOAD_INFLATED_LIMIT_BYTES=$T_UPLOAD_INFLATED_LIMIT_BYTES\" \
  --env \"T_CLAIM_ATTEMPT_MAX=$T_CLAIM_ATTEMPT_MAX\" \
  --env \"T_CLAIM_ATTEMPT_WINDOW_MS=$T_CLAIM_ATTEMPT_WINDOW_MS\" \
  --env \"T_RATE_LIMIT_XLSFORM_READ_MAX=$T_RATE_LIMIT_XLSFORM_READ_MAX\" \
  --env \"T_RATE_LIMIT_XLSFORM_CHECK_MAX=$T_RATE_LIMIT_XLSFORM_CHECK_MAX\" \
  --env \"T_RATE_LIMIT_XLSFORM_WRITE_MAX=$T_RATE_LIMIT_XLSFORM_WRITE_MAX\" \
  --env \"T_UPGRADE_TIMEOUT_MINUTES=$T_UPGRADE_TIMEOUT_MINUTES\" \
  --env \"T_SURVEY_MEDIA_RATE=$T_SURVEY_MEDIA_RATE\" \
  --env \"T_SURVEY_MEDIA_PENDING_MAX_MB=$T_SURVEY_MEDIA_PENDING_MAX_MB\" \
  --env \"T_XLSFORM_MAX_ENTRIES=$T_XLSFORM_MAX_ENTRIES\" \
  --env \"T_XLSFORM_MAX_UNCOMPRESSED=$T_XLSFORM_MAX_UNCOMPRESSED\" \
  --env \"T_XLSFORM_MAX_RATIO=$T_XLSFORM_MAX_RATIO\" \
  --env \"T_XLSFORM_MAX_ROWS=$T_XLSFORM_MAX_ROWS\" \
  --env \"T_XLSFORM_MAX_CELL=$T_XLSFORM_MAX_CELL\" \
  --env \"T_SECRETS_KEY=$T_SECRETS_KEY\" \
  --env \"T_SECRETS_KEY_FILE=$T_SECRETS_KEY_FILE\" \
  --env \"T_SESSION_JWT_SECRET_FILE=$T_SESSION_JWT_SECRET_FILE\" \
  --env \"T_DEVICE_JWT_SECRET_FILE=$T_DEVICE_JWT_SECRET_FILE\" \
  --env \"T_DEVICE_GROUPLESS_TOKEN_CUTOFF=$T_DEVICE_GROUPLESS_TOKEN_CUTOFF\" \
  --env \"T_ROSTER_PAGE_SIZE=$T_ROSTER_PAGE_SIZE\" \
  --env \"T_ROSTER_MAX_DOCS=$T_ROSTER_MAX_DOCS\" \
  --env \"T_COUCHDB_SHARDS=$T_COUCHDB_SHARDS\" \
  --volume \"$HOST_DIR/content-sets:/tangerine/content-sets:delegated\" \
  --volume \"$HOST_DIR/data/dat-output:/dat-output/\" \
  --volume \"$HOST_DIR/data/reporting-worker-state.json:/reporting-worker-state.json\" \
  --volume \"$HOST_DIR/data/paid-worker-state.json:/paid-worker-state.json\" \
  --volume \"$HOST_DIR/data/id_rsa:/root/.ssh/id_rsa:delegated\" \
  --volume \"$HOST_DIR/data/id_rsa.pub:/root/.ssh/id_rsa.pub:delegated\" \
  --volume \"$HOST_DIR/data/client/releases:/tangerine/client/releases/\" \
  --volume \"$HOST_DIR/data/csv:/csv/\" \
  --volume \"$HOST_DIR/data/archives:/archives/\" \
  --volume \"$HOST_DIR/data/signing-keystore:/signing-keystore/\" \
  --volume \"$HOST_DIR/data/groups:/tangerine/groups/\" \
  --volume \"$HOST_DIR/data/client/content/groups:/tangerine/client/content/groups\" \
  --volume \"$HOST_DIR/translations:/tangerine/translations:delegated\" \
" 

# Disable Tangerine claiming a port as it will be proxied by nginx.
if [ $SSL_RUNNING ]; then
  RUN_OPTIONS="
    $RUN_OPTIONS \
    -e "LETSENCRYPT_HOST=$T_HOST_NAME" \
    -e "VIRTUAL_HOST=$T_HOST_NAME" \
    -e "LETSENCRYPT_EMAIL=$T_MAINTAINER_EMAIL" \
  "
else
  RUN_OPTIONS="
    $RUN_OPTIONS \
    $T_PORT_MAPPING \
  "
fi

if echo "$T_USE_MYSQL_CONTAINER" | grep "true"; then
  echo "Linking mysql container ..."
  RUN_OPTIONS="
    --link $T_MYSQL_CONTAINER_NAME:mysql \
    $RUN_OPTIONS
  "
fi

if echo "$T_MODULES" | grep mysql; then
RUN_OPTIONS="
  --env \"T_MYSQL_CONTAINER_NAME=$T_MYSQL_CONTAINER_NAME\" \
  --env \"T_MYSQL_USER=$T_MYSQL_USER\" \
  --env \"T_MYSQL_PASSWORD=$T_MYSQL_PASSWORD\" \
  --env \"T_MYSQL_MULTI_PARTICIPANT_SCHEMA=$T_MYSQL_MULTI_PARTICIPANT_SCHEMA\" \
  --volume \"$HOST_DIR/data/mysql/state:/mysql-module-state:delegated\" \
  --volume \"$HOST_DIR/server/src/modules/mysql-js/conf.d:/etc/mysql/conf.d:delegated\" \
  $RUN_OPTIONS
"
fi

CMD="docker run -d $RUN_OPTIONS tangerine/tangerine:$T_TAG"

echo "Running $T_CONTAINER_NAME at version $T_TAG"
echo "$CMD"
eval ${CMD}

# The integration worker. Its own flag, NOT a grep of T_MODULES: the authoritative enable set is
# (T_MODULES u module-registry) - disabled, and a group may enable `integration` purely in its
# registry doc. start.sh runs on the host and cannot read a group database, so a T_MODULES gate would
# silently miss every registry-only enable. Two axes, deliberately separate, both required.
if echo "$T_INTEGRATION_CONTAINER" | grep "true"; then
  echo "Starting the integration worker..."
  ./server/src/modules/integration/container/start-container.sh
fi

# NOTE: the old "Installing missing plugin" step that added cordova-plugin-whitelist
# at runtime was removed. That plugin is deprecated and unnecessary since
# cordova-android 6 (navigation/intent/CSP allow-listing is handled in config.xml +
# core), and re-adding it against cordova-android 13 errors / pollutes the APK build dir.
echo ""
echo ""
echo ""
echo "🍊  Woohoo! Tangerine is running! 🍊"
echo ""
echo "Run 'docker exec tangerine info' to get a list of commands."
echo ""
