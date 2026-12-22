#!/bin/bash

# Any failed step stops the build non-zero and the status file says FAILED. Built in "$RELEASE_DIRECTORY"
# and swapped into place last, so the previous APK stays served and a failed build leaves it untouched.
set -eo pipefail

# Overridable only so the spec can run this against a temporary tree.
TANGERINE_ROOT="${TANGERINE_ROOT:-/tangerine}"

GROUP="$1"
CONTENT_PATH="$2"
RELEASE_TYPE="$3"
T_PROTOCOL="$4"
T_HOST_NAME="$5"
PACKAGE="$6"
APPNAME="$7"
APPNAME_REPLACE="<name>${7}"
BUILD_ID="$8"
VERSION_TAG="$9"
CORDOVA_DIRECTORY="$TANGERINE_ROOT/client/builds/apk"
LIVE_DIRECTORY="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/apks/$GROUP"
RELEASE_DIRECTORY="$LIVE_DIRECTORY.building"
STATUS_FILE="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/apks/$GROUP.json"
# New Lock File Definition
LOCK_FILE="$TANGERINE_ROOT/client/builds/apk/release-apk.lock"

# --------------------------------
URL="$T_PROTOCOL://$T_HOST_NAME/releases/$RELEASE_TYPE/apks/$GROUP/www"
CHCP_URL="$T_PROTOCOL://$T_HOST_NAME/releases/$RELEASE_TYPE/apks/$GROUP/www/chcp.json"
DATE=`date '+%Y-%m-%d %H:%M:%S'`
# cordova-android is now pinned by published npm version (the base image no longer
# git-clones it to /opt/cordova-android).
CORDOVA_ANDROID_VERSION="13.0.0"
ARCHIVE_DIRECTORY="$TANGERINE_ROOT/client/releases/$RELEASE_TYPE/apks/archive/$GROUP"

# Remove a stale lock first: one older than 20 minutes means a killed build whose EXIT trap never fired.
if [ -f "$LOCK_FILE" ] && [ -n "$(find "$LOCK_FILE" -mmin +20 2>/dev/null)" ]; then
	echo "Stale APK lock file (older than 20 minutes) found; removing it."
	rm -f "$LOCK_FILE"
fi

# Check if the lock file exists
if [ -f "$LOCK_FILE" ]; then
	    echo "ERROR: Another APK generation for group '$GROUP' is already in progress."
	    	echo '{"processing":true,"step":"Another APK generation in progress. Please try again in 2 minutes."}' > $STATUS_FILE
		    exit 1
		    	
fi

# Create the lock file
touch "$LOCK_FILE"
# Remove the lock on exit; once the build has started a non-zero exit replaces the status with a failure
# (processing stays true: the editor treats processing:false as "Download your APK").
on_exit () {
  EXIT_CODE=$?
  rm -f "$LOCK_FILE"
  # A failed prod compile must not leave the store password behind in build.json.
  if [ -n "$BUILD_JSON" ]; then rm -f "$BUILD_JSON"; fi
  if [ "$EXIT_CODE" -ne 0 ] && [ -n "$BUILD_STARTED" ]; then
    echo "{\"processing\":true,\"failed\":true,\"step\":\"APK build FAILED (exit $EXIT_CODE). The previous APK is unchanged; see /apk.log on the server.\"}" > "$STATUS_FILE"
  fi
  echo "Lock file removed."
}
trap on_exit EXIT


echo "RELEASE APK script started $DATE"

if [ "$2" = "--help" ] || [ "$GROUP" = "" ] || [ "$CONTENT_PATH" = "" ] || [ "$RELEASE_TYPE" = "" ] || [ "$T_PROTOCOL" = "" ] || [ "$T_HOST_NAME" = "" ]; then
	  echo ""
	  echo "RELEASE APK"
	  echo "A command for releasing an APK using a group URL."
	  echo ""
	  echo "./release-apk.sh <group> <content path> <release type> <protocol> <hostname>"
	  echo ""
	  echo "Release type is either qa or prod."
	  echo ""
	  echo "<protocol> <hostname> are for the update URL"
	  echo ""
	  echo "Usage:"
	  echo "  release-apk a4uw93 ./content/groups/group-a qa"
	  echo ""
	  echo "Then visit https://foo.tangerinecentral.org/releases/qa/apk/a4uw93.apk"
	  exit 1
fi

# Mark build status early.
echo '{"processing":true,"step":"Generating APK configuration files"}' > $STATUS_FILE
BUILD_STARTED=1

# Only a leftover build directory from a failed run is cleared here; the live release is not touched.
echo "RELEASE APK: clearing $RELEASE_DIRECTORY"
rm -rf "$RELEASE_DIRECTORY"

if [ -f "$TANGERINE_ROOT/groups/$GROUP/package.json" ]; then
  # One build path for every release (audit run-5 #9): loader scan, no install scripts, empty env.
  # A group with no client/index.js has nothing to build; one that fails to build stops the release.
  "$(dirname "$(readlink -f "$0")")/group-build.sh" "$TANGERINE_ROOT/groups/$GROUP"
