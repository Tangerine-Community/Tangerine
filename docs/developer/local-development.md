# Local development

This page takes you from a clean checkout to a running development server with a test group and a PWA on a device or browser. Development runs in Docker. The scripts `develop.sh` and `editor-develop.sh` build the image, start CouchDB and start Tangerine with your source folders mounted, so edits show up without rebuilding the image.

## Prerequisites

- Docker.
- A checkout of the repository on the branch you work on.
- A host name. A PWA needs a domain name, not an IP address, and https for most device features. Use a tunnel such as ngrok, or a local name that resolves to your machine. If you use neither, set `T_HOST_NAME` to `127.0.0.1`, never `localhost`.

## Configure

Copy the defaults and edit the copy. `develop.sh` stops if `config.sh` is missing.

```bash
cp config.defaults.sh config.sh
```

Change these settings in `config.sh`.

| Setting | Development value |
|---|---|
| `T_HOST_NAME` | The domain the app is served on. Sync and PWAs depend on it. |
| `T_PROTOCOL` | `http`, or `https` behind a tunnel or proxy. |
| `T_USER1`, `T_USER1_PASSWORD` | The administrator login. Change the password. |
| `T_COUCHDB_USER_ADMIN_NAME`, `T_COUCHDB_USER_ADMIN_PASS` | The database login. Change the password. |
| `T_MODULES` | The instance-wide modules, for example `"['csv']"`. See [Building a module](modules.md). |

Passwords are read when the container is first created. Changing them later can break uploads and reports, so start a new data folder if you change them. `T_NGROK_AUTH_TOKEN` and `T_NGROK_SUBDOMAIN` start ngrok inside the container.

## Start

```bash
./develop.sh
```

The script creates the `data/` folders, starts a CouchDB container, builds the image `tangerine/tangerine:local` and starts the Tangerine container with `entrypoint-development.sh`. That entrypoint starts three things:

- The server with `nodemon` and the Node inspector on port 9229. See [Debugging](debugging-reporting.md).
- The client with `ng build --watch`, writing to `client/dev`.
- The editor.

These folders are mounted from your checkout: `server/src`, `client/src`, `editor/src`, `online-survey-app/src`, `translations`, `content-sets`, `upgrades`, `tangy-form` and `tangy-form-editor`.

The app is at `http://<T_HOST_NAME>/`. Log in with `T_USER1`.

`./editor-develop.sh` is a variant that mounts only `server/src` and `editor/src`. Use it for editor and server work when you do not need to change the client.

Open a shell in the container:

```bash
docker exec -it tangerine bash
```

## Create a test group

Content from a real project may have missing forms that cause bugs unrelated to the one you are fixing. Start from the `default` content set instead.

```bash
docker exec tangerine create-group "Test group" default
```

The command prints the group document. Its `_id` is the group id, for example `group-1a2b...`. See [Content sets](content-sets.md) for what the command does and how to use your own set.

If you add `--help` to the command it prints the usage.

## Release a PWA to test on a device

1. Open the new group in the editor.
2. Release a test PWA from the group's release screen. See [Deployment](../data-collector/deployment.md). Copy the URL it shows. It is built from `T_HOST_NAME`.
3. Open that URL in a browser profile you use only for testing and register a user. See [Registration and login](../data-collector/registration.md).

If the device cannot sync, check `data/groups/<groupId>/client/app-config.json`. Its `serverUrl` must be `<T_PROTOCOL>://<T_HOST_NAME>/`. Also check `T_HOST_NAME` in `config.sh`.

## Generate test data

```bash
docker exec tangerine generate-uploads 500 <groupId> 2000 100
```

This generates 500 sets of records in batches of 100, posted every 2000 ms. See [Load testing](load-testing.md) for details.

## Work on the client against a content set

To run the client alone against content from a content set, from `client/`:

```bash
npm install
rm -rf src/assets
cp -r ../content-sets/default/client src/assets
cp src/assets/app-config.defaults.json src/assets/app-config.json
cp ../translations/translation* src/assets/
npm start
```

## Refresh built code inside the container

`ng build --watch` writes the client to `client/dev`. A release copies the client from `builds/`, not from `dev`. To make an APK or PWA release use your latest code, copy it. Run this inside the container shell:

```bash
cd /tangerine/client && \
rm -rf builds/apk/www/shell && \
rm -rf builds/pwa/release-uuid/app && \
cp -r dev builds/apk/www/shell && \
(cd pwa-tools/updater-app && cp -r index.html app-updater.js manifest.json logo.svg assets ../../builds/pwa/) && \
cp -r dev builds/pwa/release-uuid/app
```

Then release from the editor. For the build chain see [How Tangerine code is generated](how-tangerine-is-built.md).

## Install an APK on a device

```bash
adb devices
adb install <path to the APK>
adb uninstall org.rti.tangerine
```

Built APKs are under `data/client/releases/`.

## Run the tests

See [Testing](../TESTING.md).
