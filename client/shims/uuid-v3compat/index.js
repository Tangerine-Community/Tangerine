// Drop-in, dependency-free uuid replacement used across the client to dodge the
// vulnerable uuid@3.2.1/8.3.2 transitives (GHSA-w5hq-g745-h8pq) while remaining
// compatible with BOTH consumption styles in the tree:
//   import { v4 } from 'uuid'; v4()              // app code, sockjs, istanbul
//   import uuid from 'uuid'; uuid.v4()           // pouchdb-utils default import
// The patched uuid@11 dropped the default export, which is why pouchdb-utils
// could not be moved to it. Randomness comes from the Web Crypto / Node CSPRNG.
// Only v4 is actually used anywhere in this app; v1 is aliased to v4 and the
// remaining helpers are provided for API completeness.

'use strict';

function getRandomBytes(n) {
  // Web Crypto is available in all supported browsers, the Cordova webview, and
  // Node 18+ (this project runs on Node 24), so no Node `crypto` fallback is
  // needed — and avoiding `require('crypto')` keeps the browser bundle clean.
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

const byteToHex = [];
for (let i = 0; i < 256; i++) byteToHex.push((i + 0x100).toString(16).slice(1));

function v4() {
  const r = getRandomBytes(16);
  r[6] = (r[6] & 0x0f) | 0x40; // version 4
  r[8] = (r[8] & 0x3f) | 0x80; // variant 10
  return (
    byteToHex[r[0]] + byteToHex[r[1]] + byteToHex[r[2]] + byteToHex[r[3]] + '-' +
    byteToHex[r[4]] + byteToHex[r[5]] + '-' +
    byteToHex[r[6]] + byteToHex[r[7]] + '-' +
    byteToHex[r[8]] + byteToHex[r[9]] + '-' +
    byteToHex[r[10]] + byteToHex[r[11]] + byteToHex[r[12]] + byteToHex[r[13]] + byteToHex[r[14]] + byteToHex[r[15]]
  );
}

const UUID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-7][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000)$/i;
function validate(value) { return typeof value === 'string' && UUID_RE.test(value); }
function version(value) { if (!validate(value)) throw new TypeError('Invalid UUID'); return parseInt(value.slice(14, 15), 16); }
const NIL = '00000000-0000-0000-0000-000000000000';

// uuid@3.x callable-default shape (default export is a function with .v1/.v4),
// plus uuid@7+ named exports. Both interop styles resolve through module.exports.
module.exports = v4;
module.exports.v1 = v4;
module.exports.v3 = v4;
module.exports.v4 = v4;
module.exports.v5 = v4;
module.exports.v6 = v4;
module.exports.v7 = v4;
module.exports.NIL = NIL;
module.exports.validate = validate;
module.exports.version = version;
module.exports.default = module.exports;
