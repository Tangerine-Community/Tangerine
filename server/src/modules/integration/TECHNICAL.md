# Integration module — technical documentation

The engineering reference and the **running record** for this module. Operator-facing instructions
are in [`USER-GUIDE.md`](./USER-GUIDE.md); how to run and extend the tests is in
[`TESTING.md`](./TESTING.md).

**Keep this file current.** New decision, new defect, new limit, new step finished → it goes in the
relevant section below and, where it changes state, in *Build state* and *Change log* at the end.

---

## 1. What this is

One worker reads a source group's `_changes` feed, folds each document into a per-location **digest**
document, and writes it to a destination group. The destination's existing sync rules deliver it to
the right tablets with no sync code change.

It is the first thing in this repository that reads one `group-<uuid>` database and writes another.
Cross-group reach is actively audited against (`server/src/cross-group-access.spec.js`), so this is a
named, bounded exception, not a precedent.

### Scope

Pilot = **scenario 1 only**: a per-location-level digest from the teacher group into the coach group's
*Classroom observation* form. Roster-independent by construction — nothing here reads
`server/src/modules/roster`, `teacherProfileIds`, `class.schoolId`, or the roster-populated
`accessUserIds` reconcile.

Two further scenarios exist in the plan (parent consent relay; student self-evaluation tablet) and are
**not built**.

---

## 2. Architecture

```
 teacher group (source)              integration worker            coach group (destination)
 ─────────────────────               ──────────────────            ─────────────────────────
 usage-log        ─┐                 resolve                       digest:<level>:<nodeId>
 student-log       │                   match inputs                  form.id 'integration-digest'
 attendance        ├── _changes ──►    schoolIdOf / teacherKeyOf ──► location {full ancestry}
 behavior          │                   periodOf                      rosterOwned true
 scores            │                 fold                            contributions{slot: …}
 class-registration┘                   slot upsert                   rollup{node, teachers[]}
                                       prune / compact                       │
                                     rollup recompute        existing location pull axis
                                                                             ▼
                                                              coach tablet → observation form
```

### The two halves

| | Type | Holds credentials | Deployed by |
|---|---|---|---|
| `server/src/modules/integration/` | in-process Tangerine module (`type: extension`, `runtime: hooks`) | no | enabling the module |
| `container/` (CouchDB-Wedge) | separate container | **yes — CouchDB admin for two groups** | `T_INTEGRATION_CONTAINER=true` + restart |

Two enablement axes, deliberately separate, both required, neither implying the other:

| axis | flag | decides |
|---|---|---|
| host | `T_INTEGRATION_CONTAINER=true` in `config.sh` | does the worker process exist on this host |
| group | module enabled in `module-registry` | does that group participate |

`start.sh` runs on the host at boot and cannot read a group database, so gating the container on
`T_MODULES` would silently miss every registry-only enable.

### Why a separate container (ADR-1)

The worker holds CouchDB admin for two or more groups and runs pipeline logic. Putting that in the
same image — let alone the same process tree — as the HTTP server that answers device requests is the
one cost that does not get cheaper later. The image is built on the host at start time
(`$PROCESS_NAME:local`), so there is **no registry and no publish step**.

### Not Kafka (ADR-2)

Settled. A broker would duplicate children's assessment data into a second durable store with its own
retention, ACLs and deletion story, crossing a group-isolation boundary, and would not touch the
credential problem (the sink still needs CouchDB admin). Replay is already free by re-reading CouchDB.
What was taken from Kafka is Connect's *shape*: config declares wiring, named deployed code does the
work; and its error vocabulary (`errors.tolerance`, retry timeout, dead letter with a reason).

---

## 3. Files

```
server/src/modules/integration/
  manifest.json                 id, type: extension, runtime: hooks, permissions, ui, sections
  index.js                      groupNew + declareAppRoutes hooks
  routes.js                     GET /status, GET /dead-letters, PUT|DELETE /pipelines/:id
  services/install.js           forms.json entry, marker doc, location snapshot
  integration-digest/form.html  the destination form (⛔ NEVER an HTML comment in here)
  client/tangy-digest.js  the FORM INPUT a coach form shows the figures with (§9.5)
  ui/index.html, ui/app.js      the screen (a custom element — see §9)
  container/
    Dockerfile, start-container.sh, config.defaults.sh
    action.js                   wedge glue only
    lib/pipeline.js             preflight, processChange, dead letters, heartbeat, compactor
    lib/couch.js                the HTTP client
  USER-GUIDE.md  TECHNICAL.md  TESTING.md
shared/integration/digest.js    THE contract: resolve / fold / unfold / prune / compact / rollup
```

`shared/integration/digest.js` is pure — no clock, no database, no I/O. It is shared because a second
copy of a definition is a second answer, and because the worker and any future renderer must agree.

The Docker build context is the **repo root**, and the image mirrors the repo layout, so
`lib/pipeline.js`'s one relative require of `shared/integration/digest.js` resolves identically in the
container and under jest. One path, one answer.

---

## 4. The digest document

### ⭐ 4.0 TWO DOCUMENTS: the MASTER and the DELIVERED projection (2026-09-16)

A digest is stored as **two documents sharing one id**:

| | `digest:<level>:<nodeId>` in `<groupId>-integration` | `digest:<level>:<nodeId>` in `<groupId>` |
|---|---|---|
| name | the **master** | the **delivered** projection |
| holds | everything, including `contributions` | `rollup` + the delivery stamp, nothing else |
| reaches a device | ⛔ never — `_admin` only, does not replicate | ✅ yes, by the location pull axis |
| written by | `writeDigest(state, …)` | `deliveredDigest(master)` |

**WHY.** Measured on the rig 2026-09-16, before the split:

| digest | total | `contributions` | `rollup` |
|---|---|---|---|
| `digest:School:12210517` | 158 769 B | 153 718 B | 4 658 B |
| `digest:District:TZ540112` | 158 729 B | 153 718 B | 4 658 B |
| all 7 | 394 653 B | — | — |

