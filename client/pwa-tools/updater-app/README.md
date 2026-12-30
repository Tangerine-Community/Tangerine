# PWA start page

The page a PWA opens first. It installs the served release, updates to a newer one, or opens the release on the device.

It is plain HTML and JavaScript: no packages and no build step. The Dockerfile copies `index.html`, `app-updater.js`, `manifest.json`, `logo.svg` and `assets` to `client/builds/pwa`.

Tests: `cd server && npx jest src/scripts/pwa-updater.spec.js`
