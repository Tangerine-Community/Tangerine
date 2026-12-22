# Teach data dictionary

What Teach writes into a group's CouchDB database, and how to read it from outside the
app. Written for whoever builds coach dashboards, CSV exports or server-side analytics.
The PWA itself never needs this file.

Everything here is written by the core facade
`client/src/app/class/_services/teach-api.service.ts`, so it applies to **every** Teach
group, not just a customized one. Where a rule is specific to a custom Teach app
it says so.

All docs live in the group database (one per group), carry
`collection: 'TangyFormResponse'`, and are pulled to the server by the normal sync.

---

## How to find each family

| Family | `type` | `form.id` | Find it with |
|---|---|---|---|
| Assessment log | `student-log` | `student-log` | `responsesByFormId` keyed `"student-log"` |
| Usage log | `usage-log` | `usage-log` | `responsesByFormId` keyed `"usage-log"` |
| Lesson progress | `lesson-progress` | `lesson-progress` | `responsesByFormId` keyed `"lesson-progress"` |
| Attendance / Behavior / Scores registers | `attendance` / `behavior` / `scores` | same | `tangy-class/teachRegistersByTypeClassCurriculumDate` |

The two logs are shaped **exactly like an ordinary form response** — one
`items[0].inputs` array of `{name, label, value}` — precisely so they need no new view
and no new export path. `responsesByFormId` keys on `form.id`, and the standard CSV
generator flattens `inputs` into columns using `label` as the header. A new column is
added by adding an input; nothing downstream has to change.

The registers are *not* that shape. They are keyed on stable ids only —
`[type, classId, curriculumId, reportDate]` — because their `_id` is now an opaque GUID
(`attendance-<uuid>`); the `type-` prefix is a human hint, not data. Renaming a class or
a subject label therefore no longer orphans saved records.

`classId` throughout is the class-registration response `_id`. `curriculumId` is the
curriculum **form id** (`curriculum.name`), never the free-text label.

---

## `student-log` — one row per child per assessment item

**`_id`: `student-log_<studentId>_<curriculumId>_<itemId>`**

### ⚠️ Rows are overwritten, not appended

That id is deterministic, and the writer upserts in place. A child who is re-tested on
the same item **replaces** the earlier row: the log holds *one row per item, latest
score only*. There is no per-item retest history and no way to recover a previous
attempt from this data.

This is fine where each variant of a skill is its own `itemId`, so the
variants of a skill are independent rows. It is not fine for any analysis that
assumes an append-only event stream — do not build first-attempt-vs-second-attempt
reporting on this without changing the id scheme first.

A write is skipped entirely when the source response is unchanged (same `timestamp`), so
the row's `lastModified` tracks the assessment, not the sync.

### ⚠️ A row carries the class of the day

`classId` / `curriculumId` are whatever the child was in **when the assessment was
taken**. Because promotion moves a child between classes, one child's history is
scattered across every class they have passed through. Any query that filters to a
child's *current* class silently loses their earlier rows. Read the whole log per
student and filter afterwards.

### Columns (`items[0].inputs`)

| `name` | Label in CSV | Notes |
|---|---|---|
| `timestamp` | Timestamp | ISO, of the assessment |
| `studentId`, `studentName` | Student Id, Student Name | |
| `gradeId`, `gradeLabel` | Grade Id, Grade | |
| `classId`, `className` | Class Id, Class | class **at time of assessment** |
| `curriculumId`, `curriculumLabel` | Subject Id, Subject | |
| `sourceCurriculumId`, `sourceCurriculumLabel` | Source Group Id, Source Group | where the child was tested |
| `destinationCurriculumId`, `destinationCurriculumLabel` | Destination Group Id, Destination Group | where the result sent them; equals source when they did not move |
| `itemId`, `itemTitle` | Subtask Id, Subtask | the `tangy-form-item` id — in a custom Teach app, often the variant |
| `score`, `numerator`, `denominator` | Score, Numerator, Denominator | form's own values when present |
| `percentage` | Percentage | rounded; form value first, else `score/denominator`, else the engine's `scorePercentageCorrect` |
| `startDatetime`, `lastModified` | Started, Last Modified | |
| `sourceResponseId` | Source Response Id | the `_id` of the full response this was derived from — join here for item-level detail |

