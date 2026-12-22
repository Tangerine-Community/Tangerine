# Roster — importing schools, teachers, students and classes

How to load a school system's roster into a Tangerine® group, what each import does, and how the whole
thing hangs off the group's two **location lists**.

This is the operator's guide.

---

## What the roster module gives you

- Bulk import of schools, teachers, students and classes from flat files (CSV/XLSX), with a dry run first.
- A **monitor** that tells you whether the data will actually reach teachers' tablets.
- A **read API and an export** in OneRoster shape, so another system can consume the same roster.
- Period close — ending a school year or term without deleting anything.

It is a server module, enabled per deployment with `T_MODULES`. Its editor screens appear on a group's
**Group Configuration** and **Group Data** pages as a Roster card, once the module is enabled for that group.

### Permissions

| Permission | Grants |
|---|---|
| `can_view_roster` | The monitor, the browse screens, the export. Reads the whole student roster of a district — worth separating from the ability to change it. |
| `can_import_roster` | Every import, plus the location-list merge. |

The site superuser (`T_USER1`) always passes. Compose a "Roster manager" role from these like any other role.

---

## The two lists everything hangs off

Nothing in the roster resolves without them. Both are JSON files in the group's client content; both use the
same format and the same merge algorithm; they differ in what they describe and where they get stamped.

| | Geographic location list | Class curriculum list |
|---|---|---|
| File | `location-list.json` | `locations/class-curriculum-list.json` |
| Answers | *Where is this record?* | *What is this class taught from?* |
| Example levels | `Region → District → School` | `Grade → Group → Subject` |
| Stamped onto | `doc.location` | the class doc's `curriculum` input |
| Built by | the **Schools** import (`POST /schools`) | authored by hand / with the content set |
| Missing ⇒ | every import fails to resolve a school | the class import refuses the batch |

In the container both live under `/tangerine/client/content/groups/<groupId>/`. On a host install that is the
bind-mounted `data/groups/<groupId>/client/`. Anything dropped into the `locations/` folder that has both
`locationsLevels` and `locations` is **auto-discovered** as a list — there is no registration step — and the
client serves that whole folder to tablets at `./assets/locations/`.

### 1. The geographic location list

The level names above the school are **whatever your deployment uses** — Region, County, Province, District,
Ward, Zone, Cluster.

**The level that holds the schools must be named exactly `School`** (case-sensitive) in a group that imports
students and classes. The class import finds a school's children by `location.School`, and the starting-group
counts and the OneRoster export read the same key. With another name the import still creates the classes but
enrols nobody. Set it before the first import: a stored record keeps the level name it was saved with.

```json
{
  "id": "location-list",
  "name": "National Location List",
  "locationsLevels": ["Region", "District", "School"],
  "locations": {
    "REG-01": {
      "id": "REG-01", "label": "Northern Region", "level": "Region", "parent": "root",
      "children": {
        "DIS-014": {
          "id": "DIS-014", "label": "Riverside District", "level": "District", "parent": "REG-01",
          "children": {
            "SCH-01402": {
              "id": "SCH-01402", "label": "Hillcrest Primary", "level": "School",
              "parent": "DIS-014", "children": {},
              "metadata": { "sisId": "10240187" }
            }
          }
        }
      }
    }
  }
}
```

A node carries only `id`, `label`, `level`, `parent`, `children` and `descendantsCount`. **Everything
imported from your file — the ministry code, ownership, GPS — lands under `metadata`**, never on the node
itself.

**`metadata.sisId` is the key that matters.** It is what `GET /schools` emits as `sourcedId`, and it is what
every later import matches a school by (falling back to the node `id` if there is no `sisId`). Matching is
**within one level only**: a school code does not resolve at District level.

**How a record points back at it.** `doc.location` holds the list's *level names* as keys and *node ids* as
values:

```json
"location": { "Region": "REG-01", "District": "DIS-014", "School": "SCH-01402" }
```

