#!/bin/bash

# Any failed step exits non-zero (releases.js answers 500). The release is built in .pwa-temporary and swapped in last.
# One release per group at a time (same lock as release-apk.sh); each group builds in its own work folder.
set -eo pipefail

# Overridable only so the spec can run this against a temporary tree.
TANGERINE_ROOT="${TANGERINE_ROOT:-/tangerine}"

GROUP="$1"
CONTENT_PATH="$2"
RELEASE_TYPE="$3"
RELEASE_DIRECTORY="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/pwas/$GROUP"
BUILD_ID="$4"
UUID="$4"
VERSION_TAG="$5"
ARCHIVE_DIRECTORY="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/pwas/archive/$GROUP/$BUILD_ID-$VERSION_TAG"

echo "RELEASE_DIRECTORY: $RELEASE_DIRECTORY"

if [ "$2" = "--help" ] || [ "$GROUP" = "" ] || [ "$CONTENT_PATH" = "" ] || [ "$RELEASE_TYPE" = "" ]; then
  echo ""
  echo "RELEASE PWA"
  echo "A command for releasing a PWA using a secret URL."
  echo ""
  echo "./release-pwa.sh <secret> <content path> <release type>"
  echo ""
  echo "Release type is either qa or prod."
  echo ""
  echo "Usage:"
  echo "  release-pwa a4uw93 ./content/groups/group-a prod"
  echo ""
  echo "Then visit https://foo.tangerinecentral.org/pwa/a4uw93/"
  echo ""
  echo ""
  exit
fi

SW_GENERATOR="$TANGERINE_ROOT/client/pwa-tools/service-worker-generator"
WORK_DIRECTORY="$SW_GENERATOR/.pwa-work-$GROUP"
LOCK_FILE="$SW_GENERATOR/.pwa-work-$GROUP.lock"

# Remove a stale lock first, as release-apk.sh does: a lock older than 20 minutes means a killed run
# (the EXIT trap below deletes the lock on any normal exit).
if [ -f "$LOCK_FILE" ] && [ -n "$(find "$LOCK_FILE" -mmin +20 2>/dev/null)" ]; then
  echo "Stale PWA release lock (older than 20 minutes) found; removing it."
  rm -f "$LOCK_FILE"
fi

if [ -f "$LOCK_FILE" ]; then
  echo "ERROR: Another PWA release for group '$GROUP' is already in progress. Please try again in 2 minutes."
  exit 1
fi

touch "$LOCK_FILE"
# Set only once the lock is ours, so a refused run never removes another run's work.
on_exit () {
  rm -rf "$WORK_DIRECTORY"
  rm -f "$LOCK_FILE"
}
trap on_exit EXIT

# A custom app (client/index.js) is built here as for an APK, so the PWA ships this release's
# custom-scripts.js, not the one the last APK release left. A core group has nothing to build; a
# custom app that fails to build gets no release (set -e) and the previous one stays served.
if [ -f "$TANGERINE_ROOT/groups/$GROUP/package.json" ]; then
  "$(dirname "$(readlink -f "$0")")/group-build.sh" "$TANGERINE_ROOT/groups/$GROUP"
fi

cd "$TANGERINE_ROOT/client"

if [ -z "$T_ORIENTATION" ]
then
    echo "releasing in the default orientation."
    sed -i -e "s#T_ORIENTATION#portrait#g" builds/pwa/manifest.json
else
    echo "releasing in the configured orientation: $T_ORIENTATION."
    # modify the orientation per configuration settings
    sed -i -e "s#T_ORIENTATION#"$T_ORIENTATION"#g" builds/pwa/manifest.json
fi

# Create a temporary PWA folder that we'll move to the secret. A failed earlier run can leave one
# behind; cp -r into an existing directory would nest the copy inside it. workbox reads its config
# from the working directory, so the config goes into the work folder too.
rm -rf "$WORK_DIRECTORY"
mkdir -p "$WORK_DIRECTORY"
cp -r builds/pwa "$WORK_DIRECTORY/.pwa-temporary"
cp "$SW_GENERATOR/workbox-cli-config.js" "$WORK_DIRECTORY/"
cd "$WORK_DIRECTORY"

# Generate release UUID and name the service worker after it.
# UUID=$(./node_modules/.bin/uuid)
mv .pwa-temporary/release-uuid .pwa-temporary/"$UUID"

# Install content into PWA.
rm -rf .pwa-temporary/"$UUID"/app/assets
cp -r "$CONTENT_PATH" .pwa-temporary/"$UUID"/app/assets

echo "RELEASE PWA: removing client-uploads dir"
rm -rf .pwa-temporary/"$UUID"/app/assets/client-uploads

echo $BUILD_ID > .pwa-temporary/"$UUID"/app/assets/tangerine-build-id
echo $RELEASE_TYPE > .pwa-temporary/"$UUID"/app/assets/tangerine-build-channel
echo $VERSION_TAG > .pwa-temporary/"$UUID"/app/assets/tangerine-version-tag 
echo $T_VERSION > .pwa-temporary/"$UUID"/app/assets/tangerine-version

# Add logo.
cp .pwa-temporary/logo.svg .pwa-temporary/"$UUID"/

# Generate service worker.
"$SW_GENERATOR/node_modules/.bin/workbox" generateSW workbox-cli-config.js
cat "$SW_GENERATOR/remove-old-cache.js" >> .pwa-temporary/sw.js

mv .pwa-temporary/sw.js .pwa-temporary/"$UUID".js
echo "$UUID" > .pwa-temporary/release-uuid.txt

if [ "$T_ARCHIVE_PWAS_TO_DISK" == true ]; then
  mkdir -p "$ARCHIVE_DIRECTORY"
  cp -r .pwa-temporary "$ARCHIVE_DIRECTORY"
fi
# Swap: the previous release is set aside only now that the new one is complete.
mkdir -p "${RELEASE_DIRECTORY%/*}"
rm -rf "$RELEASE_DIRECTORY.previous"
if [ -d "$RELEASE_DIRECTORY" ]; then mv "$RELEASE_DIRECTORY" "$RELEASE_DIRECTORY.previous"; fi
mv .pwa-temporary "$RELEASE_DIRECTORY"
rm -r "$RELEASE_DIRECTORY.previous" 2>/dev/null || true


echo "Release with UUID of $UUID to $RELEASE_DIRECTORY with Build ID of $BUILD_ID, channel of $RELEASE_TYPE, versionTag of $VERSION_TAG"