`contributions` is the worker's own folding state and a coach reads none of it, yet **PouchDB
replicates WHOLE DOCUMENTS** — so every source row re-sent all 158 KB to every coach tablet over the
worst link in the system. After the split the same 7 digests deliver **20 485 B, 95% smaller**
(97% on the two large ones).

⛔ **`deliveredDigest` is an ALLOW-LIST, never a delete of known-bad keys.** A field added to the
master later must not reach a device because nobody remembered to strip it.

⛔ **Why the master is not simply left in the group database unsynced.** It would not match any pull
clause today — it has no `form.id` — but that is a guarantee resting on ABSENCE, which is the exact
shape of the `filterByLocation: false` leak in §7. The server-only database cannot replicate at all.
That is a structural property, not a property of the current configuration.

⚠️ **The group database is still read once per write**, for the delivered document's own `_rev`.
That is a rev lookup, not a master read; the conflict-union read (`{conflicts: true}`) belongs to the
state database alone. Asserted in `pipeline.spec.js`.

⚠️ **Existing digests need a one-off migration**, because the master read 404s and would restart the
fold from empty. Copy each group-database digest into `<groupId>-integration` verbatim, then overwrite
the group-database copy with its projection. Idempotent — a digest already carrying no
`contributions` is skipped. Script: `scratchpad/migrate-split.js`.

### 4.1 The master's fields

```
digest:<level>:<nodeId>                   e.g. digest:School:12210175
  collection:    'TangyFormResponse'
  form:          { id: 'integration-digest' }      required by the location pull clause
  type:          'integration-digest'
  schemaVersion: 1
  level:         'School'
  location:      { Region, District, Shehia, School }   FULL ancestry in the DESTINATION tree
  rosterOwned:   true                              device-read-only
  createdBy:     '<integration service profile id>'
  contributions: { '<period>:<inputId>:<teacherKey>': { …slot… } }
  rollup:        { node: {...}, teachers: [ {...} ] }
```

### 4.2 Sample: a delivered digest, as a coach tablet receives it

Read from the rig on 2026-10-29 (`digest:School:12210518` in the coach group database). Trimmed to two
of its four teacher rows, with teacher ids and labels replaced. Every other key and value is as stored.

```jsonc
{
  "_id": "digest:School:12210518",
  "_rev": "4052-…",
  "collection": "TangyFormResponse",
  "form": { "id": "integration-digest" },
  "type": "integration-digest",
  "schemaVersion": 1,
  "level": "School",
  "location": { "Region": "TZ54", "District": "TZ540112", "Shehia": "TZ5401122162", "School": "12210518" },
  "rosterOwned": true,
  "createdBy": "integration-service-profile",
  "rollup": {
    "node": {                                   // the whole school: every teacher row merged
      "teachers": 4,
      "evals": {
        "2026-09":  { "n": 12, "students": { "value": 8, "approx": true }, "avgPercentage": { "sum": 816, "n": 12, "value": 68 } },
        "2026-W39": { "n": 12, "students": { "value": 8, "approx": true }, "avgPercentage": { "sum": 816, "n": 12, "value": 68 } },
        "current":  { "n": 12, "students": { "value": 8, "approx": true }, "avgPercentage": { "sum": 816, "n": 12, "value": 68 } }
      },
      "reports": {
        "2026-09":  { "n": 8, "seconds": 55 },
        "2026-W39": { "n": 8, "seconds": 55 },
        "current":  { "n": 8, "seconds": 55 }
      },
      "usage": {
        "2026-09":  { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } },
        "2026-W39": { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } },
        "current":  { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } }
      },
      "profile": { "current": { "n": 4 } }
    },
    "teachers": [
      {                                         // a teacher with a profile and no activity yet
        "teacherKey": "<user-profile id A>",
        "label": "<teacher_no A>",
        "labels": { "profile": "<teacher_no A>" },
        "profile": { "current": { "n": 1 } }
      },
      {                                         // a teacher with activity
        "teacherKey": "<user-profile id B>",
        "label": "<username B>",
        "labels": { "reports": "<username B>", "usage": "<username B>", "profile": "<teacher_no B>" },
        "evals": {
          "2026-09":  { "n": 9, "students": { "value": 6, "approx": false }, "avgPercentage": { "sum": 583, "n": 9, "value": 64.77777777777777 } },
          "2026-W39": { "n": 9, "students": { "value": 6, "approx": false }, "avgPercentage": { "sum": 583, "n": 9, "value": 64.77777777777777 } },
          "current":  { "n": 9, "students": { "value": 6, "approx": false }, "avgPercentage": { "sum": 583, "n": 9, "value": 64.77777777777777 } }
        },
        "reports": {
          "2026-09":  { "n": 5, "seconds": 50 },
          "2026-W39": { "n": 5, "seconds": 50 },
          "current":  { "n": 5, "seconds": 50 }
        },
        "usage": {
          "2026-09":  { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } },
          "2026-W39": { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } },
          "current":  { "n": 3, "seconds": 4470, "days": { "value": 1, "approx": false } }
        },
        "profile": { "current": { "n": 1 } }
      }
    ],
    "meta": {
      "labels": {
        "usage": "Number of times app used", "usage.n": "Number of times app used",
        "evals": "Evaluations", "evals.n": "Evaluations",
        "evals.students": "Students Assessed", "evals.avgPercentage": "Score average",
        "activities": "Total activities", "activities.n": "Total activities",
        "reports": "Report views", "reports.n": "Report views"
      },
      "order": ["usage", "evals", "profile", "activities", "reports"]
    }
  }
}
```

How to read it:

- **Path to a figure:** `rollup.<node | teachers[i]>.<inputId>.<period>.<aggregate as>`. For example,
  `rollup.teachers[1].evals.current.students.value` is 6.
- **Period keys** are `current`, ISO weeks (`2026-W39`) and months (`2026-09`), as listed in the
  pipeline's `periods`. A pipeline that declares `rollingWeeks: [4]` or `rollingDays: [14]` also gets a
  `week4` or `day14` key beside them, with the same aggregate shape. This sample has neither, because
  it was last rewritten before those were declared on the rig. Not replayed yet.
