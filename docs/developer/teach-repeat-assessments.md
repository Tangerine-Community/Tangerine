# Teach: re-sitting a section (`repeatable`)

A Teach assessment form can let a teacher **re-sit** a section a child has already done. Every
sitting is kept: no score ever replaces another, and a child is never counted twice in a report.

## Turning it on

Re-sits are set per form, in that form's entry in the group's `forms.json`:

```json
{ "id": "form-e3f6c6bf-...", "title": "1 Herufi", "repeatable": true, "maxRepeats": 2 }
```

| Key | Meaning |
|---|---|
| `repeatable` | `true` allows re-sits of this form's sections. Only the literal `true` counts. Absent means the form works exactly as before. |
| `maxRepeats` | How many re-sits each **section** allows. Absent means unlimited. Ignored unless `repeatable` is `true`. |

There is no editor screen for these keys yet: add them to `forms.json` by hand. The editor's form
verbs (reorder, archive, unarchive, listed, delete, create) keep keys they do not know, so editing
the form list in the editor does not remove them. The forms ship inside the app release, so release
the group after changing them.

## What the teacher sees

- **Core Teach and the generic Teach app:** a completed section shows a circular arrow with
  **Retest**. It disappears once `maxRepeats` is used up. Earlier sittings are listed under the
  section, read only; tapping the section opens its latest sitting.
- **A custom Teach app** may suggest the re-sit itself. For example, a skill passed (at or above the threshold) in any
  sitting is never offered again. When all variants of a skill were sat and none passed, it offers
  a re-sit of variant 1, then variant 2, and so on. A child is never moved past a skill they have
  not passed.

Nothing is saved until the teacher submits, so an abandoned retest leaves no record.

## How it is stored

- The child's **main record** (one per class, form and child) holds the first sitting of every
  section, as always.
- Each **re-sit** is its own small record holding **one section**: the same `form.id`, `classId`
  and student, plus:
  - `repeatOf`: the main record's `_id` (always the main record, never another re-sit);
  - `repeatSection`: the section (tangy-form-item) id.
- Order of sittings: the main record first, then re-sits by start time.

## Reports, CSV and the eval log

- **Screens and reports** read one row per child and section: the latest sitting, with every
  sitting attached as `sittings`. Each report keeps its own rule over that pool, so a child counts
  once.
- **CSV:** one row per record, with the same question columns. A re-sit row also carries
  `repeatOf` and `repeatSection`. The columns appear once the first re-sit row is exported.
- **Eval log (`student-log`):** one line per sitting. The first sitting keeps its id,
  `student-log_<student>_<form>_<section>`; re-sits add `_r2`, `_r3`, numbered by the date each was
  done. Each line has `repeat` (1 for the first sitting) and `repeatOf` columns.
- **OneRoster export:** one result per child per section, the latest sitting.

Two tablets re-sitting the same child and section while both offline will both name their line
`_r2`; one line wins on sync. Both re-sit records are kept.

## For custom Teach apps

`window.T.teach` exposes:

| Call | Returns |
|---|---|
| `getRepeatSettings(curriculumId)` | `{ repeatable, maxRepeats }` for the form. |
| `repeatsLeftFor(settings, response)` | Re-sits left for a section, from its roster row (`Infinity` when unlimited, `0` when the section was not sat). |
| `getRepeatInfo(classId, curriculumId, studentId, subtaskId)` | Settings plus `used`, `left` and the main record id. |
| `startRepeat({ classId, curriculumId, studentId, subtaskId })` | Opens the re-sit. Returns `false` when none is allowed. |

`getRoster()` rows carry `sittings`; `getCurriculumResultRows()` returns one row per sitting, with
`responseId` and `repeatOf`.