so the list is the routing map for sync as well as a reporting dimension. Non-geographic scope keys
(Year, Grade, Section, Subject) go in `doc.dimensions` instead — never in `location`.

#### Building it: the Schools import

`POST /schools` takes rows of `sourcedId` (required), `type` (must match a level name), `name`,
`parentSourcedId`, `status`, `identifier`, and any unmapped columns, which are kept under `metadata`.

It **merges, it never replaces.** A node matched by `sourcedId` stays where it is: a row that would move it
to a different parent is *reported*, not applied. That is deliberate — moving a node relocates every record
already stamped with it.

Row errors you will actually see:

| Code | Cause |
|---|---|
| `MISSING_SOURCED_ID` | No ministry code on the row |
| `UNKNOWN_LEVEL` | `type` is not one of the list's levels |
| `PARENT_NOT_FOUND` | `parentSourcedId` matches nothing |
| `PARENT_MISMATCH` | The node exists under a different parent — refused, not moved |
| `PARENT_LEVEL_INVALID` / `LEVEL_LIKELY_WRONG` | Right code, wrong level |
| `DUPLICATE_ROW` / `CROSS_LEVEL_DUPLICATE` / `AMBIGUOUS_SOURCED_ID` | The file contradicts itself |
| `GENERATED_ID` | A node had to be given an id rather than taking one from the file |

`GET /schools` emits the list back as flat rows and round-trips into `POST /schools`.

### 2. The class curriculum list

This is a **dimension list**, not geography. It names what a class is taught from, and the class import
cannot run without it.

```json
{
  "name": "Class Curriculum List",
  "locationsLevels": ["Grade", "Group", "Subject"],
  "locations": {
    "grade2": {
      "id": "grade2", "label": "Grade 2", "level": "Grade", "parent": "root",
      "children": {
        "grade2-foundation-a": {
          "id": "grade2-foundation-a", "label": "Foundation A", "level": "Group",
          "order": 10, "intake": true, "markerColor": "#FDB913", "exclusiveSet": "levels",
          "children": {
            "Foundation_A": {
              "id": "Foundation_A", "label": "Foundation A", "level": "Subject",
              "formId": "form-2e851d9a-2f7c-467f-abf6-7374d0ef5ac1"
            }
          }
        },
        "grade2-level-1": {
          "id": "grade2-level-1", "label": "Level 1", "level": "Group",
          "order": 20, "intake": false, "markerColor": "#F26F10",
          "children": { "...": "…its subject, with its own formId" }
        }
      }
    }
  }
}
```

Read it as three levels:

- **Grade** — the year of schooling the groups belong to.
- **Group** — a rung: the thing a child is placed into. Carries `order` (position on the ladder),
  `intake` (children may enter here), `markerColor` (the dot on the teacher's screen) and `exclusiveSet`.
- **Subject** — what is actually assessed, and the **only place a `formId` appears**. The form id is the
  one field a flat file cannot supply, which is why this list is authored rather than imported.

#### Exclusive sets — the rule that prevents double enrolment

Groups inside one grade that declare the **same `exclusiveSet` string** are alternatives: a child may be in
at most one of them. Two parallel intake streams — say *Foundation A* and *Foundation B*, both
`exclusiveSet: "levels"` at `order: 10` — are the usual case.

The set is a **one-way ladder**: the highest `order` wins, and placing a child into a group vacates her from
every other group in that set. This is what stops a promoted child from sitting in both the old rung and the
new one.

#### How a class row binds to it

The class file's group column accepts the **group node's id or its label** (case- and space-insensitive), or
the sentinel `*` meaning every group of that grade. A blank column is an error (`GROUP_REQUIRED`); an
unknown or ambiguous value is refused rather than guessed. For a `Grade → Subject` list (no group level)
the group column is left blank or `*`: each grade is read as one unnamed group, and a named group is
refused (`GROUP_NOT_FOUND`).

On the class document the binding is stored in the `curriculum` input as an array of option objects
(`[{name: "form-…"}]` — the tangy-checkboxes shape), written wholesale from the list's `formId`s. It is
replaced, never merged.

`GET /roster/curriculum` returns `{list, levels, grades, problems}` — use `problems` to see what the module
thinks is wrong with the file before you import anything.

**Streams on the tablet.** A grade imported with more than one stream shows in Teach as one choice per
stream: the class name the stream's classes share (name them with the grade + stream pattern, e.g.
"Grade 2-A"), else "<grade>-<stream>". Each choice lists, counts and reports only its own stream's classes.
A grade with one stream, or classes without a stream, show the grade name alone, as before.