- **`approx: true`** marks a `distinctCount` merged across teachers. The merge has the two counts, not
  the two id sets, so one student assessed by two teachers counts twice. Inside one teacher row it is
  exact.
- **`avg` keeps `sum` and `n`** beside `value`, so a node can merge two rows exactly.
- **A teacher with no activity** still gets a row, from the `profile` input alone.
- **`label`** is first-wins over the sorted slot keys (`digest.js` rollup), so it is often a username
  from `reports` or `usage`. `labels` keeps each input's own label; read `labels.profile` for the
  teacher number.
- **`meta`** carries the display names and order, so `<tangy-digest>` holds no vocabulary (§6).
- **The master copy** in `<groupId>-integration` has the same keys plus `contributions` (§4.0). It
  never reaches a device.

### Delivery — by `location`, not `accessUserIds`

`shared/sync/pull-selector.js` already builds `{ "form.id": …, "location.<level>": … }` per form from
the user's own pull-capable sync scope. So stamping the digest with the destination group's location
path delivers it to exactly the coaches scoped there.

This deletes three things: the resolver for "which coach owns this teacher", the hand-assembled
`accessUserIds` array (and with it a violation of the single-writer rule at
`server/src/access-user-ids/index.js:21-23`), and re-pointing a coach as a pipeline concern.

Because the digest carries its **full** ancestry, a district-scoped coach matches the district rollup
*and* every school digest beneath it, while a school-scoped coach matches only their own. Drill-down
for free; the coach's sync scope depth selects the grain.

⛔ The `forms.json` entry **must** set `filterByLocation: true`. With it false the clause degrades to a
bare `{form.id}` and every coach pulls every school. Nothing fails loudly. Pinned by
`server/src/security/pull-scope-integration-digest.spec.js`, which asserts the leak exists so the
setting is a tested fact.

### `rosterOwned: true` — device-read-only

The live push filter is `isPushableDoc` (`push-doc-filter.ts`), which refuses `_design*`, `localPurge`
and `rosterOwned`. Without the flag every recipient device offers the digest back, and
`validate-doc-update.js` *accepts* a change that leaves `createdBy` untouched — so a coach's tablet
could add a colleague to a field and that colleague would pull a cross-group digest. No client change
is needed; the flag alone does it, and it is also why the worker writes as admin.

⚠️ `rosterOwned` is semantically overloaded — the refusal text says "maintained by the roster import",
which is wrong for a digest. Accepted; noted where the message lives.

### ⛔ No `classId`, anywhere top-level

`isStampable` (`access-user-ids/reconcile-responses.js`) claims any `TangyFormResponse` that names a
class and recomputes `accessUserIds` — including writing an empty array as a deliberate revocation.
That is the two-writer hazard behind findings 90 and 101.

The digest excludes itself **structurally**: `isStampable` ends in `!!classIdOf(doc)` and the digest
carries no `classId` and no `metadata.studentRegistrationDoc.classId`. Class information stays nested
under `rollup.teachers[].classes[]`, where `classIdOf` cannot see it.

The platform edit originally planned (adding the type to an exclusion array) is **withdrawn** — it
would have been a hardcoded module name in platform code. Replaced by `is-stampable.spec.js`, which
builds the digest through the real writer path and was proved to bite by adding a `classId`.

---

### 4.9 ⭐ `subgroupBy` — the SECOND partition dimension (2026-09-16)

`partitionBy` answers *whose row is this* and yields one row per teacher. `subgroupBy` cuts each of
those rows again by a value on the source document, so "average result for girls vs boys" is one
pipeline, not two.

```jsonc
"partitionBy": { "by": "location", "level": "teacher", "fallback": "createdBy" },
"subgroupBy":  { "field": "input:sex" }
```

- **It is a FOURTH slot-key segment**, `<period>:<inputId>:<teacherKey>:<subgroup>`, emitted ONLY when
  configured. Existing three-segment keys keep parsing and folding unchanged. `canonicalKey` forbids a
  colon in every segment, so the split stays unambiguous.
- **The rollup gains `subgroups`** on both `node` and each teacher row, each holding the same
  `<inputId>.<period>` shape as its parent. Alias periods (`week`, `month`) resolve inside them too.
- ⛔ **Ungrouped totals are MERGED, never assigned.** With the dimension on, several slots share one
  (teacher, input, period) and differ only by subgroup; assigning would report whichever sorted last
  and silently drop the rest. Turning `subgroupBy` on must not move a number that was already being
  reported — that invariant has its own spec.
- ⛔ **A row with a missing or unsafe value goes to `unassigned`, never dropped.** Dropping it would
  make the subgroups stop summing to the whole with nothing to show for the difference.
- ⚠️ **`distinctCount` becomes approximate once it merges across subgroups**, because merging has the
  two counts and not the two id sets. This is NOT new: the same approximation already applied whenever
  a node merged across two teachers. It is flagged in the data as `approx: true`, and inside a single
  subgroup it is exact again. Specced both ways.

## 5. Slots, periods and boundedness

Slot key: `<period>:<inputId>:<teacherKey>`. Period is `current`, an ISO week (`2026-W37`) or a month
(`2026-09`). Secondary dimensions go in the slot key via `partitionBy`, **never** in the document id.

⛔ **A STORED period and a PUBLISHED period are not the same vocabulary.** `contributions` holds only
the three above. `rollup` additionally publishes *derived* cells, computed at fold time from the
`asOf` argument and never stored twice: `week` and `month` alias the current ones, and `week<N>` is a
rolling window (§6). A reader asks for any of them by name; nothing in the document tells the two
kinds apart, and nothing has to.

A slot's value nests its sources by source document id:

```
{ period, inputId, teacherKey, label, sources: { <docId>: { rev, at, values } } }
```

Nesting rather than a flat cell is what makes a repeat delivery free: CouchDB's own `_changes`
documentation requires a consumer to tolerate the same change twice. Replay overwrites one entry;
a delete removes one entry; `avg` keeps `{sum, n}` so nothing is pre-averaged.

