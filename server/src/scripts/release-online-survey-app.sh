#!/bin/bash

# Any failed step exits non-zero (releases.js answers 500). A failed release is no release: the previous one is
# removed first and a failed run removes its half-built folder. Built per run, moved onto the public path only when complete.
set -eo pipefail

# Overridable only so the spec can run this against a temporary tree.
TANGERINE_ROOT="${TANGERINE_ROOT:-/tangerine}"

GROUP_ID="$1"
FORM_ID="$2"
RELEASE_TYPE="$3"
APP_NAME=$(echo "$4" | sed "s/ /_/g") # sanitize spaces in app name
UPLOAD_KEY="$5"
REQUIRE_ACCESS_CODE="$6"

if [ "$2" = "--help" ] || [ "$GROUP_ID" = "" ] || [ "$FORM_ID" = "" ] || [ "$RELEASE_TYPE" = "" ]; then
  echo ""
  echo "RELEASE Online Survey App"
  echo "A command for releasing the Online Survey App for a specific form in a group."
  echo ""
  echo "./release-online-survey-app.sh <groupId> <formId> <releaseType> <appName> <uploadKey> [requireAccessCode]"
  echo ""
  echo "Release type is either qa or prod."
  echo ""
  echo "Usage:"
  echo "  ./release-online-survey-app.sh group-e6d8abfc-0034-4efd-8c79-00e0469c59b4 form-1234 prod \"Frank's Form\" upload1234"
  echo ""
  echo "Then visit https://foo.tanerinecentral.org/releases/prod/online-survey-apps/group-e6d8abfc-0034-4efd-8c79-00e0469c59b4/form-1234/"
  echo ""
  echo ""
  exit
fi

# The three ids name directories and used to land in sed program text and unquoted rm/cp operands:
# a form id `f$(touch${IFS}x)#e` ran a command (audit run-3 #29). Plain ids only, before any file is touched.
if ! [[ "$GROUP_ID" =~ ^[A-Za-z0-9_-]+$ ]]; then echo "Refusing: unsafe group id"; exit 1; fi
if ! [[ "$FORM_ID" =~ ^[A-Za-z0-9_-]+$ ]]; then echo "Refusing: unsafe form id"; exit 1; fi
if ! [[ "$RELEASE_TYPE" =~ ^[A-Za-z0-9_-]+$ ]]; then echo "Refusing: unsafe release type"; exit 1; fi

# Create the release online survey app directory for the group
GROUP_DIRECTORY="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/online-survey-apps/$GROUP_ID"
mkdir -p "$GROUP_DIRECTORY"

LIVE_DIRECTORY="$GROUP_DIRECTORY/$FORM_ID"
# .building* and .previous are leftovers of earlier versions of this script.
rm -rf "$LIVE_DIRECTORY" "$LIVE_DIRECTORY".building* "$LIVE_DIRECTORY.previous"
# Built per run ($$) in a dot-folder staging dir (not served; inside the releases mount, so the final mv is a rename).
# RELEASE_DIRECTORY is never reassigned: the EXIT trap deletes it on failure.
STAGING_DIRECTORY="$TANGERINE_ROOT/client/releases/.staging/$RELEASE_TYPE/online-survey-apps/$GROUP_ID"
mkdir -p "$STAGING_DIRECTORY"
RELEASE_DIRECTORY="$STAGING_DIRECTORY/$FORM_ID.$$"
trap 'status=$?; if [ $status -ne 0 ]; then rm -rf "$RELEASE_DIRECTORY"; fi' EXIT

FORM_CLIENT_DIRECTORY="$TANGERINE_ROOT/groups/$GROUP_ID/client"
FORM_DIRECTORY="$FORM_CLIENT_DIRECTORY/$FORM_ID"
LOCATION_LIST_PATH="$FORM_CLIENT_DIRECTORY/location-list.json"
LOCATION_LISTS_DIRECTORY="$FORM_CLIENT_DIRECTORY/locations"
MEDIA_DIRECTORY="$FORM_CLIENT_DIRECTORY/media"
CUSTOM_SCRIPTS="$FORM_CLIENT_DIRECTORY/custom-scripts.js"
CUSTOM_SCRIPTS_MAP="$FORM_CLIENT_DIRECTORY/custom-scripts.js.map"
CUSTOM_LOGIN_MARKUP="$FORM_CLIENT_DIRECTORY/custom-login-markup.html"

# Build first: the build writes custom-scripts.js, which is copied below. Copied before the build,
# the release shipped the previous build's scripts.
if [ -f "$TANGERINE_ROOT/groups/$GROUP_ID/package.json" ]; then
  # One build path for every release (audit run-5 #9): loader scan, no install scripts, empty env.
  # A group with no client/index.js has nothing to build; one that fails to build stops the release.
  "$(dirname "$(readlink -f "$0")")/group-build.sh" "$TANGERINE_ROOT/groups/$GROUP_ID"
