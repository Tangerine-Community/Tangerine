/**
 * Jest never talks to CouchDB, but several modules construct a PouchDB at IMPORT time, and
 * `db-defaults.js` passes `prefix: process.env.T_COUCHDB_ENDPOINT` straight through. Unset, that prefix
 * stringifies into the path, so merely requiring one of those modules created a literal `server/undefined/`
 * LevelDB directory in the repo on every run. Pointing it at the OS temp directory keeps the artifact out
 * of the working tree; production always sets the real endpoint, so this changes nothing there.
 */
const os = require('os')
const path = require('path')

process.env.T_COUCHDB_ENDPOINT = process.env.T_COUCHDB_ENDPOINT
  || path.join(os.tmpdir(), 'tangerine-jest-pouch') + path.sep
