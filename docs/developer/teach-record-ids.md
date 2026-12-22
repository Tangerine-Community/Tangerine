# Teach record IDs — attendance / behavior / scores

How the Teach module stores and looks up attendance, behavior, and scores
*registers* (one saved doc per class + subject + day), and the APIs that build
and query them.

> **TL;DR** — register docs use an **opaque GUID `_id`**. They are found via a
> CouchDB/PouchDB view keyed on **stable ids only**:
> `[type, classId, curriculumId, reportDate]`. No free text is part of any key,
> so renaming a grade or a subject label — or using non-Latin scripts (Arabic,
> Khmer, …) — can never orphan or corrupt a record.

---

## How records are identified

Each register `_id` is a GUID. A register is found through a view keyed on stable ids only: `[type, classId, curriculumId, reportDate]`. The curriculum is identified by its **form id** (`curriculum.name`), never its display label (`curriculum.label`).

> **Key fact:** a class's curriculum object is `{ name, label }` where
> **`name` is the curriculum form's id** (a stable machine id like
> `form-literacy`) and **`label` is the human title**. `TeachApiService.listSubjects()`
> already returns `{ id: c.name, label: c.label }`, so a subject's `id` **is**
> its form id. Renaming the form's title changes only `label`.

---

## The view

Defined in `client/src/app/class/_services/class-form.service.ts` on the
`_design/tangy-class` design doc (bumped to **version `31`** to force existing
installs to reindex).

```js
teachRegistersByTypeClassCurriculumDate: {
  map: function (doc) {
    if (doc.collection === 'TangyFormResponse' && !doc.archive) {
      if ((doc.type === 'attendance' || doc.type === 'behavior' || doc.type === 'scores') && doc.classId) {
        emit([doc.type, doc.classId, doc.curriculumId || '', doc.reportDate || ''], true);
      }
    }
  }
}
```

Emitted key: **`[type, classId, curriculumId, reportDate]`**

| Element        | Source field        | Notes |
|----------------|---------------------|-------|
| `type`         | `doc.type`          | `'attendance' | 'behavior' | 'scores'` |
| `classId`      | `doc.classId`       | the class-registration response `_id` (`=== cls._id`) |
| `curriculumId` | `doc.curriculumId`  | the curriculum **form id** (`curriculum.name`); `''` when the class ignores curricula, or for legacy records whose subject couldn't be recovered |
| `reportDate`   | `doc.reportDate`    | ISO `yyyy-MM-dd` (the attendance/record day) |

Because the view reads fields off the doc body (all of which legacy records
already carry except `curriculumId`, which the migration backfills), it indexes
**both** old composite-`_id` docs and new GUID docs.

---

## Register doc shape

Built by `DashboardService.buildAttendanceReport(...)` (attendance) or inline in
`TeachApiService` (behavior/scores). Relevant fields:

```jsonc
{
  "_id": "attendance-1f2e...-<uuid>",   // opaque GUID; the `type-` prefix is a hint only
  "collection": "TangyFormResponse",
  "type": "attendance",                  // discriminator (also mirrored to form.id)
  "classId": "<class-registration _id>", // stable
  "curriculumId": "form-literacy",       // curriculum.name (stable form id), or ""
  "reportDate": "2026-07-09",            // ISO date; the day this register is for
  "grade": "Grade 1",                    // display only — NOT part of any key
  "attendanceList": [ /* per-student entries, each with a stable `id` */ ]
}
```

Each per-student entry in `attendanceList` / `studentBehaviorList` / `scoreList`
carries `id` = the **student-registration doc `_id`** (already the case before
this change; reports reconcile students on it). The app-config setting
`teachProperties.studentRegistrationFields` optionally copies extra student
fields (phone, etc.) into each entry — unrelated to record identity.

---

## APIs

### `DashboardService.generateSearchableId(currentClass, curriculumId, type, randomId)`

`client/src/app/class/_services/dashboard.service.ts`

Mints the `_id` for a new register. Returns:

```ts
{ reportDate, grade, reportTime, id, curriculumId, username }
```