Boundedness matters because PouchDB replicates **whole documents** over the worst link in the system:
an unbounded `contributions` map re-transfers the entire history to every tablet on every change.
Three mechanisms, in order of aggression:

| | What it does | Trigger | Loses |
|---|---|---|---|
| `prune` | deletes whole slots outside the retention window | `retain: { week: 8, month: 12 }` | ⛔ everything in that slot, numbers included |
| `compact` (slot) | keeps the computed cell, drops `sources` | `afterWeeks` (4), `maxSources` (200) | the row list only |
| `assertUnderMaxBytes` | refuses and dead-letters | `maxDocBytes` | nothing — it stops |

### Slot compaction

Safe for `rollup` for one specific reason: **every aggregate stores its fold intermediate**, not a
finished number (`avg` → `{sum, n}`, `distinctCount` → `{value, approx}`, `rate` →
`{numerator, denominator}`), so `mergeAggregate` folds a compacted cell into a coarser total exactly as
it folds a live one. That design choice is what makes compaction possible at all.

A week ends on its **Sunday**; keying off the Monday would compact a week still being written to.
`maxSources` is the only bound that reaches a `current:` slot, which never prunes and never ages out.

⛔ A compacted slot **cannot be re-folded**. `fold` and `unfold` both refuse with `slot-compacted`.
Adding a late row to a stored total would double-count the first time CouchDB handed the same change
over twice. Refusing is loud and the change is replayable by document id. The slot keeps an 8-hex
FNV-1a fingerprint per source so it can still answer "was this row mine?" — without that, one
compacted slot froze deletion document-wide.

### Database compaction — a different thing

`createCompactor` + `couch.compact()` POSTs `_compact`. It is **per database**, never per document,
and rewrites the whole destination group file. Opt-in per definition:

```jsonc
"compactDatabase": { "enabled": true, "minRatio": 2, "everyHours": 24 }
```

**Off by default, on purpose.** CouchDB 3's smoosh already auto-compacts any shard at file/active ≥
2.0 and it was never broken here — only starved (§7). This exists for installs where smoosh is not the
answer. Throttled on `marker.compaction.at`; never throws.

---

## 6. The pipeline definition

Stored as a document in the server-only `<groupId>-integration` database
(`createServerOnlyGroupDatabase(groupId, '-integration')`) — `_admin` only, never replicated to a
device. The worker reads its pipeline list from there each cycle, so a definition change is live on
the next poll with no image rebuild.

```jsonc
{
  "_id": "integration-pipeline:coach-school-digest",
  "type": "integration-pipeline",
  "enabled": true,
  "source":      { "groupId": "group-a3a2…" },      // group id ONLY — never a URL, never a credential
  "destination": { "groupId": "group-7636…", "formId": "integration-digest" },
  "output":      { "kind": "digest" },              // anything else REFUSES, at route and worker
  "correlate":   { "by": "location", "levels": ["School"] },
  "partitionBy": { "by": "location", "fallback": "doc:createdBy", "labelField": "input:username" },
  "periods":     ["current", "week", "month"],
  "rollingWeeks": [4],                              // ⭐ 2026-10-20 — publishes a rolling `week4` cell
  "locationLevels": ["Region", "District", "Shehia", "School"],
  "retain":      { "week": 8, "month": 12 },
  "compact":     { "afterWeeks": 4, "maxSources": 200 },
  "inputs": [
    { "id": "usage", "match": { "doc:type": "usage-log" },
      "where": { "doc:eventType": "session", "doc:complete": true },
      "aggregate": [ { "fn": "count", "as": "n" },
                     { "fn": "sum", "field": "input:seconds", "as": "seconds" },
                     { "fn": "distinctCount", "field": "input:localDate", "as": "days" } ] },
    { "id": "profile", "match": { "doc:type": "response", "doc:form.id": "user-profile" },
      "partitionBy": { "fallback": "doc:_id", "labelField": "input:teacher_no" },
      "periods": ["current"],
      "aggregate": [ { "fn": "count", "as": "n" } ] }
  ],
  "transform": null
}
```

The live pilot definition (`coach-school-digest`, verified on the rig 2026-10-19) carries **seven**
inputs, not two: `usage` (sessions), `lessons` / `activities` / `other` (`activity-view` split by
`input:tag`), `reports` (`report-view`), `evals` (`student-log`), and `profile`. They share one
document and one grain; only the `where` clause differs.

### ⭐ Per-input `partitionBy` and `periods` (2026-10-19)

An input may override the pipeline's `partitionBy` and `periods`. An input that sets neither inherits
both, so **every definition written before this is unchanged**.

Both exist because a **dimensional** input — one that supplies an attribute rather than a measurement —
obeys different rules from a measured one:

- `partitionBy` **per input.** A `usage-log` is attributed to whoever wrote it (`doc:createdBy`, the
  teacher's own profile GUID). The `user-profile` response that resolves that GUID to an employment
  number is attributed to the **roster import** — 301 of 302 on the rig — so it must key on its own
  `doc:_id`. One pipeline-wide rule cannot express both, and the failure is silent: all 302 profiles
  collapse into a single `roster-import` row.
- `periods` **per input.** `periodsOf` demands a timestamp as soon as `week` or `month` is wanted, and
  a `user-profile` has none. Measured on the rig: every touched profile dead-lettered as
  `undatable-source-doc` and the digest gained zero profile slots. An employment number is not a
  weekly figure; `"periods": ["current"]` is the whole fix.

A dimensional input's label reaches the reader through `rollup[].labels[inputId]`, **not** `row.label`
— `row.label` is first-wins over sorted slot keys, so with inputs `evals`, `profile`, `usage` the
profile's label could never win. The master held the employment number and the delivered row did not.

### ⭐ Rolling week windows — `rollingWeeks` (2026-10-20)

`rollingWeeks: [4]` publishes a `week4` cell beside `2026-W43`, covering the last four ISO weeks with
the current one included. Several sizes may be declared; each becomes its own `week<N>`.

It exists because the two stored windows both fail the question a coach actually asks. The current ISO
week is too short to show a pattern, and a **calendar** month collapses to near-zero on the first of
the month — precisely when a coach is least likely to believe the figures.

⛔ **THE WINDOW IS FOLDED FROM THE UNION OF ITS SLOTS' SOURCE ROWS, NOT FROM THEIR WEEKLY CELLS.**
This is the whole correctness argument. Four weekly cells each reading `students: 1` fold to `4`, and
`mergeAggregate` can only mark that an upper bound (`approx: true`) because the raw sets are not
carried up. Aggregating the sources instead counts each student **once**, so a distinct count is true
over the window rather than merely plausible. Verified on the rig 2026-10-20: `evals.week4` for
teacher `990003` reads `students: { value: 4, approx: false }`.

The one case that degrades: a slot old enough to have been **compacted** kept the cell it produced and
dropped its sources (§5), so its share of the window can only be folded. A window reaching back past
the compaction horizon therefore comes back `approx: true` — approximate **and saying so**, which is
the contract. `digest.spec.js` asserts both the exact case and the compacted one.

Requires `asOf`, for the same reason the `week`/`month` aliases do: a rolling window is a question
about *now*, and `rollup` never reads the clock itself. Not extended to `subgroups` — no caller.

Retention is the real bound: `retain.week` must be at least `N` or the window silently covers fewer
weeks than it names. The pilot keeps 8.

### ⭐ Rolling day windows — `rollingDays` (2026-10-29)

`rollingDays: [14]` publishes a `day14` cell: the rows dated in the last fourteen days, cut on each
row's own instant rather than on whole weeks. It is the window Teach's due rule is written in — a child
is due once their last assessment is `testingDueDays` (14) or more days old — so `current` minus
`day14` is the coach's "Due for testing" counted the teacher's way. Measured mismatch that motivated
it: Teacher_47 read 8 due on the tablet, the coach read 4 off `week4`.

- `resolve` stamps the row's instant as `source.on` (from `instantOf`) when a day window is declared,
  and only on a dated input. Without `rollingDays` nothing is stamped and digests are byte-identical.
- A row folded before the window was declared has no `on` and is left out, which over-states "due"
  until a **replay** stamps it — reset the worker's `sequence` in `state.json` to `0` (§ USER-GUIDE
  *Replaying*). After 14 days the window is complete without one.
- A **compacted** slot reaching into the window makes it unknowable, so the window is not published.
- `14` is copied from Teach, not read from it: a group that changes `testingDueDays` changes this too.
- Still a floor: a child never assessed has no rows and is not counted, where Teach counts them due.

### ⭐ `label` and `rollup.meta` — the reader holds no vocabulary (2026-10-19/20)

An input, and any aggregate inside it, may carry a `label`. `metaOf(pipeline)` collects them into
`rollup.meta`:

```jsonc
"meta": {
  "labels": { "evals": "Evaluations", "evals.n": "Evaluations",
              "evals.students": "Students Assessed", "usage.n": "Number of times app used" },
  "order":  ["usage", "evals", "profile", "lessons", "activities", "other", "reports"]
}
```

Keyed both as `<inputId>` and `<inputId>.<as>`; `order` is the definition's own input order, so a
screen never has to invent one. An unlabelled measure is **absent**, not `""` — a reader can then
tell "nobody named this" from "named it the empty string" and fall back to the raw id, which is the
visible cue to add a label.

This is why `<tangy-digest>` (§9.5) needs no edit when a pipeline gains an input. A screen that
hardcodes "usage means Sessions" has to be released every time the definition changes, and until it
is, the new figure sits in the document and nowhere on screen.

⚠️ A label is rendered through `window.t`, so an English label with no key in the group's
`translation.sw.json` renders **English inside the Swahili form**. Either add the key, or — for a
single-language group — put the translated string in the label itself; `window.t` returns its argument
unchanged when no key exists. Captions are definition data, so either way it is a PUT, never a release.

### ⛔ The grain and the coach's sync scope must agree

`shared/sync/pull-selector.js:185` takes `locationConfig.value.slice(-1)` — **only the deepest node of
a coach's sync scope becomes the pull clause**, as `{"location.<Level>": <value>}`.

So a scope at District pulls the District digest *and* every School digest beneath it, because each
School digest stamps its full ancestry. But a scope **deeper than the grain** — a coach scoped at
`Teacher`, with a pipeline at `School` — produces `location.Teacher`, which no digest carries, and
pulls **zero, silently**. Nothing fails; the coach just sees nothing.

Scope coaches at or above `correlate.levels`, never below.

### Pre-flight: what refuses, and what only warns

| check | effect |
|---|---|
| `no-enabled-pipeline`, `output.kind` not `digest`, `paid-allowance-not-unlimited` | **refuse** |
| `level-not-on-destination-list` — `correlate.levels` names a level the destination list has no | **refuse** |
| `location-levels-disagree-with-destination` — the two level vocabularies differ | ⚠️ **warn only, since 2026-10-19** |

The last one was a refusal and that was wrong. Two lists disagree legitimately: the coach list carries
a `Teacher` level *below* this pipeline's School grain (a coach picks a teacher; a teacher app has no
such location at all), and it may list schools the teacher app does not cover. Refusing on the
vocabulary stopped a pipeline that delivers perfectly well.

The control that actually protects delivery is per-contribution and data-driven —
`node-not-on-destination-location-list` compares the ids the data **produced** against the
destination's list and dead-letters the undeliverable ones individually. The startup comparison was a
cruder proxy for the same risk. The warning is logged once per batch process and written nowhere: a
warning that cost a document write would be a write per batch, which is the closed loop of §7.6.

⭐ **The definition names a group id, never a URL or a credential.** The worker maps group id → CouchDB
endpoint from its own environment. That is what keeps the UI credential-free.

### `match` — the source form

