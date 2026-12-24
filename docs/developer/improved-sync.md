# How improved sync works

A technical guide to **improved** sync (`syncCompatibilityMode: improved`, also called SP1 two-way
sync). It explains how the pieces are structured and what happens in one sync run, so that a
developer (or an agent) can find the right file and reason about a change.

Legacy sync (`sync-protocol-2`) is a separate code path and is not covered here.

## Core ideas

- **The user is the unit of sync, not the device.** Each user on a tablet has their own local
  database, their own credential, their own scope and their own sync cursors. Two teachers sharing
  one tablet sync independently.
- **The server decides what a user may see.** The device never sends its own scope. The server
  resolves it from the credential on every request and filters everything it relays.
- **Upload is never withheld from a trusted user.** Field data must not be lost, so a push always
  runs. Trust decides whether a user can *download*.
- **CouchDB replication, through a Node proxy.** The device runs ordinary PouchDB replication
  against `/api/:groupId/sync`. The proxy authenticates the call, allows only specific CouchDB
  routes, and scope-checks each document on the way out.

## Components

| Concern | Where |
|---|---|
| Dispatch: upload-only vs. two-way | `client/src/app/core/sync-records/_services/syncing.service.ts` (`sync`) |
| Per-user entry point | `client/src/app/sync/sync.service.ts` (`syncImproved`) |
| One sync run (push, manifest, pull) | `client/src/app/sync/sync-couchdb.service.ts` (`sync`, `push`, `pull`, `pullViaManifest`) |
| Manifest client | `client/src/app/sync/manifest-initial-pull.ts` |
| Per-user credential | `client/src/app/sync/improved-credential.service.ts`, `server/src/device-credential.js` |
| Session start | `server/src/modules/sync/controllers/sync-session/sync-session-v2.controller.ts`, `.../services/sync-session/sync-session-v2.service.ts` |
| Scope resolution and the in-scope test | `server/src/security/pull-scope.js` (`resolveSyncDetails`, `docInPullScope`) |
| Sync proxy | `server/src/routes/group-sync-proxy.js` |
| `_changes` / `_bulk_get` response filtering | `server/src/security/sync-proxy-filter.js` |
| Manifest route | `server/src/routes/group-sync-manifest.js` |
| Manifest view map and keys | `shared/sync/manifest-view-map.js` |
| Write guard (validate_doc_update) | `server/src/security/validate-doc-update.js` |
| Device-side conflict merge | `client/src/app/class/_services/teach-api.service.ts`, `shared/roster/conflict-sweep.js` |

## Identity, credential and trust

- **Credential.** When a user logs in, the client obtains a per-user device credential: a JWT
  signed with a persistent secret (`device-credential.js`). It is sent as a `Bearer` token on the
  session start, the proxy and the manifest. It carries identity only; scope is never in the token.
- **Trust and scope store.** Each user's trust state and sync scope live on
  `user-trust:<userProfileId>` in the `<groupId>-devices` database. Clients never replicate that
  database, so a device cannot write or shadow it. `requireDeviceCredential` re-reads the document
  on every request, so blocking a user takes effect on their next call.
- **Trust decides the path** (`SyncingService.sync`):
  - `trusted`: `ensureCredential` returns a token and the two-way path (`syncImproved`) runs.
  - not yet trusted: no token is returned. The client uses the legacy upload-only push and never
    opens a pull session.