Source and destination sit on the **same** row deliberately: one line says where a child
was tested and where that result sent them, with no separate move rows to join up.

---

## `usage-log` — app-usage telemetry

**`_id`: `usage-log_<type>_<deviceId>_<startedAt>_<seq>`**

Unlike `student-log`, these are **append-only**: `startedAt` is in the id so repeat
events count rather than overwrite, and `seq` breaks a same-millisecond tie.

`eventType` is one of `login`, `session`, `report-view`, `activity-view`.

`complete` is `true` only once an end time is recorded. A session killed with the app
stays `complete: false` — that is accurate data, not corruption, but it means
`seconds` is absent for those rows. Filter on `complete` before averaging durations.

Columns include the who/where identifiers (`username`, `userId`, `deviceId`, `groupId`,
grade/class/curriculum ids and labels), the what (`report`, `tag`, `tagLabel`, `title`,
`feedbackId`, `formId`, `formItem`, `percentile`), the when (`timestamp`, `localDate`,
`localTime`, `startDatetime`, `endDatetime`, `seconds`), and the build
(`appVersion`, `versionTag`, `releaseUuid`, `buildId`, `buildChannel`).

`localDate` / `localTime` are the **device's** local clock; `timestamp` is ISO UTC. They
will disagree, on purpose — use `localDate` for "what did the teacher do on Tuesday" and
`timestamp` for ordering.

### ⚠️ Privacy

These rows identify an individual teacher by `username` and `userId`, and record what
they opened and for how long. Treat them as personal data. Set retention and access rules
before exposing them in any coach-facing dashboard.

---

## `lesson-progress` — one doc per class per level

**`_id`: `lesson-progress-<classId>-<curriculumId>`**

```
{ classId, curriculumId, currentLessonId: '', completed: { <lessonId>: { timestamp } } }
```

Written by `getLessonProgress` / `saveLessonProgress` / `completeLesson`.

**Nothing writes these today.** The facade methods exist, but no screen calls them.
Expect this family to be absent from every current group database.

It shares nothing with attendance — no attendance fields, no attendance docs. Only the
per-class-doc save idiom (fixed `_id`, refresh `_rev`, then save) is the same.

---

## Registers — `attendance`, `behavior`, `scores`

One doc per (class, curriculum, report date), holding a list of per-student rows:

| `type` | list field |
|---|---|
| `attendance` | `attendanceList` |
| `behavior` | `studentBehaviorList` |
| `scores` | `studentScoreList` |

Common doc fields: `classId`, `curriculumId`, `grade`, `schoolName`, `schoolYear`,
`reportDate`, `timestamp`.

Attendance is the only date-scoped family — one register per day. The chosen date lives
on `doc.reportDate` (which the view keys on) rather than being spliced into the id.

Each row carries `id` (the student id) plus whatever `teachProperties.studentRegistrationFields`
lists, so **the row shape is per-group configuration** — read that config before assuming
columns. Attendance rows add `absent`; `null` means not yet marked, which is distinct from
present. When the group's attendance form has a `status` input (see below), rows also carry
`status` and the answers to that status's follow-up questions.

**In the CSV and MySQL exports** a register becomes one row per student: `_id` is
`<registerId>-<studentId>`, with `sr_student_id`, `sr_classId` and the `sr_` registration fields.
Every row also carries the register's own plain values (text, number, true/false), such as
`submitted_at`, `gps_lat`, `gps_lng`, `gps_accuracy`, `closed` and `closed_reason` when an app saves
them. Lists, objects, `timestamp` and sync internals are left out. A register with an empty list,
such as a closed day, exports one row keyed by the register `_id`, with no `sr_student_id`: count
learner-sessions by rows that have one.

### Attendance statuses — the `status` input on the attendance form

Teach reads the statuses from the group's **attendance form** (`client/attendance/form.html`).
Core Teach and every custom Teach app apply the same rule (`T.teach.attendanceRules`, facade
1.11.0), so both write the same rows.