#### Older lists with only Grade → Subject

Earlier groups used a two-level list, `["Grade", "Subject"]`. The class import reads it as one group per
grade (see above). To get one group per subject instead, convert it once:

```
node server/src/scripts/curriculum-list-to-groups.js data/groups/<groupId>/client/locations/class-curriculum-list.json
```

- It writes a backup next to the file (`class-curriculum-list.json.bak-<date>`), then rewrites the list.
- Grade ids, subject ids and `formId`s are kept, so classes made before the change still open with their
  subjects. Group ids are `<gradeId>-<subjectId>`.
- A list that already has groups is left alone.
- Release the app afterwards so tablets get the new list.

To give one group several subjects, edit the converted list and move the subjects under one group.

**Adding a class on the tablet.** The Add Class form reads both shapes. The teacher picks a grade, then ticks
subjects from every group of that grade. A subject name used by two groups of one grade is shown as
"Group – Subject". The class stores the ticked forms; a class added on the tablet has no group of its own.

#### When it is missing or malformed

- **Class import**: refuses the whole batch. A group with no usable curriculum list cannot mint classes,
  because the `curriculum` input would have no options to fill.
- **Tablets**: the client caches a failed fetch as "no list" and carries on — curriculum checkboxes render
  empty, and the exclusive-set rule is not applied for that session. A missing list is silent on the device,
  so check `GET /roster/curriculum` rather than trusting the tablet's appearance.

---

## Running an import

### Order

**Schools → Students → Teachers → Assignments (classes).**

The class import matches children by school, grade and stream. The `student-registration` form must therefore
have inputs named `grade` and `section` (the stream). The standard Teach form has neither: add them, release
the web app, and store the student template again.

Schools must be first — nothing else resolves a location without it. Classes must be last, because a class
row enrols children and assigns teachers that must already exist.

