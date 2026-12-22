# Testing

Three separate test runners, one per half of the codebase. There is no root-level test command; each
runner has to be started from its own directory.

| Suite | Runner | Where to run it | Command | Size (2026-11-16) | Full run |
|---|---|---|---|---|---|
| Server | Jest (+ ts-jest) | `server/` | `npx jest` | ~5,500 tests, 358 suites | ~2 min |
| Client PWA | Karma + ChromeHeadless | `client/` | `npx ng test --watch=false --browsers=ChromeHeadless` | 788 tests | ~1 min |
| Editor | Karma + ChromeHeadless | `editor/` | `npx ng test --watch=false --browsers=ChromeHeadless` | 263 tests | ~1 min |

"All tests" means all three. A release candidate needs all three green, not only the suite the change
touched.

`npm test` works in all three directories and runs the same thing, except that the Angular ones default
to watch mode with a real browser — pass the flags above in a headless or CI context.


Karma prints a lot before it prints the result; pipe the run to a log and read the tail rather than
scrolling it.

## Server tests (Jest)

Everything security- and route-related lives here, and this is the suite to extend by default: it is
fast (a single spec runs in seconds), it can mount a real Express route, and it can read source text off
disk.

- Specs sit next to the code they cover, as `<thing>.spec.js`, under `server/src/`.
- A spec may require the client's **pure** TypeScript. `ts-jest` is configured, and Jest's `rootDir`
  restricts test *discovery*, not imports. Anything that pulls in an Angular decorator or the DOM does
  not belong here.

### Where server specs live

Spec files per area under `server/src/` (2026-11-16):

| Area | Spec files | What they cover |
|---|---|---|
| `routes/` | 78 | Express routes over `supertest`: CSV, uploads, sync proxy, device credentials, group admin |
| `security/` | 59 | Audit findings and structural rules (policy conformance, group-route guard, CSP, replicated-branch guard) |
| `modules/roster/` | 48 | Roster import, period close, roster guard, and the editor UI's pure logic (`ui-src/editor/**`) |
| `src/` root | 38 | Auth cookie, membership claim, cross-group access, device credential, group database creation |
| `modules/sync/`, `shared/`, `access-user-ids/` | 31 | Improved sync (SP1): session gate, pull scope, `accessUserIds` reconcilers |
| `util/`, `middleware/`, `api-keys/`, `core/` | 30 | Shared helpers (`couch-docs.js`, `safe-names.js`), credential middleware, outbound keys |
| `modules/form-sharing/`, `modules/integration/` | 27 | Form Library and integration digests |
| `scripts/`, `upgrade/` | 21 | Maintenance scripts and the `vX.Y.Z.js` upgrade runner |
| Everything else | 26 | mysql exports, class module, reporting, the module registry |

`shared/` holds the specs for `/shared/sync`, which the client imports too.

### Kinds of server spec

1. **Unit** — a pure function with no I/O. Nothing special.
2. **Functional / route** — mount the real route with its real gates over `supertest`, and fake only
   the PouchDB or axios boundary. This is the closest honest substitute for curl that runs in CI, and
   it is how the last several security defects were found. Copy the harness from
   `server/src/routes/csv-templates.spec.js` or `server/src/security/policy-conformance.spec.js`.
   Authenticate with `.set('Authorization', token)` from `createLoginJWT` — not with a cookie.
3. **Structural** — a spec that reads source text with `fs` and asserts a rule about the codebase (for
   example: every route carrying a group parameter binds a group-scoped policy). See
   `server/src/security/policy-conformance.spec.js` and `server/src/security/group-route-guard.spec.js`.
4. **ES-module UI logic** — Jest here does not transform ES modules, so module UI code (lit-element) is
   read as text, its `import`/`export` lines are stripped, and the function under test is evaluated
   with stand-ins. See `server/src/modules/roster/ui-src/editor/lib/api.spec.js` and
   `server/src/modules/roster/ui-src/editor/components/teachers-tab.setters.spec.js`.

### Writing a route spec

Order the assertions this way, because it is the order that catches real defects:

1. **The admit case first.** A control that crashes passes every refusal test ever written; that is how
   findings 36, 37, 40 and 46 all survived. Assert that a legitimate caller gets through and gets the
   right body.
2. Refusals: no credential, an empty credential, a wrong credential.
3. **Cross-group**: a credential that is valid for *another* group must be refused.
4. Shape validation: a bad id, a bad body, a missing revision.

Then prove the new test actually bites: confirm `git diff --quiet -- <handler>`, break the guard in the
handler (one `sed -i`), re-run the spec and watch it fail, then `git checkout -- <handler>`. Two
structural rules have previously "passed" while inert. Avoid `git stash` for this: in a working tree
shared with other chats, `stash pop` can restore a sibling's stash.

A fixture must agree with the code that **writes** the data, not with the code that reads it. Copying
the reader's field names into the fixture is how a broken reader looks correct.

### Server Jest traps

- Run from `server/` — there is no root Jest config.
- `jest.resetModules()` in `beforeEach` hands back a *different* mock instance than the one the spec
  configured.
- Mock `../create-group-database.js`, or anything that writes to the trust store hangs and times out
  at 5s.
- Key a database mock by `<dbName>/<docId>`. Keyed by document id alone, the mock cannot tell a
  cross-group read from a legitimate one, so the cross-group test silently passes.
- Sync-proxy specs need `resetHotPathCache()` between cases.
- `routes/group-csv.js` transitively requires jsdom (ESM) — mock the CSV generator at the require
  boundary instead of loading it.
- `getUser1HttpInterface()` needs an axios stub whose `post` resolves to `{data:{data:{token}}}` and
  which also exposes `create()`.
- **Known Windows-host flake:** `routes/device-visibility.spec.js`, "says so when the profile list is
  capped", sometimes hangs past 5 s on the Windows host. It returns a large (~69 KB) loopback response,
  and Windows intermittently resets those; the route is not at fault. Re-run it, or run it in the Linux
  container (`docker exec -w /tangerine/server tangerine-spi npx jest src/routes/device-visibility.spec.js`),
  where it passes every time.

## Client and editor tests (Karma)

A new spec must be registered in **two** places or Karma will not see it:

1. `angular.json` — the test target's `include` list.
2. `tsconfig.spec.json` — the `files` list.

Karma cannot read source text (there is no `raw-loader` configured), so a rule *about* the code has to
be a server Jest spec using `fs`, not a Karma spec.

The editor suite HAD one flaky spec, `src/app/groups/responses/responses.component.spec.ts:44`, and the cause is now recorded rather than tolerated: `httpMock` is module-scoped, one test in the file sets up its own TestBed without the `make()` helper, and the shared `afterEach` verified either `undefined` or the PREVIOUS test's controller depending on spec order. The `afterEach` now skips when there is nothing to verify and clears the reference. The general lesson stands for the next such spec: a module-scoped fixture that is not reset makes a suite order-dependent, which reads as a flake.

## What these suites deliberately do not cover

Jest and Karma test source, not artefacts. Nothing in them compiles the APK, builds the PWA, builds the
online-survey app, or renders a published form. Those checks belong in a container smoke script that
runs the real build and release scripts and then verifies the released files over plain HTTP — not in a
browser automation tool. Until that script exists, those are manual steps.

Known gaps in the server suite, all with a reason:

- A real replication with no mocks — needs `pouchdb-adapter-memory`.
- The push retry cap — the loop has to be extracted before it can be driven.
- `getUserDatabase`'s device id — blocked by a client import cycle
  (`user.service` -> `updates` -> `class-form.service` -> `user.service`).