- **Uploads carry the credential too.** In an improved group, the record upload (`/upload`) and the
  media upload send the credential in an `x-device-credential` header next to the upload token
  (`ImprovedCredentialService.uploadHeaders`). The server refuses an upload without it, from another
  group, from a locked tablet, or for records authored by someone else
  (`server/src/routes/upload-author-gate.js`). Legacy groups are not checked. Refusal codes are in
  [The upload routes](#the-upload-routes).
- **Locks.** At session start the server answers `423` for a locked device or a locked or blocked
  user. The client does one final drain push, then logs the user out. For a blocked user it also
  wipes that user's local data.

## Local state on the device

- **One PouchDB database per user.** `syncImproved(username)` replicates the database of the user
  being synced, never a shared one.
- **Per-user cursors.** `sync-pull-last_seq` and `sync-push-last_seq` are stored in the variable
  store under a key suffixed with the username (`scopedVarKey`, for example
  `sync-pull-last_seq--<username>`).
- **Last known scope.** `previousDeviceSyncLocations` (also per user) records the location scope
  from the previous sync, so the client can detect a scope change.

## Pull scope

The server resolves a user's scope into a set of **axes**. A document is in scope if it matches at
least one:

| Axis | A document matches when |
|---|---|
| Location | its `location` falls under one of the user's assigned locations (a leaf), **and** its form is pull-enabled for the group |
| Assigned | the user's profile id is in its `accessUserIds`. The server lists only trusted, unarchived profiles there |
| Own records | its `createdBy` is the user (controlled by `syncCreatedByMe`) |
| Collected here | its `collectedAt` falls under one of the user's `collectedAtLocations` |
| Own profile | it is the user's own profile document |

- **`syncCreatedByMe` has three states:** `true`, `false`, or absent. Absent means "follow the
  group setting", so it must never be forced to a boolean.
- **`pullOwnRecordsOnly`** drops the broad location clause and keeps only own records, the own
  profile and collected-here records.
- **One definition, two uses.** The same axes produce the client's Mango pull selector
  (`getPullSelector`) and the server's in-scope test (`docInPullScope`). The server applies its own
  test to everything it relays; the device's selector is never trusted on its own.

## One sync run

```
device                                   server (Node proxy)                 CouchDB (group db)
------                                   -------------------                 ------------------
1. start session  ── Bearer token ──▶    resolve the user's scope
                  ◀── scope axes ───
2. PUSH  replicate.to  ── _bulk_docs ─▶  proxy  ─────────────────────────▶   roster-guard
                                                                             validate_doc_update
3. MANIFEST (only when the pull cursor is empty)
   GET /sync/manifest  ─────────────▶    read the syncManifest view  ───▶   view keyed by axis
                  ◀── ids + update_seq
   keyed _all_docs (conflicts:true) ─▶   scope-check each doc
   _bulk_get losing revs  ──────────▶    scope-check each revision
   write with new_edits:false, bank the checkpoint
4. CHANGES  replicate.from  _changes?filter=_selector&since=<checkpoint>
                                         drop out-of-scope and deleted rows, strip doc
   _bulk_get the changed ids  ──────▶    scope-check each doc
5. report did-sync-status
```

`SyncCouchdbService.sync()` runs the steps in this order.

### 1. Session start

- **Request:** `GET /sync-session-v2/start/:groupId/:deviceId/...` with the `Bearer` credential.
  On a `401` the client re-issues the credential once and retries.
- **Response:** the resolved axes, which the client copies onto `syncDetails`:
  `deviceSyncLocations`, `syncCreatedByMe`, `createdByUserId`, `collectedAtLocations` and
  `pullOwnRecordsOnly`.

### 2. Push

- **When:** every sync except a user's very first. There is no download-only mode.
- **Mechanism:** `replicate.to` through the proxy, with `checkpoint: 'source'`. The filter is
  `buildPushFilter`, which in improved mode pushes everything except local-only documents.
- **Retry rule:** a push counts as clean only when a pass writes 0 documents with 0 failures. It
  retries up to `maxPushAttempts`.
- **The write guard.** Every write goes through the `_design/roster-guard` `validate_doc_update`.
  It refuses:
  - any change to, or deletion of, a `rosterOwned` record, and any creation of one;
  - a new record stamped with another user's `createdBy`;
  - any change to an existing `createdBy`, including clearing it;
  - deleting a record whose `createdBy` is another user.

  Server-side writes made as `_admin` bypass the guard. A write with no `createdBy-` role (the
  legacy device path) is not checked for provenance.
- **Provenance repair.** When the guard refuses a stamp, `healImmutableStampErrors` adopts the
  server's value locally so that the retry succeeds.

### Scope change: re-onboard

If `deviceSyncLocations` differs from `previousDeviceSyncLocations`, the client:

1. pushes everything;
2. rebuilds the user's local database from empty (`reOnboardUser`), but only after a clean push;
3. resets the pull cursor to 0.

The next pull (through the manifest, below) repopulates the database from the server. Rebuilding
avoids local tombstones hiding documents that re-enter scope.

### 3. Initial pull: the manifest

**Why.** A pull from `since=0` filtered by a Mango selector cannot use a CouchDB index, so it scans
the whole group database for every user. The manifest gets the list of ids this user may download
from a view instead, then fetches exactly those.

**When.** Whenever the user's pull cursor is empty:

- the user's first sync;
- after a scope-change re-onboard;
- after **"Re-download all records"**, which rewinds the cursor to 0 and then seeds from the
  manifest like a first sync.

**Server: `GET /api/:groupId/sync/manifest`.**

- **Authentication:** the same `validateGroupParam` + `requireDeviceCredential` chain as the proxy.
  It is mounted before `/api/:groupId/:docId`.
- **The index:** the `syncManifest` view. Its map (`shared/sync/manifest-view-map.js`) emits one
  key per axis a document sits on:
  - `['createdBy', user]`
  - `['assigned', user]`
  - `['location', level, value, formId]`, emitted only for pull-enabled forms
  - `['collectedAt', level, value]`
  - the issue keys (`issue-all`, `issue-device`, `issue-context`)
- **Keys:** `manifestKeysFor(syncDetails)` derives the keys from the scope the server resolved.
  The client sends only an opaque `cursor` and a limit.
- **Paging.** CouchDB cannot page a query over several keys, so the cursor encodes both which key
  it is in and the last document id (`{k, d}`, base64). The view is read over raw HTTP because
  PouchDB `query()` drops `startkey_docid`.
- **Response:** `{ manifest: true, ids, updateSeq, cursor, complete }`, at most 1000 ids per page.
- **Declining:** the server can answer `{ manifest: false, reason }`, with `scope-unresolved`,
  `scope-not-supported` or `index-unavailable`. The client then uses the changes feed.
- **Equivalence with the changes feed.** `security/manifest-equivalence.spec.js` checks the view
  against `docInPullScope` in both directions. A document missing from the view would be silent
  data loss; an extra one would be disclosure.

**Client: `pullInitialViaManifest`.** It is transport-free; `pullViaManifest` injects the HTTP
calls.

1. **Collect ids.** Page through the manifest, up to `MAX_MANIFEST_PAGES` pages. It stops if the
   cursor does not advance.
2. **Fetch winners.** Request the ids in batches of 200 through the proxy's keyed `_all_docs`. The
   proxy forces `include_docs` and `conflicts: true` and scope-checks each document.
3. **Write** them with `new_edits: false`, which stores the server revision as-is. Written as new
   edits, each document would get a local revision and conflict on the next push.
4. **Fetch the losing revisions.** A view only sees winners, but every winner arrives with
   `_conflicts`, the ids of its other leaves. The client fetches those by name through `_bulk_get`
   and writes them with `new_edits: false`, which keeps the fork intact on the device. The server
   scope-checks each revision on its own body, because a losing leaf may sit outside a scope its
   winner sits inside. A batch with no conflicts makes no extra request.
5. **Checkpoint.** Save the **lowest** `update_seq` any page reported as `sync-pull-last_seq`.
   Sequences are compared on their numeric prefix, because a clustered CouchDB sequence has many
   string spellings. Anything written while the manifest was running is newer than that point, so
   the changes feed picks it up.

**All or nothing.** Each run ends in one of two ways: complete with a checkpoint saved, or
`used: false` with nothing saved. Errors, a missing sequence, the page ceiling, or a failed
conflict fetch all end with `used: false`, and the pull then runs from the cursor as it was.

The rule exists because a partial run that saved a cursor would lose documents for good: the
changes feed resumes after the cursor and never reports what came before it.

### 4. Incremental pull: the changes feed

- **Mechanism:** `replicate.from` through the proxy, with the Mango selector, `style: all_docs`,
  `checkpoint: 'target'` and `batches_limit: 1`. `since` is `sync-pull-last_seq`, which is the
  manifest checkpoint when the manifest just ran.
- **Proxy filtering** (`filterChangesBody`):
  - rows failing `docInPullScope` are removed;
  - **deleted rows are always removed**, because a tombstone has no fields to scope-check;
  - `doc` is stripped from every row.

  The replicator then fetches bodies through `_bulk_get`. That call is scope-checked per id, and an
  out-of-scope id comes back as "not found".
- **Deletions do not replicate down.** A device never learns about a server-side deletion through
  the changes feed. Stale local documents are cleared by the re-onboard rebuild.
- **Cursor:** on success, `info.last_seq` becomes the new `sync-pull-last_seq`.

### 5. Afterwards

- **Status report:** the device posts the outcome to
  `POST /group-device-public/did-sync-status/:groupId/:deviceId/:token/:version`.
- **Upload counter:** `SyncingService` marks both the pushed documents and the just-pulled
  documents as uploaded, so the "pending upload" count on the sync screen clears in one sync.

## Conflicts

### How they arise

Two devices edit the same document offline, and both push. CouchDB keeps **both** leaves. It picks
a winner deterministically (rev-tree depth, then revision hash), **not** by recency, and lists the
other leaf in `_conflicts`.

On this stack this is common for shared-class records, for example two teachers assessing the same
child.

### How they reach devices

- **Changes feed:** `style: all_docs` reports every leaf revision, so replication fetches losing
  leaves along with the winner.
- **Manifest:** the losing revisions are fetched explicitly (step 3.4).

Either way, a device ends up holding the same revision tree as the server. This matters because
the device merge can only see revisions it holds.

### Where they are merged

The server does not merge conflicted documents. Merging is done on the device, in `TeachApiService`,
for groups with `teachProperties.evalLog` enabled:

- **`sweepEvalLogConflicts`** runs every time the eval log starts. It pages
  `allDocs({ include_docs: true, conflicts: true })`, 200 rows at a time and up to 50 pages per
  run. It saves where it stopped in the `student-log-conflict-cursor` marker document, so the next
  run continues from there. The paging decisions are a pure function, `planConflictPage` in
  `shared/roster/conflict-sweep.js`.
- **`resolveResponseConflicts(doc)`** merges one conflicted response:
  1. Load the winner and every revision named in `_conflicts`.
  2. Order them by `tangerineModifiedOn`, with ties broken by `_rev` so that every device picks the
     same one. The newest revision is the base.
  3. Add every item and input that only another revision recorded. Where two revisions both hold
     an input, the newest one's value stands.
  4. Write the result against the current winning `_rev`, so it is an update rather than a new
     branch.
  5. Remove the losing revisions.

- **The write guard still applies.** Removing a losing revision is a delete pushed by the device,
  so the rules in step 2 decide whether the server accepts it. In particular, a device may delete
  only records whose `createdBy` is the syncing user.

### Roster-owned records

A roster-owned record (`rosterOwned: true`) is written only by the server. The tablet never stamps
one (`isStampable` in `client/src/app/sync/steward-stamp.ts`) and never pushes one
(`push-doc-filter.ts`). A tablet that already holds its own revision of one, from an older app,
drops it after each successful pull: `sweepRosterConflicts` in
`client/src/app/sync/roster-conflict-sweep.ts` asks the server with `revsDiff` which leaves it does not
hold and removes those, so the server's revision wins. It never removes the last leaf the server
holds, and never touches a record that is not roster-owned.

## Configuration: what is set where

Sync is configured in four layers. Each has its own owner and its own way of reaching a tablet. "I
changed it and nothing happened" is almost always a layer confusion.

| # | Layer | Lives in | Set by | Reaches a device via |
|---|---|---|---|---|
| 1 | Deployment | `config.sh`, container env | an operator with a shell | server restart (`start.sh`) |
| 2 | Group posture | group doc, `config.improvedSync` | editor **Configure → Sync Setup** | the server, live, per request |
| 3 | Group content | group's `client/app-config.json` | derived from layer 2 by the server | a **PWA release** of that group |
| 4 | Per user | `user-trust:<userProfileId>` in `{groupId}-devices` | editor **Deploy → Device users → Sync scope** | the server, live, at credential issue and every sync |

Layers 2 and 4 are server-side and authoritative. Layer 3 is a copy the tablet reads; a tablet can
lie about layer 3 and can do nothing about 2 and 4. How to use the screens is in the editor guide,
[Sync settings](../editor/getting-started-editor/sync-configuration.md).

### Layer 1: deployment settings

| Setting | Default | What it does |
|---|---|---|
| `T_UPLOAD_TOKEN` | `password` | shared secret tablets present when uploading. Site-wide, not per group: every client holds it |
| `T_LEGACY` | `false` | mounts the deprecated legacy upload route. Leave `false` |
| `T_UPLOAD_WITHOUT_UPDATING_REV` | `true` | skip the GET-before-PUT on upload (Sync Protocol 1 only) |
| `T_REGISTRATION_REQUIRES_SERVER_USER` | `false` | copied into each new group's app-config |
| `T_CENTRALLY_MANAGED_USER_PROFILE` | `false` | copied into each new group's app-config |
| `T_USER_SHORT_CODE_LENGTH` | `6` | length of the short code used to import data to a device |
| `T_COUCHDB_ENDPOINT` | — | admin-credentialed CouchDB URL, with a trailing slash |

`sync-protocol-2` in `T_MODULES` is a separate legacy protocol and is out of scope here.

### Layer 2: group posture (`config.improvedSync`)

Stored on the group metadata document, which clients never replicate. Written by
`/groups/:groupId/configure/sync-setup`.

```
config.improvedSync = {
  mode:                      'improved' | 'legacy',
  syncLevel:                 '1-way' | '2-way',
  defaultDirection:          'up' | 'both',
  registrationMode:          'open' | 'closed',
  reusableEntryCode:         boolean,
  entryCode:                 string,      // never served to a client
  defaultTrust:              'trusted' | 'pending',
  registrationClaimField:    string,
  registrationClaimMultiUse: boolean
}
```

A new group gets `mode: 'improved'`, `syncLevel: '1-way'`, `registrationMode: 'open'`,
`defaultTrust: 'trusted'`, `defaultDirection: 'up'`, `reusableEntryCode: false`. A group created
before that has no `config.improvedSync` and stays legacy; there is no migration.

- **`mode` is a one-way latch.** `improved` back to `legacy` is refused by the server
  (`assertImprovedSyncNotReverted`), not only greyed out in the UI.
- **Sync direction** is one screen choice stored as two keys:

  | Screen choice | `syncLevel` | `defaultDirection` | Effect |
  |---|---|---|---|
  | Upload only | `1-way` | `up` | devices push, pull nothing |
  | Upload + download own records | `2-way` | `up` | empty default location scope, so a user gets only their own records |
  | Upload + download by location | `2-way` | `both` | pull by assigned location |

- **Registration and trust.** A group entry code admits a device; it never grants trust. Trust comes
  from a personal code or an admin. `defaultTrust` can quarantine a registration, never elevate one.
- **Open vs Closed**, enforced by the server (`assertOpenRegistrationConsistent` in
  `group.service.ts`; an inconsistent save is a 400):

  | | Open | Closed |
  |---|---|---|
  | Sync direction | upload only, or own records (`defaultDirection: 'up'`) | any |
  | `entryCode` (generic QR) | optional | optional |
  | `registrationClaimField` | optional | optional |
  | Personal QR / claim code | accepted, lands `trusted` | accepted, lands `trusted` |
  | Generic code | accepted, lands untrusted: uploads, downloads once approved | accepted, lands untrusted: no upload or download until approved |
  | No code | accepted, lands untrusted: uploads, downloads once approved | refused |

- **What a device may read.** `/app/:groupId/registration/config` returns `registrationMode`,
  `defaultTrust`, `defaultDirection`, `reusableEntryCode` and `codeRequired`. `entryCode` is never
  returned and never written into the app-config. `codeRequired` decides whether the code step offers
  "I don't have a code" (`noCodeOffered` in `client/src/app/core/auth/self-registration/registration-gate.ts`). Offline, it
  falls back to the `registrationMode` baked into the release; a Closed release creates nothing
  offline (`needs_connection`).

### Layer 3: the group's `app-config.json`

`applyImprovedSyncToAppConfig` mirrors layer 2 into `syncCompatibilityMode`, `syncLevel`,
`registrationMode`, `reusableEntryCode`, `defaultTrust` and `defaultDirection`. These keys are always
server-owned (`IMPROVED_SYNC_APP_CONFIG_KEYS`); a content set cannot supply them. The client branches
on `syncCompatibilityMode` and falls back to legacy for anything other than `improved`.

A layer 3 change reaches tablets only through a PWA release of the group, with a new release uuid.

**Per-form sync** (`forms.json` `couchdbSyncSettings`): **Download** is `pull`, and turning it on
writes `{enabled: true, push: true, filterByLocation: true, pull: true}`. The
server reads `forms.json` at every pull and treats every form with `pull` on as `filterByLocation: true`,
whatever is stored (`formInfosFor`, `server/src/security/pull-scope.js`). Download on `user-profile` can only
be switched off: the selector already carries the user's own profile.

### Layer 4: per-user trust and scope

Both live on `user-trust:<userProfileId>`, never on the profile: the client also pushes the profile,
so a client push could shadow an admin's edit. **An authorization fact that only the server may
change must not live on a document the client also writes.**

- **Trust:** an empty trust store refuses everyone. Only a personal code or an admin write lands
  `trusted`. On an upgraded legacy group the store starts empty.
- **Assigned locations:** each entry has a location, a direction (`up` / `down` / `both`),
  sub-locations on or off, and whether it matches on collected-here.
- **`syncCreatedByMe`:** recover one's own records on a new device.
- **Approving a user** writes the scope chosen at registration to the store, then the trust.

### Which change needs what

| You changed | Needed |
|---|---|
| `config.sh` | restart the container |
| Sync Setup (layer 2) | nothing, read live |
| anything in `app-config.json` (layer 3) | PWA release of the group, new uuid |
| a user's trust or scope (layer 4) | nothing, enforced live |
| server code | deploy and restart |

### "Sync works but no data arrives"

A push needs no trust: uploads ride the upload token, so a healthy-looking upload log says nothing
about the pull. Then check, in order: user's trust entry present and `trusted`; any assigned location
or `syncCreatedByMe`; `syncLevel` is `2-way`; the group was released since the last change.

## Enforcement: four questions

| Question | Answered by | Enforced where |
|---|---|---|
| Who are you? | the signed device credential (`device-credential.js`) | `middleware/require-device-credential.js` |
| May you sync at all? | `syncTrustState` on `user-trust:<id>` | same middleware, every request |
| What may you read? | the pull selector, from the user's `syncScope` | `security/pull-scope.js`, `security/sync-proxy-filter.js` |
| What may you write? | `_design/roster-guard` (`validate_doc_update`) | CouchDB, on the push |

The four are independent; a change to one must not answer another.

- **Identity is never taken from the request.** `requireDeviceCredential` puts the verified
  `userProfileId` on `req`; handlers read it only from there. The device id is inventory, not an
  authenticator. Access token 24h, refresh token 90d, signed with `T_DEVICE_JWT_SECRET` or a
  generated file.
- **Trust states:**

  | State | Effect |
  |---|---|
  | `trusted` | two-way sync |
  | `unconfirmed` | upload-only; on a closed group uploads also wait for an admin; download refused |
  | `locked` | reversible. One `x-final-drain` push, then nothing |
  | `blocked` | permanent. Drain once, then the client wipes local data |
  | no record | refused |

- **Read scope is enforced twice:** upstream, the proxy re-issues `_changes` with `filter=_selector`
  and the server's selector; on the way out, `sync-proxy-filter.js` re-checks each document with
  `docInPullScope`. Both fail closed: an unparseable body becomes empty, and an unresolvable scope
  matches nothing. Every axis is one member of a single `$or`, so adding an axis only widens a pull.
- **The write guard** also refuses creating, changing or deleting a `user-profile` whose `_id` is not
  the pusher's. It reads identity from `userCtx.roles` (`createdBy-<userProfileId>`), which is why
  the proxy authenticates upstream as the user's own CouchDB account, never as admin. A refusal comes
  back in the `_bulk_docs` response body with a 2xx status.
- **The guard must be installed** in each group database. New groups get it from
  `GroupService.create`. Sweep older groups after any change to the validator source:

  ```
  node src/scripts/install-roster-guard.js            # dry run, every group
  node src/scripts/install-roster-guard.js --write    # apply
  ```

## Transports

### `/api/:groupId/sync/db/*`: the device proxy

The device replicates here with its Bearer credential and never receives a CouchDB credential.
`requireDeviceCredential` checks identity and trust, `sync-proxy-policy.js` allow-lists endpoints
(default refuse), and `sync-proxy-filter.js` filters the responses that carry documents.

| Allowed | Why |
|---|---|
| `GET /` | handshake |
| `GET`/`POST /_changes` | the pull. Re-issued with the server's selector; `include_docs` forced, `feed=normal`, `limit` capped at 1000, the device's `filter`/`selector`/`doc_ids` dropped |
| `POST /_bulk_get` | fetch documents. Response filtered |
| `POST /_revs_diff` | push finds what the server lacks |
| `POST /_bulk_docs` | the push. Integrity is the roster guard's |
| `POST /_ensure_full_commit` | older replicators |
| `GET`/`PUT /_local/<id>` | checkpoints |

Everything else is refused, including `_all_docs` and `_find` on the device axis, design documents,
`_security`, `_purge`, attachments, single-document writes, `DELETE` and any path with `..` (checked
after decoding). `last_seq` passes through unchanged when rows are filtered out, and an out-of-scope
`_bulk_get` entry becomes `not_found`.

The sync details are not cached, so a scope change applies on the next request. The CouchDB
credential is cached briefly (`security/hot-path-cache.js`).

**Which remote a device opens** (`client/src/app/sync/sync-transport.ts`): the proxy when
`syncCompatibilityMode === 'improved'` and an `improvedAccessToken` is present; otherwise the
credentialed `/db` session URL. The `fetch` override sets (never appends) the Bearer header, and
`skip_setup: true` avoids a `PUT /`. `SyncCouchdbService.remoteDbFor()` is the only place a remote is
opened. `cors()` is registered before the route, so the APK's credential-less preflight is answered.

### `/db`: the legacy transport

`app.use('/db', couchProxy)` forwards to CouchDB with a per-session CouchDB user. That credential
reads the whole group database, so the selector is advisory on this path. It cannot reach
`{group}-devices`, `{group}-accounts`, `-log`, `-conflict-revs` or other groups.
`GET /api/:groupId/sync/readiness` reports whether every active device has replicated through the
proxy more recently than through `/db` (devices unseen for 30 days count as dormant).

### `/api/:groupId/couch/:db/*`: the editor axis

Gated by `isAuthenticated` + `can_administer_couchdb_server`. No document filtering: that permission
reads the group whole (form history, conflict tools). Limited to the group database, `-log` and
`-conflict-revs`; no `_security`/`_purge`/`_compact`; `DELETE` only on a document. The browser uses
its session cookie and never receives a CouchDB credential. `sameOriginOnly` (`security/same-origin.js`)
checks `Origin` against the server's origin and the CORS list; `is-authenticated.js` applies the same
check to every cookie-authenticated route. A credential in the `Authorization` header is exempt.

### The upload routes

`POST /api/:groupId/upload` and `/upload/:groupId` are upload-only, gated by the upload token, and
independent of `/db`. Because the token is in every build, `routes/upload-author-gate.js` checks the
author: the last `userProfileId` stamp on the doc. Trust is read only from the trust store. A refusal
is `403 author_not_admitted` and the doc stays queued.

| Group | Refused |
|---|---|
| any | a `locked` or `blocked` author |
| requires a code | also an author not `trusted` or `unconfirmed`, or with no record |
| closed | also an `unconfirmed` author, and a doc with no author |

In an improved group the uploads and the media upload (`/app/:group/client-media-upload`) also need
the tablet's credential in `x-device-credential`:

| Refusal | When |
|---|---|
| `403 device_credential_required` | no header, or it does not verify |
| `403 credential_not_for_group` | credential for another group |
| `423 device_locked` | the tablet is locked |
| `403 author_not_caller` | record stamped with another `userProfileId` |
| `403 created_by_not_caller` | new record whose `createdBy` is someone else |
| `403 created_by_changed` | update that changes `createdBy` |
| `403 user_not_admitted` | media from a user the author gate refuses |
| `400 File type not allowed` | media type not on the allow-list (any group) |

### Body size

Set in `server/src/security/body-limits.js`: 1mb everywhere (`T_BODY_LIMIT`). The large ceiling
(`T_BODY_LIMIT_LARGE`) is mounted only after each route's own auth, on the upload routes, the device
proxy, the editor axis and `/db`. The global parser skips those paths.

## Accounts the server keeps

| Name | Held by | Expiry |
|---|---|---|
| `syncUser-<uuid>-<ms>` | the device, on `/db` | 24h, swept hourly |
| `adminUser-<uuid>-<ms>` | the browser, legacy `start-session` | 8h, swept hourly |
| `apiSyncUser-<groupId>-<userProfileId>` | the server only, for the proxy | none |

The sweeper (`security/session-expiry.js`) expires a name it cannot date. `apiSyncUser-*` is outside
its prefixes on purpose; its password lives on the trust document.

## Tests

| Area | Spec |
|---|---|
| Manifest client, including conflict revisions and the all-or-nothing exits | `client/src/app/sync/manifest-initial-pull.spec.ts` |
| Re-download seeds from the manifest | `client/src/app/sync/redownload-uses-manifest.spec.ts` |
| Pull selector | `client/src/app/sync/pull-selector.spec.ts` |
| Push filter | `client/src/app/sync/push-doc-filter.spec.ts` |
| Conflict revision delivery, on all three scope postures | `server/src/security/manifest-conflict-delivery.spec.js` |
| Manifest view vs. `docInPullScope`, both directions | `server/src/security/manifest-equivalence.spec.js` |
| `_changes` / `_bulk_get` filtering | `server/src/security/sync-proxy-filter.spec.js` |
| Conflict sweep paging | `server/src/modules/roster/services/conflict-sweep.spec.js` |
| Roster-owned records are never stamped | `client/src/app/sync/steward-stamp.spec.ts` |
| Roster-owned conflict sweep | `client/src/app/sync/roster-conflict-sweep.spec.ts` |
| Every group route gated or a registered exemption | `server/src/security/group-route-guard.spec.js` |
| No new `/db` consumer, CORS before the proxy | `server/src/security/db-consumer-scan.spec.js` |
| Handlers read identity only from the credential | `server/src/middleware/require-device-credential.spec.js` |

See [TESTING.md](../TESTING.md) for how to run each runner.