fi

#sleep 10

echo "RELEASE APK: copying cordova dir to release dir"
# Populate with the Cordova project from $CORDOVA_DIRECTORY
cp -r $CORDOVA_DIRECTORY $RELEASE_DIRECTORY

#sleep 10

#echo "RELEASE APK: rm assets dir from $RELEASE_DIRECTORY"
rm -rf $RELEASE_DIRECTORY/www/shell/assets
#sleep 10
# echo "RELEASE APK: Copy content dir to $RELEASE_DIRECTORY" less any client uplaods
# cp -r $CONTENT_PATH $RELEASE_DIRECTORY/www/shell/assets
rsync -a --exclude 'client-uploads' $CONTENT_PATH/ $RELEASE_DIRECTORY/www/shell/assets/
#sleep 10
cp "$TANGERINE_ROOT/logo.svg" $RELEASE_DIRECTORY/www/

cd $RELEASE_DIRECTORY

#echo "RELEASE APK: removing cordova-android package symlink"
rm -rf $RELEASE_DIRECTORY/node_modules/cordova-android
rm -rf $RELEASE_DIRECTORY/package-lock.json
#sleep 10
#echo "RELEASE APK: removing client-uploads dir"
rm -rf $RELEASE_DIRECTORY/client-uploads
rm -rf $RELEASE_DIRECTORY/www/shell/assets/client-uploads
#sleep 10
echo "RELEASE APK: removing Android platform"
# Tolerated: removing a platform the copied project does not have is not a build failure.
cordova platform rm android --no-telemetry || echo "RELEASE APK: no Android platform to remove"
#sleep 10
echo "RELEASE APK: Stash the Build ID and other metadata into the release docs"
# Stash the Build ID in the release.
echo $BUILD_ID > $RELEASE_DIRECTORY/www/shell/assets/tangerine-build-id 
echo $VERSION_TAG > $RELEASE_DIRECTORY/www/shell/assets/tangerine-version-tag 
echo $RELEASE_TYPE > $RELEASE_DIRECTORY/www/shell/assets/tangerine-build-channel
echo $PACKAGE > $RELEASE_DIRECTORY/www/shell/assets/tangerine-package-name
echo $T_VERSION > $RELEASE_DIRECTORY/www/shell/assets/tangerine-version

#sleep 10
echo "RELEASE APK: Search and replace text in config.xml"
# replace the URL property in config.xml
sed -e "s#CHCP_URL#"$CHCP_URL"#g" $RELEASE_DIRECTORY/config.xml > tmp;mv -f tmp $RELEASE_DIRECTORY/config.xml
#sleep 10
#echo "RELEASE APK: replace the package id value in config.xml"
sed -e "s#org.rti.tangerine#"$PACKAGE"#g" $RELEASE_DIRECTORY/config.xml > tmp;mv -f tmp $RELEASE_DIRECTORY/config.xml
#sleep 10
#echo "RELEASE APK: replace the app name value in config.xml"
sed -e s#"<name>Tangerine"#"${APPNAME_REPLACE}"#g $RELEASE_DIRECTORY/config.xml > tmp;mv -f tmp $RELEASE_DIRECTORY/config.xml
# The migration gate admits only slips that name this server's host.
sed -e "s#</widget>#    <preference name=\"TangerineMigrationHost\" value=\"$T_HOST_NAME\" />\n</widget>#" $RELEASE_DIRECTORY/config.xml > tmp;mv -f tmp $RELEASE_DIRECTORY/config.xml
#echo "RELEASE APK: Copying cordova-hcp.json."
cp "$TANGERINE_ROOT/client/android-tools/cordova-hot-code-push/cordova-hcp-template.json" $RELEASE_DIRECTORY/cordova-hcp.json
#echo "RELEASE APK: replace the URL value in cordova-hcp.json"
sed -e "s#URL#"$URL"#g" $RELEASE_DIRECTORY/cordova-hcp.json > tmp;mv -f tmp $RELEASE_DIRECTORY/cordova-hcp.json
#echo "RELEASE APK: replace the $PACKAGE value in cordova-hcp.json"
sed -e "s#PACKAGE#"$PACKAGE"#g" $RELEASE_DIRECTORY/cordova-hcp.json > tmp;mv -f tmp $RELEASE_DIRECTORY/cordova-hcp.json
#echo "RELEASE APK: replace the $APPNAME value in cordova-hcp.json"
sed -e "s#APPNAME#$APPNAME#g" $RELEASE_DIRECTORY/cordova-hcp.json > tmp;mv -f tmp $RELEASE_DIRECTORY/cordova-hcp.json

echo "RELEASE APK: Create the chcp manifest."
# Create the chcp manifest.
node "$TANGERINE_ROOT/server/src/scripts/cordova-hcp-build.js"
echo '{"processing":true,"step":"Compiling APK"}' > $STATUS_FILE
#sleep 10
echo "RELEASE APK: adding Android platform"
cordova platform add "android@$CORDOVA_ANDROID_VERSION" --no-telemetry