`match` is the same clause language as `where`, with field references `doc:<path>` (the default, so a
bare `form.id` works) and `input:<name>`. Several digests over different forms = several `inputs[]` in
**one** pipeline, each with its own `aggregate[]`, namespaced by `inputId` in the same document.

### `output.kind`

Defaults to `digest`; anything else is **refused at two layers** — the authoring route and the
worker's preflight. The owner's second pipeline kind ("alter an input on another form") is named and
refused, not designed.

### The three authoring tiers

| tier | what the UI does | status |
|---|---|---|
| 1. declarative mapping + aggregation from a fixed allow-list | **built** — it is data, not code |
| 2. choose which *deployed* transform runs | not built |
| 3. user-written JavaScript the worker executes | ⛔ **refused** |

Tier 3 stays refused until the capability broker mints scoped tokens: the worker holds CouchDB admin
for two groups, so browser-authored code there is remote code execution as admin across a
group-isolation boundary. Tier 1 also *buys* something tier 3 would destroy — every allowed function is
order-independent by construction, so the UI cannot author a rollup that violates the load-bearing
invariant. Free-form code can, and would, on the first author who writes "latest wins".

---

## 7. ⛔ Defects that green specs missed — do not reintroduce

Every one of these passed a full suite and failed on the rig.

1. **wedge's `prepare()` only records its options when reading `state.json` throws.** Mount the state
   **directory**, never a pre-created file.
2. **Node's `fetch` refuses a credentialed URL.** `couch.js` sends `Authorization: Basic` instead.
3. **Git Bash rewrites POSIX paths in docker arguments.** `MSYS_NO_PATHCONV=1`.
4. **`canonicalKey`'s 64-character cap refused every ~95-character `student-log` id** — hence
   `canonicalSourceDocId`. And `resolve` must match inputs **before** placing them.
5. **The editor's module host drops inline scripts and `<head>` styles.** See §9.
6. **⛔ THE HEARTBEAT FEEDBACK LOOP.** `couchdb-wedge`'s `Subscribe.js` does
   `exec(subscribe-worker-batch.js)` — a **separate child process per batch** — and
   `subscribe-worker.js:54` does `require(actionPath)` unconditionally *before* the `_changes` query.
   So module-scope state dies each batch and `setInterval` never fires. A closure throttle therefore
   never engaged: every batch wrote the marker, and because the source group **is** the destination
   group on this pilot, that write was itself a change in the subscribed feed. Closed loop at ~4
   writes/second, marker at rev 28150, ~345k revisions a day.

   The second-order damage was worse than the churn: smoosh enqueued the shard every five minutes,
   started compacting, and logged `Compaction file still behind main file. Retrying.` forever —
   compaction cannot catch a database moving that fast. The file sat at **4.86× active (93 MB vs 19
   MB)** and looked exactly like "auto-compaction is disabled". It was not. It was starved.

   Fixed by throttling on `marker.status.endTime`. Rate fell to 1/minute and smoosh converged unaided:
   93 MB → 54 MB, ratio → 2.85, no manual `_compact`.

   **The general rule: state that must outlive a batch belongs in a document.** Module-load code is the
   one per-batch hook that also runs when the worker is caught up, which is exactly when liveness
   matters.

### ⛔ Self-subscription

On this pilot source group === destination group, so **the worker's own writes re-enter the feed it
reads**. The marker and the digests are skipped as source rows, with regression specs. Check this for
every new write the worker makes. It is why dead-letter review documents go to the
`<groupId>-integration` database and not the group database.

---

## 8. HTTP surface

Mounted at `/api/:group/integration`, behind `isAuthenticated` + `express.json()`.

| route | destination group needs | source group needs |
|---|---|---|
| `GET /status` | `can_read_integration` **or** `can_configure_integration` | — |
| `GET /dead-letters?limit=&skip=` | same | — |
| `PUT /pipelines/:id` | `can_configure_integration` | `can_access_data` |
| `DELETE /pipelines/:id` | `can_configure_integration` | `can_access_data` |

`user1` / super-admin bypasses both.

### ⛔ The dual-group rule

`permitOnGroupIf` reads **only the route's own group**. A group named in the request body is covered by
no middleware, so the source check is an **explicit call in the handler**:
`holdsGroupPermission(req.user, sourceGroupId, 'can_access_data')` — `routes.js:109` on PUT, and
`routes.js:139` on DELETE, where it reads the source from the *stored* definition because a delete
carries no body.

This is the real control. Authoring a pipeline is how a caller grants themselves another group's data.
Both a refusal spec and an **admit** spec exist, per the standing rule that a control which crashes
passes every refusal test ever written.

**Read is destination-only, deliberately.** A destination admin must be able to audit what their own
group receives without holding source access, or inbound links are unauditable by the people they land
on. What it discloses is a group id and a field list — wiring, not data.

### Dead-letter listing

Ten per page, newest first, `skip`/`limit` (limit capped at 100). `_all_docs` descending over the
`dead:` range — the id leads with the timestamp, so newest-first needs no view and no design document.
Asks for `limit + 1` so `hasMore` needs no count query.

⛔ The **document** carries id, reason, pipeline and detail — **never the source body**. A caller with
`can_read_integration` here may hold no access to the source group, and the body would be precisely the
data the dual-group write check exists to gate. The worker keeps the full body in a
container-local file.

> ponytail: skip paging. Swap to a startkey bookmark if a group ever holds thousands.

---

## 9. ⛔ The module-host UI contract

The editor's module host injects `body.innerHTML` and re-runs **only scripts carrying a `src`**.
Consequences, all measured:

- an **inline `<script>` never runs**;
- a `<style>` in `<head>` is **dropped** — styles must live in the body;
- the bundle loads **once per session**, so the page must be a **custom element**, not a script that
  runs on load;
- the browser path is `/#/groups/<groupId>/modules/<moduleId>`, not `/editor-modules/...`.

Still owed: a ~15-line spec pinning this. Today it is prose here and in `CLAUDE.md` and enforced by
nothing.

### ⛔ An HTML comment in a form definition is destructive

