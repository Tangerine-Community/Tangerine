# Testing the integration module

How to run, extend and trust the tests for the cross-group digest pipeline. Read
`docs/TESTING.md` first for the three runners and their traps; this file covers only what is specific
to this module.

## Honest status

**Built, specced and running live** (updated 2026-10-20).

| | state |
|---|---|
| specs | 317 passing, 8 suites — 326 / 9 counting the step-0 pull-scope spec; mutants proved they bite |
| module enablement | enabled on the pilot coach group `group-7636d0a5…` |
| worker image | built; `digest.js` hot-copied and the worker restarted 2026-10-20 |
| worker process | running against the source group, cross-group |
| delivery | proven end to end on the rig, both admit and refuse |

A green suite means the contract is self-consistent and the refusals fire. It still does not mean a
digest has reached a **tablet**: the form input has been proven to render against a real digest in a
standalone harness, not yet inside a running `tangy-form` on a device. That is the one claim this
suite cannot make.

## What the suites cover

All of them run under the server's jest. They live under `server/src/` because jest's `rootDir` is
`server/src` and restricts **discovery**, not imports — which is how a spec here reaches
`shared/integration/digest.js` four directories up.

| file | tests | what it pins |
|---|---|---|
| `digest.spec.js` | 136 | the whole contract: key hygiene, ISO weeks, field access, the `where` operators, resolve, fold/unfold/prune, every aggregate, both `location` shapes, per-input `partitionBy` / `periods`, `labels[inputId]`, `rollup.meta`, **the rolling week window**, the order-independence invariant, the byte ceiling |
| `container/lib/pipeline.spec.js` | 89 | pre-flight refusals **and warnings**, source-identity guard, the write serializer, retries, dead letters, conflict merge, the full `processChange` path |
| `routes.spec.js` | 26 | the authoring route: `output.kind` fail-closed, the dual-group rule, the dead-letter listing |
| `services/install.spec.js` | 18 | what enabling the module does to a destination group: the forms.json heal, the marker doc, the location snapshot |
| `tangy-digest.spec.js` | 27 | the form input's pure statics — the teacher match (admit *and* refuse), the figures read off the row rather than a hardcoded list, `show` picking and ordering them, the suggestion, finding the location by shape. ⛔ no jsdom; rendering is not covered here |
| `install.spec.js` | 8 | the `alternative-scripts.js` manifest — ⛔ that a group's own file is preserved, not overwritten |
| `is-stampable.spec.js` | 8 | build-order step 4 — the digest is structurally invisible to the `accessUserIds` reconciler |
| `container/lib/couch.spec.js` | 5 | the HTTP client |
| `ui-app.spec.js` | 8 | the admin screen's editor: Save on an untouched form returns the rig definition unchanged, `doc:` match keys are shown and kept, the JSON editor hides server-stamped keys. ⛔ no jsdom; loaded in a `vm` through a `module` seam |
| `../../security/pull-scope-integration-digest.spec.js` | 9 | build-order step 0 — the location pull axis delivers a digest to a scoped coach and refuses every other one |

⚠️ **Two files called `install.spec.js`.** `services/install.spec.js` is the group install;
`install.spec.js` at the module root is the client-script manifest. Different subjects, same name.

⛔ **Not covered, and not claimed:** any rendering — of the screen, of the destination form, or of
the form input inside a running `tangy-form`. That boundary is wider than it sounds, because three of
the 2026-10-20 changes are render-only and therefore **unspecced**: where `hint-text` sits, what
`period-label` replaces, and the 2-dp rounding. Each was checked by reading the source and, for the
rounding, by running the expression under node; none of them has a test, and a jest spec cannot give
them one without jsdom.

### ⭐ What the rolling-window tests actually pin (2026-10-20)

The window's correctness claim is that it folds the **union of its slots' source rows**, not their
weekly cells, and `digest.spec.js` is where that is held down. The fixture puts the **same
`localDate` in every week on purpose**: four weekly cells each reporting `days: 1` would fold to `4`
and be marked an upper bound, so the assertion `days: { value: 1, approx: false }` is the whole
argument in one line. Beside it: the window is absent without `rollingWeeks`, absent without `asOf`,
excludes the week one step too far back, leaves the week slots themselves untouched, totals into the
node, stays order-independent, and — the degraded case — folds a **compacted** slot and comes back
`approx: true`. A window size that is not a whole number of weeks above one is ignored.

## Running them

Everything, from `server/`:

```bash
npx jest src/modules/integration src/security/pull-scope-integration-digest.spec.js
```

One file:

```bash
npx jest src/modules/integration/digest.spec.js
```

One test by name:

```bash
npx jest src/modules/integration -t "a filter must never widen into a wildcard"
```

⚠️ There is no jest config at the repo root. Running `npx jest` from anywhere but `server/` finds
nothing.

### A known-unrelated failure

`server/src/modules/roster/routes.spec.js` has three pre-existing failures (`log.warn is not a
function`). Verified identical with this module removed from the tree. If you run the whole
`src/modules` tree, expect them and ignore them.

## Proving a spec bites

A spec that has never failed has never been shown to test anything. Every non-obvious guard here was
proved by breaking the source and watching the right test go red. Do the same for anything you add.

```bash
git stash push -q shared/integration/digest.js
npx jest src/modules/integration     # expect RED
git stash pop
```

For a targeted change, edit the source, run, restore. **Restore from a copy, not from memory** — these
files are untracked, so `git checkout` will not bring them back:

```bash
cp shared/integration/digest.js /tmp/digest.bak
# ...break one line, run the suite, confirm the expected tests fail...
cp /tmp/digest.bak shared/integration/digest.js
npx jest src/modules/integration     # confirm green again before moving on
```

### Mutants already proved

Each of these was applied, watched fail, and reverted. Re-run any of them if you doubt a guard.

| mutation | what should go red |
|---|---|
| `KEY_PATTERN` length `{1,64}` → `{1,65}` | key-hygiene boundary cases |
| `prune` retention window off by one | the retention boundary tests |
| ISO week: Thursday shift `+4` → `+3` | the year-boundary week cases |
| `installDigestForm` merges instead of replacing | the `filterByLocation: true` heal |
| `withRetry` loses its `DigestRefusal` short-circuit | the dead-letter tests — ⚠️ **this one hangs** rather than failing, because a refusal that is retried spins against a 100-second timeout with a no-op sleep. Kill it; the hang is the signal |
| unknown `where` operator falls through instead of refusing | the two wildcard tests in `digest.spec.js` |
| `emptyDigest` gains a `classId` | three tests in `is-stampable.spec.js` |
| the rolling window folds the weekly cells instead of the union of their sources | the exact-distinct test — `days` comes back `{value: 4, approx: true}` instead of `{value: 1, approx: false}`. ⚠️ **The most valuable mutant here**, because it is the one failure that would look entirely plausible on screen |
| the rolling window counts `n` weeks forward instead of back from `asOf` | the boundary test that excludes `2026-W34` |

## Rules this module's tests follow

Carried from `CLAUDE.md` and the review history; break them and the suite stops meaning anything.

- **Assert the admit case.** A guard that crashes passes every refusal test ever written. Every
  refusal spec here has a matching case that must be *admitted* — `is-stampable.spec.js` asserts a real
  source row **is** stampable, so the digest's exclusion is shown to come from its own shape rather
  than from a predicate that returns false for everything.
- **A fixture must agree with the writer, not the reader.** `is-stampable.spec.js` builds its digest
  through the real `resolve → fold → prune → rollup` path rather than hand-writing one. A hand-written
  fixture proves only that it is self-consistent.
- **Key a database mock by `<dbName>/<docId>`.** Keyed by document id alone, a mock cannot detect
  cross-database access — which is the entire thing under test in a cross-group pipeline.
  `pipeline.spec.js` does this.
- **A filter that fails open is a leak, not a bug.** Anything that decides what data reaches a digest
  gets an explicit "refuses rather than matching everything" case.

## Writing a new spec here

Dependencies are injected everywhere in this module precisely so the tests need no server, no CouchDB
and no clock:

- `services/install.js` takes a `db` object — pass a fake with `get`/`put`.
- `container/lib/pipeline.js` takes its CouchDB clients, its `now`, and its sleep function.
- `shared/integration/digest.js` is pure. It never calls `Date.now()`; every period function takes the
  instant it should use.

So a new case is almost always a plain object in, a plain object out. If you find yourself needing a
running service to test something, that is a signal the dependency should be injected instead.

## What cannot be tested this way, and what to do instead

The suites cannot see any of the following. Each needs the rig.

| not covered by jest | proved by |
|---|---|
| the worker actually reading a `_changes` feed | build-order step 5 — a same-group run on the rig |
| the wedge checkpoint's key name and whether it awaits the action | step 5; it is still an open question (ADR-1 action item 1) |
| a digest crossing a real group boundary | step 6 — two real groups |
| a digest reaching a real tablet | step 7 — device verification, not PouchDB inspection |
| the Docker image building at all | it has never been built |

### The rig fixture that already exists

Left in place on `group-7636d0a5` ("Coach Generic Custom") from the step 0 verification, and needed
again for steps 5 to 7:

1. an `integration-digest` entry appended to that group's `forms.json`;
2. `user-trust:e574d678-4b53-4ab8-b925-391b6ff989b3` flipped from `direction: 'up'` to `'both'` with
   `syncTrustState: 'trusted'` — **a real change to that user's sync behaviour**, and the one item
   worth reverting when the pilot is done;
3. three digest documents: `digest:school:school3`, `digest:county:county2`, `digest:school:school1`.

⚠️ Measured on 2026-09-15: **358 of 358 `user-trust` documents across five groups were
`direction: 'up'`**. `resolve-pull-scope.js` keeps only `down`/`both` entries, so an upload-only user
short-circuits past every per-form clause and receives nothing at all. Giving each coach a pull-capable
scope is an operational prerequisite of the pilot, not a detail — and it is why item 2 above had to be
created by hand before anything could be proved.

### Running against the rig

Work inside the container (`tangerine-spi`, `T_HOST_NAME=pro.ddev.site`). Curl the rig before writing
any conclusion down — a spec that builds its own fixture proves only that it is self-consistent.

The worker is gated separately from the module. Both axes are required and neither implies the other:

| axis | switch | decides |
|---|---|---|
| host | `T_INTEGRATION_CONTAINER=true` in `config.sh`, then `./start.sh` | whether the worker process exists on this host |
| group | the module enabled in that group's `module-registry` | whether that group participates |

Enable the module on an existing group with
`POST /api/:groupId/modules/integration/enable?force=true`. There is deliberately no sweep script:
existing groups migrate on enable.

⚠️ **Two upgrade verbs.** `./start.sh` *pulls* the Tangerine image; the worker *builds locally*.
Upgrading Tangerine does not upgrade the worker, and the runbook has to say both.
