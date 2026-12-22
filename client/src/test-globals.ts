// Globals the page normally provides, loaded as a test polyfill before any spec runs.
// PouchDB reaches `immediate`, which reads the Node `global`; the karma builder does not shim it
// (symptom: "Executed 0 of 0" with a ReferenceError in afterAll).
window['global'] = window
// Same story one dependency deeper: `lie` (via transform-pouch / crypto-pouch) reads
// `process.browser` and `process.nextTick` at module scope.
const globals = window as any
globals.process = globals.process || {
  browser: true,
  env: {},
  nextTick: (fn, ...args) => setTimeout(() => fn(...args), 0)
}

// `db.factory.ts` registers these at module scope from index.html script-tag globals, so importing it throws
// before a spec runs. Stubs only; `plugin` must be a function (PouchDB.plugin() rejects an empty object).
globals.PouchReplicationStream = globals.PouchReplicationStream || {
  plugin: function () { },
  // And an adapter must expose `valid()` — PouchDB.adapter() calls it during registration.
  adapters: { writableStream: { valid: () => false, use_prefix: false } }
}
globals.PouchDBLoad = globals.PouchDBLoad || { load: () => Promise.resolve() }

// `polyfills.ts` sets the translation function the page uses; tests get one that returns its text.
globals.t = globals.t || ((text: string) => text)

// bcrypt arrives at runtime as a vendored global, not an import, so nothing in a unit test can
// resolve it. The stub is deliberately trivial: no spec here asserts anything about hashing.
window['dcodeIO'] = {
  bcrypt: {
    genSaltSync: function (x) { return 'foo' },
    genHashSync: function (x, y) { return 'foo' },
    hashSync: function (x, y) { return 'foo' },
    compareSync: function (x, y) { return true }
  }
}