**No `status` input** — the register offers Present / Absent only, and a row stores
`absent: true | false`. There is no Late and no `late` field: to offer anything
beyond Present / Absent, add the `status` input.

**Adding the `status` input.** In the editor, open the Attendance form and add a *Radio Blocks*
(or *Radio Buttons*) input named exactly `status`, after the hidden register fields. Give it one
option per status. Each option's **value** tells Teach what the status means; numeric and text
codes are both accepted, case does not matter:

| Meaning | Value (either) | Row gets |
|---|---|---|
| Present | `1` or `present` | `status`, `absent: false` |
| Absent | `2` or `absent` | `status`, `absent: true` |
| Left early | `3` or `left_early` | `status`, `absent: false` (not present: its own dot in the 30-day strip; only Present counts toward the attendance %) |

The **label** (and optional **image**) is free text — it is what the teacher sees, in any
language. `status` stores the option's value exactly as written (`'1'` or `'present'`). An option
whose value is none of the above still saves, and counts as absent. Example:

```html
<tangy-radio-blocks name="status" label="Status">
  <option value="1" image="./assets/media/present.svg">Present</option>
  <option value="2" image="./assets/media/absent.svg">Absent</option>
  <option value="3">Left early</option>
</tangy-radio-blocks>
```

The status input's own `layout`, `orientation` and `image-display` settings are honoured by the
register where the app supports them.

**Follow-up questions.** Any input placed *after* `status` is a follow-up question, asked in a
dialog when the teacher taps the option its `show-if` names; its answer is saved on the row
under the input's `name`. Use the simple form `getValue('status') === '<value>'` — the register
does not evaluate arbitrary JavaScript. A follow-up with no `show-if` is asked for every option.
`required` is enforced (Save stays shut); Cancel saves nothing. Changing the status drops the
answers that belonged to the old one.

```html
<tangy-radio-buttons name="early_reason" required label="Why left early" show-if="getValue('status') === '3'">
  <option value="clinic">Clinic</option><option value="other">Other</option>
</tangy-radio-buttons>
<tangy-radio-buttons name="absent_reason" label="Why absent" show-if="getValue('status') === '2'">
  <option value="sick">Sick</option><option value="travel">Travel</option>
</tangy-radio-buttons>
```

**Return reason (asked when a learner comes back).** A follow-up on the *present* option may
also test `missed_sessions` — the number of registers in a row, just before this one, where the
learner was absent (registers the learner is not on are skipped). Operators: `==`, `===`, `!=`,
`>`, `>=`, `<`, `<=`, with a whole number. On Save the reason is written on today's row together
with `reason_covers` (the dates it covers, comma-joined, e.g. `2026-11-20,2026-11-24`), and on each of those missed absent rows (also when past
days are otherwise read-only). It is asked only when the teacher taps the present option; an
unmarked row ends the run of missed sessions. Editing a past absent row keeps its stamped reason.
A learner who shows the present option after missed sessions but has no reason yet (for example,
never tapped because the row shows Present by default) gets an **Add reason** link on their card;
it asks only the return reason and saves it the same way (facade `getReturnRuns`, rule `reasonToAdd`).

```html
<tangy-radio-buttons name="absence_reason" required label="Reason for absence"
    show-if="getValue('status') === '1' && getValue('missed_sessions') > 0">
  <option value="health">Health</option><option value="transport">Transport</option>
</tangy-radio-buttons>
```

Rows written before a group added the `status` input carry only `absent`; Teach maps
it onto the matching option (an old `late` flag is ignored), so old registers keep reading correctly.

A student registered after a register was started is appended on next open, so an older
register can legitimately hold fewer children than the class does now.

---

## Joining it together

- child → assessments: `student-log` on `studentId` (read all, then filter — see the
  class-of-the-day warning).
- assessment row → full response detail: `sourceResponseId`.
- child → attendance/behavior/scores: the register lists on the student id.
- teacher activity → child outcomes: there is **no join**. The usage log is keyed on
  device and user; it records that a report or activity was opened, not for whom.