- `id` — `` `${type}-${UUID()}` `` (uuid v4). **No free text.**
- `curriculumId` — echoed back (`'' ` if falsy) so callers can stamp it on the doc.
- `randomId` — retained for signature compatibility; **not** part of the id anymore.

### `DashboardService.searchDocs(type, currentClass, startDate, endDate, curriculumId, randomId, searchDateRange = true)`

Queries the view and returns PouchDB rows (`{ id, key, value, doc }`, with
`include_docs`). Semantics preserved from the old prefix-range version:

| `startDate` / `searchDateRange`        | Behaviour |
|----------------------------------------|-----------|
| `startDate === '*'`                    | all dates for this `type`+`classId`+`curriculumId` |
| a date, `searchDateRange = false`      | just that single day (`startDate === endDate`) |
| a date, `searchDateRange = true`       | last month: `endDate` defaults to `startDate − 1 month` |
| `startDate` falsy                      | defaults to today |

Results are returned **descending by date** (newest first) — so `rows[0]` is the
most recent register. `classId` is derived internally as `currentClass._id`.
`curriculumId` must be the **form id** (`curriculum.name`) or `''`.

> Pass `curriculum.name`, not the display label. Passing `.label` silently
> matches nothing.

### `DashboardService.buildAttendanceReport(id, timestamp, classId, grade, schoolName, schoolYear, reportDate, type, attendanceList, period = '', curriculumId = '')`

Builds an attendance register doc. New trailing `curriculumId` param → stamped as
`doc.curriculumId`.

### `TeachApiService` (facade — `window.T.teach`)

- `getAttendance(classId, curriculumId, reportDate?)` — date-scoped. The chosen
  date is honoured via the `reportDate` **field** (the id is a GUID, so it is no
  longer spliced into the id).
- `getBehavior(classId, curriculumId)` / `getScores(classId, curriculumId)` —
  create+persist a register on first access.
- `getAttendanceDashboard(classId, curriculumId)` — aggregates across subjects.
- `searchDocs(...)` / `buildAttendanceReport(...)` — thin passthroughs to
  `DashboardService`.

In all of these, the incoming `curriculumId` is resolved via
`curriculumObj()` → `{ name, label }`, and the register is keyed/stamped with
`curriculum.name` (`''` when `ignoreCurriculumsForTracking`, except **scores**
which always key by the curriculum).

---

## One-time migration

`client/src/app/core/update/update/updates.ts`, guarded by the variable
`ran-update-v3.50.1-teach-curriculumId`.

For every legacy attendance/behavior/scores doc missing a `curriculumId`, it:

1. Loads the class's curricula for `doc.classId` and computes each subject's
   `labelSafe = sanitize(title.replace(/\s+/g, ''))` — **the exact string the old
   `_id` embedded** (titles come from `window.T.tangyFormsInfo.getFormInfo(name)`).
2. Finds the subject whose `labelSafe` appears in the legacy `doc._id` (longest
   match wins) → stamps `doc.curriculumId = that.name`.
3. If none matches (subject renamed since, or a no-curriculum record) → stamps
   `doc.curriculumId = ''`.

Idempotent. **`_id`s are never rewritten and nothing is deleted**, because deletions do not reliably propagate in sync. Legacy docs already carry `classId` / `reportDate` / `type`, so once
`curriculumId` is stamped the new view indexes them automatically.

---

## Gotchas

- **Pass the form id, not the label.** Anywhere you call `searchDocs` /
  build a register, the curriculum argument must be `curriculum.name`. The
  display label belongs only in UI (`label` / `contextLabel`).
- **`classId` must equal `cls._id`.** The view keys on `doc.classId`, which is
  the class-registration response `_id`. `searchDocs` derives it as
  `currentClass._id` — pass the class doc, not a wrapper.
- **Reindex on upgrade.** A change to `_design/tangy-class` rebuilds the view on
  installed tablets, so the first query after an upgrade pays the index cost once.
- **Scores window.** `getScores` still queries a one-month range (pre-existing
  behaviour, preserved). Use `startDate: '*'` for an all-time scan.
