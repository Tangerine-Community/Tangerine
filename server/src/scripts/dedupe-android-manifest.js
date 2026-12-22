#!/usr/bin/env node
/*
 * dedupe-android-manifest.js <path-to-AndroidManifest.xml>
 *
 * AGP 8's manifest merger fails when the same <uses-permission> is declared more
 * than once in the main manifest with differing attributes (e.g. one plugin adds
 * android:maxSdkVersion and another declares the permission plain). Several of the
 * abandoned Cordova plugins in this project do exactly that
 * (WRITE_EXTERNAL_STORAGE, and potentially others).
 *
 * Cordova munges every plugin's <uses-permission> into the SAME
 * app/src/main/AndroidManifest.xml, so tools:node="replace" can't help (that only
 * works across separate manifests in the Gradle merge). Instead we collapse the
 * duplicates here, AFTER `cordova prepare` regenerates the manifest and BEFORE
 * `cordova compile`. For each permission name we keep a single declaration,
 * preferring the variant that carries android:maxSdkVersion (the scoped-storage
 * friendly one) and otherwise the first occurrence.
 *
 * Run as: cordova prepare android && node dedupe-android-manifest.js <manifest> && cordova compile android
 */
'use strict';

const fs = require('fs');

const file = process.argv[2];
if (!file) {
  console.error('usage: dedupe-android-manifest.js <AndroidManifest.xml>');
  process.exit(1);
}

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

// Map permission name -> list of line indices declaring it.
const byName = new Map();
lines.forEach((line, i) => {
  const m = line.match(/<uses-permission\b[^>]*android:name="([^"]+)"/);
  if (m) {
    const name = m[1];
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(i);
  }
});

const remove = new Set();
for (const [, idxs] of byName) {
  if (idxs.length <= 1) continue;
  let keep = idxs.find((i) => /maxSdkVersion/.test(lines[i]));
  if (keep === undefined) keep = idxs[0];
  for (const i of idxs) if (i !== keep) remove.add(i);
}

if (remove.size) {
  const out = lines.filter((_, i) => !remove.has(i)).join('\n');
  fs.writeFileSync(file, out);
  console.log(`dedupe-android-manifest: removed ${remove.size} duplicate <uses-permission> line(s) from ${file}`);
} else {
  console.log(`dedupe-android-manifest: no duplicate <uses-permission> found in ${file}`);
}
