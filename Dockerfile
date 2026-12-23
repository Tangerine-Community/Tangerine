# check=skip=SecretsUsedInArgOrEnv
# Tangerine — single self-contained image (toolchain + apps).
# (SecretsUsedInArgOrEnv is skipped: the *_PASSWORD/*_PASS ENV defaults below are
#  placeholder dev defaults, always overridden at runtime by start.sh via -e.)
#
# The separate docker-tangerine-base-image has been folded in here. The toolchain
# matrix required by Angular 20 + NestJS 11 (Node >= 20) AND a Cordova stack that
# runs on modern Node:
#   Node 24 (bookworm) · Temurin JDK 17 · Cordova CLI 12 · cordova-android 13
#   · Android SDK platform 34 / build-tools 34.0.0 · Gradle 8.7
#
# NOTE: the Cordova PLUGIN section below is the part most likely to need
# iteration — several plugins were pinned to 2019–2020 builds and have not been
# verified against cordova-android 13 / Android Gradle Plugin 8. Each risky one
# is flagged inline. The toolchain + cordova steps are placed FIRST so they stay
# in cached layers across app code changes.
FROM node:24-bookworm

# Same as "export TERM=dumb"; prevents "Could not open terminal for stdout: $TERM not set"
ENV TERM=linux
ENV DEBIAN_FRONTEND=noninteractive
RUN echo 'debconf debconf/frontend select Noninteractive' | debconf-set-selections

# --- Base OS packages -------------------------------------------------------
RUN apt-get update && apt-get -y install \
    software-properties-common \
    bzip2 unzip zip \
    openssh-client \
    curl wget vim nano \
    git git-core \
    apt-transport-https gnupg

RUN git config --global url."https://".insteadOf git://

# --- Temurin JDK 17 (required by cordova-android 13) ------------------------
RUN wget -qO - https://packages.adoptium.net/artifactory/api/gpg/key/public \
      | gpg --dearmor -o /usr/share/keyrings/adoptium.gpg
RUN echo "deb [signed-by=/usr/share/keyrings/adoptium.gpg] https://packages.adoptium.net/artifactory/deb bookworm main" \
      > /etc/apt/sources.list.d/adoptium.list
RUN apt-get update && apt-get -y install temurin-17-jdk
ENV JAVA_HOME=/usr/lib/jvm/temurin-17-jdk-amd64

# --- Android SDK ------------------------------------------------------------
ENV ANDROID_HOME=/opt/android-sdk
ENV ANDROID_SDK_ROOT=$ANDROID_HOME
# Recent command-line tools must live under cmdline-tools/latest/ for sdkmanager.
ENV CMDLINE_TOOLS_URL=https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
ENV API_LEVEL=34 \
    ANDROID_BUILD_TOOLS_VERSION=34.0.0