fi

# Set up the release dir from the dist
cp -r "$TANGERINE_ROOT/online-survey-app/dist/online-survey-app/" "$RELEASE_DIRECTORY"

# Ensure the release directories exists
mkdir -p "$RELEASE_DIRECTORY/assets"
mkdir -p "$RELEASE_DIRECTORY/assets/form"
mkdir -p "$RELEASE_DIRECTORY/assets/locations"
mkdir -p "$RELEASE_DIRECTORY/assets/media"

# Copy the form, location list, and media to the release directory. The form and the translations
# are required; the rest are absent from many groups (the default content set has no .map, login
# markup, locations/ or media/), which was always tolerated and still is.
cp -r "$FORM_DIRECTORY"/*.html "$RELEASE_DIRECTORY/assets/form/"
cp "$TANGERINE_ROOT"/translations/*.json "$RELEASE_DIRECTORY/assets/"
for OPTIONAL in "$LOCATION_LIST_PATH" "$LOCATION_LISTS_DIRECTORY" "$MEDIA_DIRECTORY" "$CUSTOM_SCRIPTS" "$CUSTOM_SCRIPTS_MAP" "$CUSTOM_LOGIN_MARKUP"
do
  if [ -e "$OPTIONAL" ]; then cp -r "$OPTIONAL" "$RELEASE_DIRECTORY/assets/"; fi
done

CASE_DEFINITIONS="$FORM_CLIENT_DIRECTORY/case-definitions.json"
echo "CASE_DEFINITIONS: $CASE_DEFINITIONS"
if [ -f "$CASE_DEFINITIONS" ]; then
  echo "Found case definitions"
  cp "$CASE_DEFINITIONS" "$RELEASE_DIRECTORY/assets/"
  # Each "src" (like "./assets/parent-of-child-6-7-case.json") names a file in the group client
  # directory. The file is group-authored, and the release directory is public, so a src that resolves
  # anywhere else (`../../../tangerine/...`) is refused rather than copied (audit run-3 #27).
  CLIENT_REAL="$(realpath -m -- "$FORM_CLIENT_DIRECTORY")"
  jq -r '.. | objects | .src? // empty | strings' "$CASE_DEFINITIONS" | while IFS= read -r SRC
  do
    SRC_PATH="$(realpath -m -- "$FORM_CLIENT_DIRECTORY/${SRC#./assets/}")"
    case "$SRC_PATH" in
      "$CLIENT_REAL"/*) cp -- "$SRC_PATH" "$RELEASE_DIRECTORY/assets/" ;;
      *) echo "Refusing case definition src outside the group client directory: $SRC" ;;
    esac
  done
fi

FORM_UPLOAD_URL="/onlineSurvey/saveResponse/$GROUP_ID/$FORM_ID"

if [[ $REQUIRE_ACCESS_CODE == 'true' ]]; then
  REQUIRE_ACCESS_CODE="true"
else
  REQUIRE_ACCESS_CODE="false"
fi

# NOTE: App Config does NOT come from the app-config.json file in the release directory
# Every value goes in as a jq --arg, never as program text: sed `#e` ran a command (#29) and a helpLink
# spliced into the jq program read the server environment into the public release (#28).
HELP_LINK="$(jq -r '.helpLink // ""' "$FORM_CLIENT_DIRECTORY/app-config.json")"
APP_CONFIG="$RELEASE_DIRECTORY/assets/app-config.json"
jq --arg groupId "$GROUP_ID" --arg formUploadURL "$FORM_UPLOAD_URL" --arg uploadKey "$UPLOAD_KEY" \
  --arg appName "$APP_NAME" --arg requireAccessCode "$REQUIRE_ACCESS_CODE" --arg helpLink "$HELP_LINK" \
  '.groupId = $groupId | .formUploadURL = $formUploadURL | .uploadKey = $uploadKey | .appName = $appName | .requireAccessCode = $requireAccessCode | .helpLink = $helpLink' \
  "$APP_CONFIG" > "$APP_CONFIG.tmp"
mv "$APP_CONFIG.tmp" "$APP_CONFIG"

# Publish. rm first: mv onto an existing folder (a concurrent run that finished) would nest inside it.
rm -rf "$LIVE_DIRECTORY"
mv "$RELEASE_DIRECTORY" "$LIVE_DIRECTORY"

echo "Release with UUID of $UUID to $LIVE_DIRECTORY with Build ID of $BUILD_ID, channel of $RELEASE_TYPE"