Opening a form in the editor round-trips it through the form parser, which **drops the comment and
everything after it inside the same `<template>`**. Measured 2026-09-16 on
`integration-digest/form.html`: both `tangy-input`s vanished and `category` came back as the string
`"null"`. Never put `<!-- -->` in a `form.html`; put the note in the JS that installs it. Rule recorded
at `CLAUDE.md:138`.

### 9.5 ⭐ `<tangy-digest>` — reading a digest on a coach form (2026-10-19, reworked 2026-10-20)

`client/tangy-digest.js` is a `tangy-form` input the coach's own form carries. It reads the
delivered digest off the device, shows one period's figures for the teacher the coach picked, and
pre-selects a Yes/No answer the coach can override. The answer and the evidence that was on screen are
both serialised.

**Authoring.**

```html
<tangy-digest name="app_usage" label="Je, mwalimu anatumia Tangerine:Teach?"
                    period="week4" period-label="Wiki 4 zilizopita"
                    hint-text="Taarifa hizi zinatoka kwenye kifaa cha mwalimu…"
                    show="evals.students,evals.n,evals.avgPercentage,usage.n,activities.n"
                    location-input="teacher">
  <option value="1">Ndiyo, ametumia</option>
  <option value="0">Hapana, hajatumia</option>
</tangy-digest>
```

| attribute | what it does |
|---|---|
| `period` | which digest cell decides the suggestion and is shown — `week`, `month`, `current`, or a rolling `week<N>` the pipeline declares (§6) |
| `periods` | the period **picker**'s menu, e.g. `week,week4,month,current`. Empty means no picker, which is every form authored before it existed. `value\|My words` names one in this form's language; otherwise the name goes through `window.t`. ⛔ Switching re-reads the row **already on the device** — no fetch, no pipeline change — and is hidden on a completed response, whose figures are a snapshot. The chosen window is saved: `period` is in `_props` |
| `period-label` | what to call that period on screen when there is **no** picker. ⛔ **Verbatim, not through `window.t`** — authored per form. A rolling window with no label now falls back to `periodLabelKey`, which reads the count off the key itself (`week4` → `the last 4 weeks`, `week2` → `the last 2 weeks`), so it never assumes the pipeline's `rollingWeeks` |
| `hint-text` | a line between the question and the figures, the slot `tangy-input` puts its own hint in (`tangy-input.js:197`). Also verbatim |
| `show` | comma list of `inputId` (its count) or `inputId.measure`, picking **and ordering** the figures. Empty shows everything the digest carries, in `rollup.meta.order`. A key the digest no longer carries is dropped, so a form outlives a pipeline that loses an input |
| `location-input` | the `tangy-location` carrying school and teacher. Optional — found by shape otherwise |
| `target` | another input in the **same item** to mirror the answer into |
| `overdue` / `overdue-period` | `overdue="evals.students"` derives "Due for testing" as `current` minus a window; `overdue-period` names that window (`day14`, from `rollingDays`) so the rest of the card can stay on `period`. Empty means `period` |

`period-label` and `hint-text` are verbatim on purpose: they are authored per form, so the Swahili
form carries the Swahili sentence and **no translation key has to exist**. That is what let the 2026-10-20
round ship without a second release for translations.

**⛔ ONE prop holds every figure.** `digestCounts` is a flat row keyed `inputId.measure`
(`{"usage.n": 5, "evals.students": 4, "evals.avgPercentage": 94.15…}`). It cannot be one prop per
category, because `getProps` reads `this.constructor._props` (`html-element-props.js:16`) — a **class
static**, identical for every instance, so a per-form list is impossible by construction. It records
everything **found**, not only what `show` displayed: a figure left off the screen is still evidence of
what the device knew when the coach answered. `digestUsage`…`digestStudents` are still written
alongside for one release so saved responses keep their shape.

**Rounding is display only.** Figures render through `Math.round(n * 100) / 100`, trailing zeros
dropped. `digestCounts` keeps the full number — it is what a reviewer checks against the digest
document, and rounding it would make the two disagree. Only an `avg` aggregate is ever fractional.

**The suggestion counts `.n` ONLY.** Summing `seconds` or an average would suggest "used" for a teacher
whose every count is zero. Today the threshold is hardcoded `total > 0` and the option values `'1'` /
`'0'`, so an authored `<option>` must use those values. `suggest-when` / `suggest-values` attributes
were offered and not built.

**⛔ AND A MISSING PERIOD SUGGESTS NOTHING AT ALL (2026-10-21).** `readRow` returns `hasPeriod`, true
once any input yielded a cell for the asked-for period. With no cell anywhere, `suggested` is `''` —
the absence of an answer, not an answer — `digestFound` is false, and the summary shows the
empty-state line rather than an empty grid.

`total` cannot carry this: it is `0` both for "counted none" and for "nothing to count", and the
difference is a coach's screen saying a teacher did not use the app. MEASURED on the rig 2026-10-20,
before the fix: a device holding `digest:School:12210517` at `_rev 776` — one revision older than the
definition that added `week4` — showed an empty grid with **"Hapana, hajatumia" already ticked** for a
teacher with 15 evaluations. The row was there; the period was not. Every tablet behind on syncing hit
this, as did any form asking for a period its pipeline does not publish.

A period that IS carried and counts zero still suggests No. That is a real measurement — the teacher
had the app and did not open it — and the spec asserts both halves.

**How it gets onto a device.** `index.js`'s `groupNew` copies `client/` into
`/tangerine/groups/<group>/client/modules/` and writes `alternative-scripts.js` as a generated ESM
manifest importing everything there.

- ⛔ **Plain ESM, because nothing builds this path.** `release-pwa.sh` only copies the group's
  `client/`; the webpack build that produces `custom-scripts.js` runs on an **APK** release only. A
  file here is served exactly as written.
- ⛔ **`custom-scripts.js` is not available to us** — all eight content sets emit it from their own
  build and would erase anything written there. `alternative-scripts.js` is generated by nothing in
  this repo, which is what makes it safe to own.