ENV PATH=${PATH}:${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools

RUN mkdir -p "$ANDROID_HOME/cmdline-tools" /root/.android \
    && cd /tmp \
    && curl -o tools.zip "$CMDLINE_TOOLS_URL" \
    && unzip -q tools.zip \
    && mv cmdline-tools "$ANDROID_HOME/cmdline-tools/latest" \
    && rm tools.zip \
    && touch /root/.android/repositories.cfg

RUN yes | sdkmanager --licenses
RUN sdkmanager "platform-tools" \
               "platforms;android-${API_LEVEL}" \
               "build-tools;${ANDROID_BUILD_TOOLS_VERSION}" \
               "extras;android;m2repository" "extras;google;m2repository"

# --- Gradle 8.7 (cordova-android 13 toolchain) ------------------------------
ENV GRADLE_VERSION=8.7
RUN wget -q "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" -O /tmp/gradle.zip \
    && unzip -q /tmp/gradle.zip -d /opt \
    && mv "/opt/gradle-${GRADLE_VERSION}" /opt/gradle \
    && rm /tmp/gradle.zip \
    && mkdir -p /root/.gradle
ENV GRADLE_HOME=/opt/gradle
ENV PATH="${PATH}:${GRADLE_HOME}/bin"
ENV JAVA_OPTS="-Xms512m -Xmx2048m"

# --- Cordova ----------------------------------------------------------------
RUN npm install -g cordova@12.0.0
# Pin cordova-android to the published 13.0.0 package (see platform add below).
# NOTE: do NOT clone cordova-android and add it by local path — adding a git
# checkout by path makes npm run the package's `prepare` lifecycle (a pre-publish
# build) which fails in a bare checkout (exit 127). The published npm package
# ships prebuilt and is equally version-locked.
ENV CORDOVA_ANDROID_VERSION=13.0.0

# --- Build the Tangerine APK scaffold + plugins -----------------------------
RUN mkdir -p /tangerine/client/builds/apk
ADD cordova /tangerine/client/builds/apk/
WORKDIR /tangerine/client/builds/apk

RUN cordova platform add android@$CORDOVA_ANDROID_VERSION && sleep 5

# cordova-plugin-whitelist: REMOVED — deprecated; navigation/intent/CSP allow-listing
#   is handled in config.xml and cordova-android core since v6.
# cordova-plugin-androidx / cordova-plugin-androidx-adapter: REMOVED — AndroidX is
#   native in cordova-android >= 9, so the migration shims are no longer needed.

RUN cordova plugin add cordova-plugin-geolocation@5.0.0 --save && sleep 5
RUN cordova plugin add cordova-plugin-camera@7.0.0 --save && sleep 5
RUN cordova plugin add cordova-plugin-file@8.1.3 --save && sleep 5
RUN cordova plugin add cordova-plugin-android-permissions@1.1.5 --save && sleep 5
RUN cordova plugin add cordova-plugin-x-socialsharing@6.0.4 --save && sleep 5
RUN cordova plugin add cordova-sms-plugin --save && sleep 5

# --- RISKY PLUGINS (verify against cordova-android 13 / AGP 8) ---------------
# cordova-hot-code-push-plugin: powers OTA updates; upstream (nordnet) is abandoned
#   (last release ~2019). High chance it fails to compile on AGP 8 — may need a
#   maintained fork or a patch. OTA HCP is core, so this one matters.
RUN cordova plugin add cordova-hot-code-push-plugin --save && sleep 5
# Encrypted local DB (SQLCipher). Was pinned to an "unstable" 2020 build; very
# likely incompatible with AGP 8 and may need replacing.
RUN cordova plugin add github:brodybits/cordova-plugin-sqlcipher-crypto-batch-connection-manager-core-pro-free#unstable-build-2020-07-15-01 --save && sleep 5
RUN cordova plugin add cordova-sqlite-storage-file --save && sleep 5
# Google Nearby Connections — niche/old, verify build.
RUN cordova plugin add cordova-plugin-nearby-connections@0.6.1 --save && sleep 5
# ML Kit text recognition — old, verify build.
RUN cordova plugin add cordova-plugin-ml-text --save && sleep 5
# Migration gate: lets a newer Tangerine app ask this one for its data (signed slip, native).
ADD client/android-tools/cordova-plugin-tangerine-migration /tangerine/client/android-tools/cordova-plugin-tangerine-migration
RUN cordova plugin add /tangerine/client/android-tools/cordova-plugin-tangerine-migration --save && sleep 5

# --- Legacy Gradle config rewrite (Gradle 8 / AGP 8) ------------------------
# Several abandoned plugins ship Gradle framework files that use dependency
# configurations removed in Gradle 7 (`compile`, `testCompile`, `provided`).
# cordova-hot-code-push-plugin (tangerine-chcp.gradle) is the first offender:
#   "Could not find method compile() for arguments [jackson-core:2.4.4]".
# gradleReference framework files are copied into platforms/ at plugin-INSTALL
# time and are NOT refreshed on prepare, so we must rewrite both the plugin source
# AND the already-copied platform files. The substitutions are ANCHORED to the
# start of a line (optional leading whitespace) so they only touch dependency
# DECLARATIONS — never Groovy method calls like `Pattern.compile("...")` (which
# is preceded by `.`) or `compileSdkVersion`/`compileOnly`.
RUN find /tangerine/client/builds/apk/plugins /tangerine/client/builds/apk/platforms -name '*.gradle' -print0 | xargs -0 -r sed -i -E \
    -e 's/^([[:space:]]*)compile([[:space:](])/\1implementation\2/' \
    -e 's/^([[:space:]]*)testCompile([[:space:](])/\1testImplementation\2/' \
    -e 's/^([[:space:]]*)provided([[:space:](])/\1compileOnly\2/' \
    -e 's/^([[:space:]]*)debugCompile([[:space:](])/\1debugImplementation\2/' \
    -e 's/^([[:space:]]*)releaseCompile([[:space:](])/\1releaseImplementation\2/'

# --- chcp OTA serving fix for cordova-android 10+ (we ship 13) ---------------
# The abandoned chcp plugin swaps releases via a file:// loadUrlIntoView, which no
# longer changes the served content under cordova-android's https://localhost asset
# loader (it kept serving the bundled android_asset www -> OTA updates never showed;
# only a reinstall worked). Patch the plugin to implement getPathHandler() and serve
# the installed external-storage www through the asset loader's plugin path-handler
# hook instead. Like the *.gradle rewrite above, plugin Java is copied into
# platforms/ at INSTALL time and re-copied from plugins/ on every platform add, so we
# patch BOTH copies (the script walks the tree). Idempotent.
ADD client/android-tools/cordova-hot-code-push/patch-chcp-android13.js /tangerine/patch-chcp-android13.js
RUN node /tangerine/patch-chcp-android13.js /tangerine/client/builds/apk

# --- Build: prepare -> dedupe manifest -> compile ---------------------------
# Several abandoned plugins declare the same <uses-permission> (e.g.
# WRITE_EXTERNAL_STORAGE) with differing attributes, which AGP 8's manifest
# merger rejects. We can't fix that with tools:node="replace" (all entries land
# in the same main manifest), so we split `cordova build` into prepare + compile
# and collapse the duplicate permissions in between. The same dance runs at
# runtime in release-apk.sh. The dedupe script is copied in early because the
# full server tree isn't ADDed until later in this Dockerfile.
ADD server/src/scripts/dedupe-android-manifest.js /tangerine/server/src/scripts/dedupe-android-manifest.js
RUN cordova prepare android \
    && node /tangerine/server/src/scripts/dedupe-android-manifest.js \
         /tangerine/client/builds/apk/platforms/android/app/src/main/AndroidManifest.xml \
    && cordova compile android

WORKDIR /tangerine/client

#
# ============================== Application ================================
#

# Install global node dependencies.
# 'uuid' provides a CLI used by release scripts. (couchdb-wedge was removed: the
# only function used, PreWarmViews, is now vendored in server/src/scripts/lib.)
RUN npm install -g uuid

# Install helpful JSON utility + mysql integration dependencies.
RUN apt-get update && apt-get install -y jq default-mysql-server

# T_USER1 is the username of the first user you will log in as. It is also the super user that has all permissions.
ENV T_USER1=user1
ENV T_USER1_PASSWORD=password
# T_ADMIN is the admin user for your database. Make sure to change this so the outside world does not have access.
ENV T_ADMIN=admin
ENV T_PASS=password
# T_HOST_NAME is the URL without protocol (like http://) you will be accessing your Tangerine server at.
ENV T_HOST_NAME=127.0.0.1
# If you have set up SSL on your server, you must change this to "https".
ENV T_PROTOCOL=http
# Set to "development" for live code reload of editor and client.
ENV T_RUN_MODE=production

# NOTE: all app installs use --ignore-scripts. Several transitive/git deps
# (phantomjs, tangy-form web components, pouchdb forks) have broken or
# unnecessary install scripts; running them breaks the build.
#
# NOTE: each app is installed with `npm ci` (not `npm install`) against its
# committed package-lock.json. This reproduces EXACTLY the dependency tree that
# was audited to 0 vulnerabilities locally — `npm install` would re-resolve and
# could silently float transitive deps to versions we never verified. The
# package-lock.json MUST be copied in alongside package.json for `npm ci` to work.

# Install online-survey-app.
ADD online-survey-app/package.json /tangerine/online-survey-app/package.json
ADD online-survey-app/package-lock.json /tangerine/online-survey-app/package-lock.json
RUN cd /tangerine/online-survey-app/ && \
    npm ci --ignore-scripts

# Install server. The shims/ folder must be present before install because
# package.json references it via file: entries (lodash.pick, domutils).
ADD ./server/package.json /tangerine/server/package.json
ADD ./server/package-lock.json /tangerine/server/package-lock.json
ADD ./server/shims /tangerine/server/shims
RUN cd /tangerine/server && \
    npm ci --ignore-scripts

# Install editor.
ADD ./editor/package.json /tangerine/editor/package.json
ADD ./editor/package-lock.json /tangerine/editor/package-lock.json
RUN cd /tangerine/editor && \
    npm ci --ignore-scripts

# difflib (CoffeeScript-compiled, pulled in by json-diff -> issue.component.ts) does
# `SequenceMatcher.name = '...'` / `Differ.name = '...'`. Assigning to a function's
# read-only `.name` throws "Cannot assign to read only property 'name'" under strict
# ESM (Angular 17+ esbuild), crashing the editor at bootstrap. The names are already
# set by the function declarations, so strip these redundant assignments.
RUN find /tangerine/editor/node_modules/difflib -name '*.js' \
      -exec sed -i -E "/^[[:space:]]*[A-Za-z_]+\.name = '[A-Za-z_]+';[[:space:]]*$/d" {} +

# Install client. The shims/ folder must be present before install because
# package.json references it via a file: dependency + override (uuid, lodash.pick).
ADD client/package.json /tangerine/client/package.json
ADD client/package-lock.json /tangerine/client/package-lock.json
ADD client/shims /tangerine/client/shims
RUN cd /tangerine/client/ && \
    npm ci --ignore-scripts

# Install PWA tools.
ADD client/pwa-tools/service-worker-generator/package.json /tangerine/client/pwa-tools/service-worker-generator/package.json
ADD client/pwa-tools/service-worker-generator/workbox-cli-config.js /tangerine/client/pwa-tools/service-worker-generator/workbox-cli-config.js
RUN cd /tangerine/client/pwa-tools/service-worker-generator && \
    npm install
ADD client/pwa-tools/updater-app/package.json /tangerine/client/pwa-tools/updater-app/package.json
ADD client/pwa-tools/updater-app/bower.json /tangerine/client/pwa-tools/updater-app/bower.json
RUN cd /tangerine/client/pwa-tools/updater-app && \
    npm install && \
    ./node_modules/.bin/bower install --allow-root

# Build online-survey-app.
ADD online-survey-app /tangerine/online-survey-app/
RUN cd /tangerine/online-survey-app && \
    ./node_modules/.bin/ng build --base-href "./"

# build client.
# shared/ (the repo-root shared/roster module) must be present BEFORE the client
# build: teach-api.service.ts imports ../../../../../shared/roster/{placement-fold,
# conflict-sweep}. The final `ADD ./ /tangerine` is too late — it lands after this
# build step, so without this the client ng build fails with "Could not resolve".
ADD shared /tangerine/shared
ADD client /tangerine/client
RUN cd /tangerine/client && \
    ./node_modules/.bin/ng build --base-href "./"

# Build editor.
ADD editor /tangerine/editor
# The couchdb-conflict-manager is a vendored sub-app (polyfills.ts imports its src/).
# It needs no node_modules of its own: `couchdb-conflict-manager` is also a regular
# editor dependency, so npm ci above hoists its deps (pouchdb, uuid) into
# /tangerine/editor/node_modules, which is where esbuild resolves them from.
RUN cd /tangerine/editor && ./node_modules/.bin/ng build --base-href "./"
# NOTE: the `workbox generate:sw` step was removed. Its config
# (editor/workbox-cli-config.js) was deleted back in 2018, and the editor has NO
# service-worker registration anywhere (no navigator.serviceWorker.register in any
# .ts/.html, none in index.html), so the generated sw.js was never loaded — dead
# weight. workbox-cli 7 also renamed the command to `generateSW`. If offline
# editor support is ever wanted, add a modern workbox-config.js (globDirectory
# dist/tangerine-editor) + register the SW in the app, then reinstate a build step.

# Build PWA tools.
RUN cd /tangerine/client/pwa-tools/updater-app && \
    npm run build && \
    cp logo.svg build/default/

# Package release sources for APK and PWA.
RUN cd /tangerine/client && \
    cp -r dist/tangerine-client builds/apk/www/shell && \
    cp -r pwa-tools/updater-app/build/default builds/pwa && \
    mkdir builds/pwa/release-uuid && \
    cp -r dist/tangerine-client builds/pwa/release-uuid/app

# NOTE (Angular 20 / cordova-android 13): the old Angular-8 hack that rewrote
#   type="module" -> type="text/javascript" has been REMOVED. It is now harmful:
#   Angular 20's esbuild output is real ES modules (main.js/polyfills.js contain
#   import/export + dynamic import()), which a classic script cannot parse — the
#   webview would fail with a syntax error and a blank app. The original hack
#   existed because Angular 8 served the APK over file:// (where module scripts
#   hit "Cross origin requests are only supported for HTTP"). cordova-android 13
#   serves content over the https://localhost scheme (WebViewAssetLoader), which
#   fully supports ES module scripts, so the bundles load as-is.
#   If a future APK shows a blank screen, re-check the cordova content scheme
#   (must be https/localhost, NOT file://) rather than rewriting the script tags.

# Add the rest of server.
ADD server /tangerine/server

# Link up global commands.
RUN cd /tangerine/server && \
    npm link

#
# Wrap up
#

ADD ./ /tangerine

# Strip carriage returns from shebang scripts. The repo is often checked out on
# Windows (CRLF), which turns "#!/usr/bin/env node" into "#!/usr/bin/env node\r"
# inside the Linux container -> "/usr/bin/env: 'node\r': No such file or directory"
# when scripts are spawned (reporting-worker, release-apk.sh, the bin/* scripts).
# This MUST run after the final `ADD ./ /tangerine` above, which re-copies the
# whole (CRLF) working tree and would otherwise undo an earlier fix.
RUN find /tangerine/server/src/scripts -type f \( -name '*.sh' -o -name '*.js' \) \
      -exec sed -i 's/\r$//' {} +

RUN mkdir /csv
RUN mkdir /groups
RUN echo {} > /paid-worker-state.json

EXPOSE 80
ENTRYPOINT ["sh", "-c", "cd /tangerine/server/ && npm start"]

## Used for testing...
#CMD ["/bin/bash"]