echo "RELEASE APK: running Cordova build."
# Split build into prepare + compile so we can collapse duplicate <uses-permission>
# entries (declared by several abandoned plugins) that AGP 8's manifest merger
# rejects. Must mirror the Dockerfile's build-time dance.
cordova prepare android --no-telemetry
node "$TANGERINE_ROOT/server/src/scripts/dedupe-android-manifest.js" \
  "$RELEASE_DIRECTORY/platforms/android/app/src/main/AndroidManifest.xml"
# qa ships a debug APK; prod ships a signed release APK, signed with a keystore kept in the persistent
# /signing-keystore mount (not in $RELEASE_DIRECTORY, which is wiped and web-served). - Losing it
# breaks upgrades of installed prod APKs: back up data/signing-keystore.
if [ "$RELEASE_TYPE" = "prod" ]; then
  KEYSTORE_DIR="/signing-keystore"
  KEYSTORE_FILE="$KEYSTORE_DIR/tangerine-release.keystore"
  KEYSTORE_PASS_FILE="$KEYSTORE_DIR/keystore.pass"
  KEY_ALIAS="tangerine"
  mkdir -p "$KEYSTORE_DIR"
  if [ ! -f "$KEYSTORE_FILE" ]; then
    echo "RELEASE APK: no release keystore; generating a server-local one at $KEYSTORE_FILE"
    STORE_PASS="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)"
    printf '%s' "$STORE_PASS" > "$KEYSTORE_PASS_FILE"
    chmod 600 "$KEYSTORE_PASS_FILE"
    keytool -genkeypair -v -keystore "$KEYSTORE_FILE" -alias "$KEY_ALIAS" \
      -keyalg RSA -keysize 2048 -validity 10000 \
      -storepass "$STORE_PASS" -keypass "$STORE_PASS" \
      -dname "CN=Tangerine, OU=Tangerine, O=Tangerine, C=US"
    chmod 600 "$KEYSTORE_FILE"
  fi
  STORE_PASS="$(cat "$KEYSTORE_PASS_FILE")"
  # Cordova reads signing from build.json. It carries the store password, so keep it OFF the web-served
  # release tree: write it to a private temp file and delete it right after the build.
  BUILD_JSON="$(mktemp)"
  # Force packageType=apk in the buildConfig json: cordova-android 13 builds an AAB by default and
  # `cordova compile` does not forward the `--packageType=apk` flag.
  printf '{"android":{"release":{"keystore":"%s","storePassword":"%s","alias":"%s","password":"%s","packageType":"apk"}}}' \
    "$KEYSTORE_FILE" "$STORE_PASS" "$KEY_ALIAS" "$STORE_PASS" > "$BUILD_JSON"
  echo "RELEASE APK: running: cordova compile android --release --buildConfig=$BUILD_JSON --no-telemetry (packageType=apk set in build.json)"
  cordova compile android --release --buildConfig="$BUILD_JSON" --no-telemetry
  rm -f "$BUILD_JSON"
  APK_SRC="$RELEASE_DIRECTORY/platforms/android/app/build/outputs/apk/release/app-release.apk"
else
  echo "RELEASE APK: running: cordova compile android --no-telemetry"
  cordova compile android --no-telemetry
  APK_SRC="$RELEASE_DIRECTORY/platforms/android/app/build/outputs/apk/debug/app-debug.apk"
fi

# Copy the apk to the $RELEASE_DIRECTORY
cp "$APK_SRC" "$RELEASE_DIRECTORY/$GROUP.apk"

# Swap: the previous release is set aside only now that the new one is complete.
rm -rf "$LIVE_DIRECTORY.previous"
if [ -d "$LIVE_DIRECTORY" ]; then mv "$LIVE_DIRECTORY" "$LIVE_DIRECTORY.previous"; fi
mv "$RELEASE_DIRECTORY" "$LIVE_DIRECTORY"
rm -rf "$LIVE_DIRECTORY.previous"
RELEASE_DIRECTORY="$LIVE_DIRECTORY"

# Create Group's archive directory
mkdir -p "$ARCHIVE_DIRECTORY"
# Copy APK to group's archive directory
if [ "$T_ARCHIVE_APKS_TO_DISK" == true ]; then
  cp "$RELEASE_DIRECTORY/$GROUP.apk" "$ARCHIVE_DIRECTORY/$GROUP-$VERSION_TAG.apk"
  echo "{\"processing\":false,\"step\":\"APK ready\",\"filepath\":\"archive/$GROUP/$GROUP-$VERSION_TAG.apk\"}" > $STATUS_FILE
  echo "Released apk for $GROUP at $RELEASE_DIRECTORY/$GROUP-$VERSION_TAG.apk on $DATE with Build ID of $BUILD_ID and release type of $RELEASE_TYPE"
else
  echo "{\"processing\":false,\"step\":\"APK ready\",\"filepath\":\"$GROUP/$GROUP.apk\"}" > $STATUS_FILE
  echo "Released apk for $GROUP at $ARCHIVE_DIRECTORY on $DATE with Build ID of $BUILD_ID and release type of $RELEASE_TYPE"
fi

echo 