- ⛔ **The file is not ours alone.** Measured on the rig: four groups already had one, and one held
  1091 bytes of hand-written kiosk code. Real content is **moved** into `./modules/group-local.js` and
  keeps running; the 297-byte placeholder three groups carry is comments only and is dropped.
- `client/index.html` and `editor/src/index.html` both load it, so one copy registers the element on
  the tablet **and** on the form-editor page.

**The join.** The coach's `Teacher` location node id is an employment number; the digest row carries
it at `rollup.teachers[].labels.profile`. That single match is what the whole feature rests on — hence
the `profile` input and the per-input rules above. No match means the whole-node figures, never another
teacher's.

**Finding the location by shape, not by name.** The coach form's location input is named `teacher`,
not `location`. The element reads a named input when configured and otherwise searches the form state
for the location **shape**; a hard-coded name has broken here before (`coach-summary.js:140`).

**Translation, as it now stands.** `window.t` is `r => window.translation[r] || r` — it returns its
argument unchanged when no key exists, which is why a missing key renders English rather than blank.
Three routes, in order of cost:

1. **Captions** come from `rollup.meta.labels`, so they are definition data — a PUT, no release. Six
   English labels and their Swahili keys were added on 2026-10-20 (`Number of times app used`,
   `Total activities`, `Report views`, `Lesson views`, `Other`, `Evaluations`).
2. **`hint-text` and `period-label`** are authored per form and rendered verbatim — no key at all.
3. The element's **built-in strings** come from the module itself, in
   `client/digest-translations.js` — `fr`, `es_gt` and `sw` as of 2026-11-05. Thirteen keys: the four
   period names (`this week`, `the last 4 weeks`, `this month`, `in total`), the four window notes
   (`Monday to today`, `From Monday 3 weeks ago to today`, `From the 1st of the month to today`,
   `Everything up to today`), the select's `aria-label` `Period shown`, `Teacher`, `This school`,
   `No usage figures have reached this device yet.` and `Due for testing`.

   ⭐ **The module owns these words, not the group.** A group's `translation.<code>.json` is the whole
   app's dictionary and nothing merges a module into it, so before 2026-11-05 a digest string was
   translated only where the group happened to hold the key — enable integration on a second group
   and every string above rendered English there. The file ships with the module and reaches the
   group through the same `fs.copy` as the element (`index.js:91`), so a new group needs no
   translation work and no group content change.

   ⛔ **The group still wins.** `t()` asks `window.t` first and reads the module dictionary only when
   the app hands the key back unchanged, so a group that wants different words keeps them by putting
   the key in its own file. The language comes off `<html lang>` (`app.component.ts:255`); in the
   form editor there is none, so these render English there, as they always did. The thirteen keys
   were **removed** from this group's `en`, `sw`, `fr` and `es_gt` files on 2026-11-05 so one place
   owns them.

   ⛔ A rolling window's name is **built**, not looked up whole: `the last <n> weeks`. Configure
   `rollingWeeks: [6]` and the key `the last 6 weeks` must be added to `digest-translations.js`, or
   it renders English.

### ⛔ Do not register this element as its own editor widget

`window.tangyFormEditorWidgets.define(TAG, TAG, Klass)` — widget name **equal to** `claimElement` — is
destructive. The editor's `wrap()` makes the widget element the **parent** of what it claims, so the
element is nested inside itself, and the widget's own `render()` (`this.innerHTML = …`) then deletes
the authored element together with its `<option>` children. An element no widget claims is wrapped in
`tangy-box` and survives a round trip intact.

The editor's "Insert here" palette is a hardcoded Polymer template and does **not** read
`window.tangyFormEditorWidgets`, so registering buys no palette entry either. Hand-edit the form.

---

## 10. Configuration

Split by **secrecy**, not by location. The two containers share no filesystem, so there is no path to
guard.

**Non-secret** — pipeline definitions: documents in `<groupId>-integration`, written by the screen,
live on the next poll.

**Secret** — the two credentialed CouchDB URLs: only in the wedge's gitignored `config.sh` on the host,
injected by `-e`, `chmod 600`. ⚠️ `state.json` is **also a credential file** — wedge writes the full
credentialed URL into it. Never copy it off the host, never attach it to anything.

| variable | default | meaning |
|---|---|---|
| `T_INTEGRATION_CONTAINER` | `false` | does the worker run on this host |
| `T_INTEGRATION_PROCESS_NAME` | `tangerine-integration` | container name; one per (pipeline, source) |
| `T_INTEGRATION_SOURCE_URL` | — | credentialed URL of the source database |
| `T_INTEGRATION_DEST_ENDPOINT` | — | credentialed CouchDB endpoint for the destination |
| `T_INTEGRATION_DEST_GROUP` | — | destination group database name |
| `T_INTEGRATION_TZ_OFFSET_MINUTES` | `0` | week/month boundary timezone; 180 = EAT |
| `T_INTEGRATION_RETRY_TIMEOUT_MS` | `60000` | delivery retry budget before a dead letter |
| `T_INTEGRATION_SERVICE_PROFILE_ID` | `integration-service-profile` | `createdBy` on every digest |
| `T_INTEGRATION_HEARTBEAT_INTERVAL_MS` | `60000` | minimum gap between marker writes |
| `T_INTEGRATION_DEAD_DIR` | `/data/dead` | dead-letter files |
| `T_INTEGRATION_IDENTITY_PATH` | `/data/source-identity` | source `instance_start_time` guard |
| `T_COUCHDB_CONTAINER_NAME` | `couchdb` | main `config.sh` value; the worker links this container as host `couchdb`, so URLs always say `couchdb:5984` |

⚠️ **Two upgrade verbs, and the runbook must say both.** `./start.sh` *pulls* the Tangerine image and
recreates the rig; the wedge *builds locally*. Upgrading Tangerine does not upgrade the worker.

Bounce only the worker with `bash server/src/modules/integration/container/start-container.sh` (it
builds, then runs). A stuck pipeline must never cost tablets their sync.