> **The one that catches people out:** `teacherProfileIds` (and therefore teachers' access) is written
> **only by the class import**, matching teachers by `sisId`. Import a teacher *after* the classes and she
> gets a profile but no classes. **Re-run the class import** — it is idempotent — and she is picked up.

### Dry run, then apply

Every import takes the same envelope: `rosterSchemaVersion` (the server speaks `1.0`), `rows`, and
`options`. **`dryRun` defaults to `true`** — you get the full report and nothing is written. Set
`dryRun: false` to apply.

The whole file goes up in **one request**, capped at **20,000 rows**. That is on purpose: duplicate
detection and the class fold both run across the entire payload, so a hand-split file would blind them.

A large Apply can take minutes. Add `"background": true` to the envelope and the server answers `202`
with a `jobId` at once and keeps working; poll `GET /jobs/:jobId` until `status` is `done`, then read
`httpStatus` and `result`, which are what the import would have answered directly. The editor screens
always do this and show "Applying…" until the result is in, so a proxy timeout no longer shows a 500
while the import is still running. A finished job is handed back only to the user who started it, in the
group it was started in, for five minutes after it is first read (so a lost answer can be asked for again).

**Access is updated after the answer.** An applied import answers as soon as its rows are written. The
placement projection, the `accessUserIds` recompute and the departure acts then run in the background,
and the answer carries `accessUpdate: {status: "running"}`. Poll `GET /access-update` (it needs `can_import_roster`, not only the view permission) until `status` is
`done` or `failed`; `result` holds each step's report (`projection`, `accessReconcile`, `departure`). A
preview, a refused import and an import that failed start no access update. While one runs, a new import
in the same group answers `409 ACCESS_UPDATING`. The update lives in server memory: after a restart
`GET /access-update` answers `none`, and `POST /reconcile-access` recomputes by hand.
A server restart forgets a running job: the poll then answers `404 JOB_NOT_FOUND`, and the import may or
may not have finished, so check before running it again.
Only one import runs in a group at a time: a second one, background or direct, is refused with
`409 IMPORT_RUNNING` until the first is done. An import still running after 30 minutes is treated as stuck:
its job ends with `504 IMPORT_TIMED_OUT` and the group is open again (check the result before re-running).

### Rate limits and server limits

The roster routes are budgeted **per user**, because each call scans the whole group. In each window (15 minutes by default) one user may make:

| Setting | Default | Counts |
|---|---|---|
| `T_RATE_LIMIT_ROSTER_WRITE_MAX` | `90` | Imports and other changes (`POST`, `PUT`) |
| `T_RATE_LIMIT_ROSTER_READ_MAX` | `900` | Reads (`GET`) |

Polling `GET /jobs/:jobId` and `GET /access-update` is not counted. Over the limit, the server answers `ROSTER_RATE_LIMITED` or `ROSTER_READ_RATE_LIMITED`. Wait a few minutes and try again. All settings are in [Security configuration](./security-configuration.md).

The access recompute reads the group in pages. Two server settings set its size:

| Setting | Default | What it does |
|---|---|---|
| `T_ROSTER_PAGE_SIZE` | `1000` | Documents read per page. |
| `T_ROSTER_MAX_DOCS` | `200000` | Most documents the recompute reads in one group. Above this it stops with an error instead of writing a partial answer. Raise it only on purpose. |

### Findings come in three strengths

| | Effect | Examples |
|---|---|---|
| **Error** | Row is rejected; a row-locatable error blocks the batch | `PARENT_NOT_FOUND`, `GROUP_REQUIRED`, `DUPLICATE_SISID` |
| **Unsafe** | Refused **by default**; `allowUnsafe: true` proceeds | `SET_HAS_NO_CHILDREN` (classes before students — the legitimate case), `CHILD_HAS_NO_STREAM` |
| **Warning** | Surfaced, not enforced | `CLASS_HAS_NO_TEACHER`, `STUDENT_IN_NO_CLASS`, `CLASS_NO_CURRICULUM`, `SCHOOL_NAME_MISMATCH`, `CHILD_WITHOUT_CLASS`, `CLASS_TEACHERS_REPLACED` |

Nothing is ever silently dropped. Every finding carries `rowIndex`, `sourceSheet`, **`sourceLine` (the line
in your original file, counting the header)**, `field`, `value`, a stable `code` and a human `message` — so
a finding can always be traced back to a cell.

The report returns `ok`, `dryRun`, `created` / `updated` / `unchanged` / `skipped`, `errors`, `warnings`,
`unsafe`, and up to 500 `diffs` with an exact `diffCount`.

### The options that change outcomes

**Students** — `startingGroupPolicy: 'keep' | 'overwrite'` (default `keep`). `keep` leaves a child's
existing starting group alone; `overwrite` replaces it from the file.

**Teachers**

| Option | Values | Meaning |
|---|---|---|
| `accountMode` | `none` (default), `create` | `none` writes the profile only and the teacher claims it on the tablet; `create` issues a login **and prints the password in the report** |
| `usernameSource` | `file` (default), `derive` | Take the username from a column, or derive it from the name |
| `passwordFrom` | column name | Only with `accountMode: 'create'`; otherwise a password is generated |
| `trustState` | `trusted` (default), `unconfirmed` | The Teachers tab always sends `trusted` when it creates logins, and offers "Trust now" or "Confirm later" when it does not. `trusted`: the teacher reaches her data as soon as she signs in. `unconfirmed`: she waits for an administrator. A teacher the file marks active who is `unconfirmed`, `locked` or `blocked` is moved to this state, and an archived one is restored. A `trusted` teacher is never lowered, and an import can never block an account |
| `syncMode` | `default` (default), `assignment`, `location` | The Teachers tab's **Sync** choice. `default` uses the group's sync setting and leaves people already imported as they are: a school already on a person keeps the direction an administrator gave it, a new one is upload-only. `assignment`: the person downloads what she is assigned to on the Assignments tab; her schools only record where she works. `location` (coaches, supervisors): she downloads every record at each of her schools for forms set to download by location, and records collected there (`collectedAt`), plus what she is assigned to |
| `addLocations` | `false` (default), `true` | **Add locations to user.** `true`: each row adds its school to the person's schools and none are removed. `false`: the schools in the file replace the schools of every person on it, so a teacher who moved school loses the old one. Only exactly `true` adds |

> ⚠️ **`accountMode: 'create'` on a re-import will resurrect a departed teacher's account, rotate her
> password and print it.** If you archive leavers, re-import with `accountMode: 'none'` unless you have
> checked the file holds no leavers.

**One person at several schools** comes as one row per school, all with the same `sourcedId`. Those rows
are one person: one profile, every school on it. They must agree on every column except the school, or
all of them are refused (`PERSON_ROWS_DISAGREE`), and one school that does not resolve refuses that person
whole. When the user-profile form has the repeating `assigned_schools` group, the import writes each
person's schools there (the list the Coach observation forms read); without it, Add locations and
two-school people are refused (`SCHOOL_LIST_INPUT_MISSING`). The preview warns `SEVERAL_SCHOOLS_REPLACE`
when unchecked rows give someone several schools, and "This user will re-download due to a scope change"
when the change makes her tablet download again.

**Classes** — `placedPolicy`, the single most consequential option:

| Value | Effect |
|---|---|
| `keep` *(default)* | The child stays where she is; no new enrolment is added. Safe. |
| `move` | Adds this class to her enrolments. Add-only, so she can be taught per subject by several teachers. |
| `check` | Lists collisions and writes nothing. |
| `replace` | A child the file places leaves any class the file does not give her and joins the one it names. Children the file does not name are untouched. The dry run returns `moves` (class left, class joined) and the preview lists each one before Apply. |
| `newyear` | Her enrolment becomes **exactly** what the file says, dropping every class the file does not list. |

`newyear` is for the annual rollover, where the file lists all of a child's subjects. **A partial mid-year
file under `newyear` will unenrol children from every subject it omits** — the import warns
(`NEWYEAR_ENROLMENTS_DROPPED`), but the warning does not stop it.

**New Year: last term's classes and teachers.** Under `newyear` the preview always shows a summary: how many
earlier classes (any other year or term) sit at the schools in the file and in the whole group, how many
teachers they have, and how many of those teachers have no class this year. You then choose, in
`options.newYear`:

| Choice | Effect on Apply |
|---|---|
| `archive: 'none'` *(default)* | Earlier classes stay as they are. |
| `archive: 'schools'` | Archive every earlier class at the schools this file covers. |
| `archive: 'all'` | Archive every earlier class in the group. |
| `lockTeachers: true` | Lock the teachers of those classes who have no class this year (same Lock as the Devices screen). |

"Earlier" is decided by year and term, so a class of this year imported in another file is never archived.
Archiving sets both flags and deletes nothing. `newYear` without the `newyear` policy is refused
(`NEW_YEAR_NEEDS_NEWYEAR_POLICY`).

**A re-import replaces a class's teachers.** For every class the file names, the class's teachers become
exactly the teachers the file lists for it; a teacher the file no longer lists is taken off that class and
stops receiving its children (`CLASS_TEACHERS_REPLACED` says how many, on the dry run). A class the file
does not name keeps the teachers it has, so a one-district file cannot touch another district.

**Children left in no class are listed.** After planning, every active child at a school *and* grade the
file covers whose enrolment would be empty is reported as `CHILD_WITHOUT_CLASS` — the first ten by name,
the full list in the response's `childrenWithoutClass`. No teacher can see these children.

### Archiving, and when status changes

A record is archived by a **Status** column saying `tobedeleted` (or `inactive`, `archived`, `0`, `no`); a
blank cell in that column means active. **Status changes only when a Status column is mapped, or one value
is chosen for every row.** A file imported without one leaves every record's archive state exactly as it
was — re-importing a student list never brings archived students back by accident. This holds for schools,
students, teachers and classes.

An archived student or teacher carries both `archive: true` (what tablets hide by) and `archived: true` (what
the exports, the editor and the Coach digests read). Records archived before the roster wrote both are
brought into line by `server/src/scripts/copy-archive-to-archived.js [groupId] [--write]` (dry run without
`--write`; it only ever adds the flag). It exits 1 and says so when any record or group failed; re-run it.

### Checking the school name

Every import (students, teachers, classes) takes an optional **School name** column. The code still decides
where a row goes; the name is only compared with the school that code resolves to. When they disagree the
dry run warns `SCHOOL_NAME_MISMATCH`, once per code and name, naming both — the sign of a valid code that
points at the wrong school. Case, punctuation, word order and extra words ("Primary School") are ignored.

---

## After the import: the monitor

`GET /roster/checks` runs nine checks in four groups. **`ok: false` means a blocking check failed.**

| Group | Check | Severity |
|---|---|---|
| Delivery | `ACCESS_IDS_DRIFT` — the computed access union does not match what is stored | blocking |
| | `PLACEMENT_DRIFT` — the folded placement disagrees with the stored `classId` | blocking |
| | `PLACEMENT_ACCESS_DRIFT` — a placement row never reached all its teachers | blocking |
| Coverage | `CLASS_HAS_NO_CHILDREN` — the register opens empty | warning |
| | `CLASS_HAS_NO_TEACHER` — no device receives it | warning |
| | `STUDENT_IN_NO_CLASS` — the child is enrolled nowhere | warning |
| Duplicates | `DUPLICATE_SISID` — two identity records, one ministry id | blocking |
| | `DUPLICATE_CLASS_KEY` — two class documents, one key | blocking |
| Integrity | `ORPHAN_ENROLMENT` — a child enrolled in a class that does not exist | blocking |
| | `CLASS_NO_CURRICULUM` — the class assesses nothing | warning |

The coverage warnings are normal immediately after a class-first import and should fall to zero once the
students file lands. The delivery checks are the ones to watch: they are the difference between data
existing and a teacher seeing it.

---

## Exporting

The **Grades & subjects** tab browses the roster by Year / Grade / Subject / Section and exports the current
filter as an OneRoster CSV bulk set — `roster-<groupId>.zip`, containing `manifest.csv` plus
`academicSessions`, `orgs`, `courses`, `classes`, `users`, `enrollments`, `demographics`, and the gradebook
pair `lineItems` and `results`.

Notes that save support tickets:

- A school exports with its ministry `sisId` as `sourcedId`, so an export round-trips through the importer.
- A class binding several curriculum forms is emitted as **one row per subject** — OneRoster models one
  course per class.
- **`lineItems.csv` has no score column.** Scores are in `results.csv`. The only `0` in `lineItems` is
  `resultValueMin`.
- `file.results` reads `absent` in the manifest when the exported scope holds no assessment data — that is
  a statement about scope, not a failure.
- The export is generated **in the request** and downloaded directly; it is not a queued job like the CSV
  data-set export, so a very large scope holds the connection open while it builds.

---

## Ending a period

`POST /periods/:period/close` (dry run by default) does three things, in order:

1. Marks that period's classes `closed` and archives them (`archive` and `archived`), so tablets stop
   showing them — **nothing is deleted, and it is reopenable**. A reopen un-archives only the classes
   that close archived; a class archived before the close stays archived.
2. Recomputes every child's access from scratch, so closed classes stop contributing.
3. **Locks each teacher** who teaches only in that period. This is the same per-user Lock as the Devices
   screen: she cannot sync or sign in on any tablet, a new one included, and she drops out of every
   record's access list. Work not yet synced stays on the tablet until she is unlocked. Unlock her on
   the Devices screen.

`lockSpanning: false` (the default) spares a teacher who also teaches an open period. A teacher already
locked or blocked is reported (`alreadyLocked`) and left as she is; a block is never softened to a lock.
A teacher with a class in the period that failed to close is **not** locked (`CLASS_NOT_CLOSED` in
`errors`): close the period again to finish. Each close keeps its own record of whom it locked, so closing
the same period twice does not stop a reopen from unlocking them.
Reopening a period (`POST /periods/:period/reopen`) unlocks the teachers that close locked
(`unlockedUsers`), back to the state the close found: a teacher who was `unconfirmed` comes back
`unconfirmed`, never `trusted`. A teacher locked another way, or blocked since the close, is left as she is
(`notUnlocked`).

!!! note "Classes added on the tablet are out of reach"
    A period close, a New Year archive and an import read only roster classes (`rosterClass: true`). A
    class a teacher added on the tablet has no such flag, so none of them ever closes or archives it.
    Only that teacher can archive it, under **Class Settings** on the tablet.

---

## Things that will break it

- **Renaming a node's `id`** after import. Every record stores the id; renaming orphans them.
- **Changing `metadata.sisId`** after the first import. Re-imports match on it, so the next file creates
  duplicates instead of updating.
- **Renaming a level** (say `Ward` → `Zone`). Existing Mango indexes are keyed on the old name, and
  location-filtered queries quietly degrade to full scans.
- **Deleting a node that records point at.** They keep pointing at an id that no longer exists.
- **Deleting a childless class that is a rung of a ladder still holding children.** A promotion then has no
  destination class to move into.

---

## Route reference

All under `/api/v1/:groupId/roster/`, authenticated, group-scoped. **Build integrations against the `v1`
path** — it is the versioned contract, and a breaking change will arrive as a new version beside it. There
is no unversioned `/api/:groupId/roster/` path; it was removed and now answers 404.

| Route | Permission | Purpose |
|---|---|---|
| `POST /schools` · `GET /schools` | import / view | Merge and emit the geographic list |
| `GET /curriculum` | view | The curriculum list plus its `problems` |
| `GET /templates` · `PUT /templates/:formId` | view / import | Response skeletons the importer fills in |
| `POST /students` · `POST /teachers` · `POST /classes` | import | The three imports |
| `GET /jobs/:jobId` | view (starter only) | A background import's progress, then its result (kept 5 minutes after the first read) |
| `GET /access-update` | import | The access update the group's last applied import left running: `running`, `done`, `failed` or `none` |
| `GET /assignments` | view | The tree below any node: classes, teachers, child counts, and the holes |
| `GET /catalog` · `GET /export` | view | Grades & subjects browse, and the CSV bulk export |
| `GET /checks` | view | The monitor |
| `GET /periods` · `GET /periods/:p/blast-radius` · `POST /periods/:p/close` · `.../reopen` | import | Period close |
| `POST /reconcile-access` | import | Recompute delivery by hand |
| `POST /guard` · `POST /service-account` | import | Install or heal the write guard and the provenance account |

