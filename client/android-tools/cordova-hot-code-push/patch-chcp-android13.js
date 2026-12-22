#!/usr/bin/env node
/**
 * Make cordova-hot-code-push-plugin's OTA content actually SHOW on
 * cordova-android 10+ (we ship 13).
 *
 * THE PROBLEM
 * -----------
 * The abandoned nordnet plugin swaps to a downloaded release by calling
 *   webView.loadUrlIntoView("file://" + externalStorage/www/index.html)
 * cordova-android <= 9 served the app from file://, so that worked. cordova-android
 * 10+ serves everything through a WebViewAssetLoader bound to https://localhost,
 * mapped to the BUNDLED android_asset/www. A file:// load no longer changes the
 * served content (and would break the https origin: sync/CORS/storage). Result:
 * chcp downloads + advances its version counter, but the WebView keeps serving the
 * bundled bytes -> the form/app never updates over the air; only a reinstall works.
 *
 * THE FIX (the cordova-android 10+ supported mechanism)
 * -----------------------------------------------------
 * cordova-android's asset loader consults every plugin's getPathHandler() FIRST for
 * each request under "/" (see SystemWebViewClient: addPathHandler("/", ...)). So we
 * make the plugin implement getPathHandler() and serve files straight out of the
 * installed external-storage www folder when an update is installed; otherwise
 * return null so the bundled assets serve normally. Then a plain reload of
 * https://localhost/shell/index.html (done by the JS side after install, and by
 * cordova on cold start) serves the new content. The old file:// redirect is
 * neutered so it can't fight this or flip the origin to file://.
 *
 * This patch is applied at image-build time to EVERY copy of HotCodePushPlugin.java
 * under the given root (the plugins/ source AND any platforms/ copy), mirroring the
 * Dockerfile's existing *.gradle rewrite. It is idempotent (keyed on a marker).
 *
 * Usage:  node patch-chcp-android13.js /tangerine/client/builds/apk
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MARKER = 'CHCP_ANDROID13_PATHHANDLER';
const TARGET_NAME = 'HotCodePushPlugin.java';

const REQUIRED_IMPORTS = [
  'import android.webkit.WebResourceResponse;',
  'import androidx.webkit.WebViewAssetLoader;',
  'import org.apache.cordova.CordovaPluginPathHandler;',
  'import java.io.File;',
  'import java.io.FileInputStream;',
];

// The getPathHandler() override + a tiny MIME helper. Inserted verbatim into the
// class body. Relies on existing fields/imports in the plugin: `cordova`
// (CordovaPlugin), `pluginInternalPrefs`, and PluginFilesStructure.
const METHOD_BLOCK = `
    // ${MARKER}: serve OTA content on cordova-android 10+ via the asset loader's
    // plugin path-handler hook (replaces the broken file:// loadUrlIntoView).
    @Override
    public CordovaPluginPathHandler getPathHandler() {
        return new CordovaPluginPathHandler(new WebViewAssetLoader.PathHandler() {
            @Override
            public WebResourceResponse handle(String path) {
                try {
                    if (pluginInternalPrefs == null || !pluginInternalPrefs.isWwwFolderInstalled()) {
                        return null; // no OTA release installed yet -> serve bundled assets
                    }
                    String release = pluginInternalPrefs.getCurrentReleaseVersionName();
                    if (release == null || release.length() == 0) {
                        return null;
                    }
                    PluginFilesStructure fs = new PluginFilesStructure(cordova.getActivity(), release);
                    String wwwFolder = fs.getWwwFolder();
                    if (wwwFolder == null || wwwFolder.length() == 0) {
                        return null;
                    }
                    String rel = path;
                    if (rel.startsWith("/")) { rel = rel.substring(1); }
                    if (rel.length() == 0) { rel = "index.html"; }
                    File file = new File(wwwFolder, rel);
                    if (!file.exists() || file.isDirectory()) {
                        return null; // not in the OTA release -> let assets handle it
                    }
                    String mime = chcpGuessMimeType(rel);
                    String enc = (mime.startsWith("text/")
                        || mime.equals("application/javascript")
                        || mime.equals("application/json")
                        || mime.equals("image/svg+xml")) ? "UTF-8" : null;
                    return new WebResourceResponse(mime, enc, new FileInputStream(file));
                } catch (Exception e) {
                    android.util.Log.e("CHCP", "${MARKER} serve error", e);
                    return null;
                }
            }
        });
    }

    private String chcpGuessMimeType(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "application/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".ico")) return "image/x-icon";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".ttf")) return "font/ttf";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".map")) return "application/json";
        if (n.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }
`;

function findTargets(root, acc) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isDirectory()) {
      findTargets(full, acc);
    } else if (ent.isFile() && ent.name === TARGET_NAME) {
      acc.push(full);
    }
  }
  return acc;
}

function patchFile(file) {
  let src = fs.readFileSync(file, 'utf8');

  if (src.indexOf(MARKER) !== -1) {
    console.log('[patch-chcp] already patched: ' + file);
    return;
  }

  // 1) Ensure required imports (insert right after the package statement).
  const pkgMatch = src.match(/^package[^\n]*\n/m);
  if (!pkgMatch) {
    console.log('[patch-chcp] WARN no package line, skipping: ' + file);
    return;
  }
  const missing = REQUIRED_IMPORTS.filter((imp) => src.indexOf(imp) === -1);
  if (missing.length) {
    const insertAt = pkgMatch.index + pkgMatch[0].length;
    src = src.slice(0, insertAt) + missing.join('\n') + '\n' + src.slice(insertAt);
  }

  // 2) Insert the method block immediately before redirectToLocalStorageIndexPage().
  const anchor = 'private void redirectToLocalStorageIndexPage()';
  const anchorIdx = src.indexOf(anchor);
  if (anchorIdx === -1) {
    console.log('[patch-chcp] WARN anchor not found, skipping: ' + file);
    return;
  }
  // Back up to the start of that method's leading whitespace/line.
  let lineStart = src.lastIndexOf('\n', anchorIdx) + 1;
  src = src.slice(0, lineStart) + METHOD_BLOCK + '\n' + src.slice(lineStart);

  // 3) Neuter the file:// redirect so it can't fight the path handler or flip the
  //    origin to file://. Content is now served via getPathHandler(); the reload is
  //    handled by the JS side after install and by cordova on cold start.
  const fileLoad = 'webView.loadUrlIntoView(FILE_PREFIX + external, false);';
  if (src.indexOf(fileLoad) !== -1) {
    src = src.replace(
      fileLoad,
      '/* ' + MARKER + ': file:// load disabled; OTA content is served via getPathHandler(). */'
    );
  } else {
    console.log('[patch-chcp] WARN file:// load line not found in: ' + file);
  }

  fs.writeFileSync(file, src);
  console.log('[patch-chcp] patched: ' + file);
}

const root = process.argv[2] || process.cwd();
const targets = findTargets(root, []);
if (!targets.length) {
  console.log('[patch-chcp] no ' + TARGET_NAME + ' found under ' + root + ' (nothing to do)');
} else {
  targets.forEach(patchFile);
}
