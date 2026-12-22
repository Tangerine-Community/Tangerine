# Teach

Teach is the module for classroom use: classes, student registration, attendance, behaviour, scores and reports. This page covers the setup and the settings a group administrator can change.

## Setup

Add `class` to the `T_MODULES` property in config.sh (the `class` module has no card on the editor Modules page). Create a new group via editor; this takes advantage of the class module, which sets `homeUrl` to `dashboard` and `uploadUnlockedFormReponses` to true, and copies the class forms and the default `teachProperties`. If you /must/ use the `create-group` command, change `homeUrl` to `dashboard` or `attendance-dashboard` and set `uploadUnlockedFormReponses =  true`.

You must also configure the `teachProperties` object in app-config.json for the Teach group. Make sure to include the student name(s) variable and other variables that you want to populate in form responses under `studentRegistrationFields`. If the student name variable is not in this list you may see your student listing as empty on the tablet's dashboard. New groups start with `useAttendanceFeature`, `useBehaviorFeature`, `useScoresFeature` and `editableAttendanceDate` on. Every key is described in the [Configuration Guide](configuration.md#teach-properties); an example:

```
"teachProperties": {
    "units": [
      "Semester 1",
      "Semester 2",
      "Semester 3",
      "Semester 4"
    ],
    "unitDates": [
      {
        "name": "Semester 1",
        "start": "2025-02-15",
        "end": "2025-04-23"
      },
      {
        "name": "Semester 2",
        "start": "2025-04-24",
        "end": "2025-06-30"
      },
      {
        "name": "Semester 3",
        "start": "2025-07-04",
        "end": "2025-09-09"
      },
      {
        "name": "Semester 4",
        "start": "2025-09-11",
        "end": "2025-11-17"
      }
    ],
    "attendancePrimaryThreshold": 80,
    "attendanceSecondaryThreshold": 70,
    "scoringPrimaryThreshold": 70,
    "scoringSecondaryThreshold": 60,
    "behaviorPrimaryThreshold": 70,
    "behaviorSecondaryThreshold": 60,
    "useAttendanceFeature": true,
    "useBehaviorFeature": true,
    "useScoresFeature": true,
    "showAttendanceCalendar": true,
    "studentRegistrationFields": [
      "student_name",
      "student_surname",
      "classId",
      "phone",
      "student_num"
    ]
  }
```

## Changes in v3.50.3

- **Streams.** A grade with more than one stream lists one choice per stream in the class picker, for example "Grade 2-A" and "Grade 2-B", and picking one shows only that stream's classes. A grade with one stream, or classes without a stream, look as before. Custom apps get `T.teach.listGradeStreams()`; `listGrades()` is unchanged.
- **Add Class.** It asks for the grade, then lists only that grade's subjects. The class curriculum list is Grade, then Group, then Subject. `server/src/scripts/curriculum-list-to-groups.js` converts an old flat list (back up first).
- **Daily attendance.** The shared-attendance option reads "Use daily attendance for all selected subjects (once a day)". Left unchecked, attendance is taken for each subject.
- **New groups** get attendance, behaviour and scores on by default, plus sample Math and Language forms.
- **Attendance status.** The statuses come from a `status` input on the group's attendance form, with codes 1/2/3 or `present`/`absent`/`left_early`. Follow-up questions can be tied to a status, and a reason for absence is asked when a learner returns (show-if on `missed_sessions`). Code 3 is Left early: it is saved with `absent: false` and does not count as present in the 30-day strip or the class attendance report. There is no Late status any more and `teachProperties.showLateAttendanceOption` is removed. Core Teach and custom Teach apps share one rule, `T.teach.attendanceRules`.
- **Behaviour.** The score on a child's card is the behaviour form's own percentage, normalised to 100, whatever scoring the form uses. A behaviour form whose custom scoring returns a raw total must return 0 to 100 instead.
- **No future dates.** Attendance never opens a future date. A group with a fixed attendance date (`editableAttendanceDate` false) can view past registers read-only.
- **Register exports.** CSV and MySQL rows of a register carry its own values (`submitted_at`, `gps_lat`, `gps_lng`, `gps_accuracy`, `closed`, `closed_reason`) on every learner row. A register with no learners, such as a closed day, exports one row with an empty `sr_student_id`; count learner-sessions by rows that have an `sr_student_id`.

## Learners who leave a class

On a child's record the teacher taps **Actions** (⋮), picks a reason, sets the last day in class and can
add a note. `teachProperties.studentLeaveReasons` in the group's `client/app-config.json` sets the reasons.
Each has an `id`, which is saved and exported, and a `label`, which the teacher sees. Without the setting
the only reason is **Transferred**. Release the app after a change.

```json
"teachProperties": {
  "studentLeaveReasons": [
    { "id": "transferred", "label": "Transferred" },
    { "id": "dropped", "label": "Dropped out" },
    { "id": "moved", "label": "Moved away" },
    { "id": "not-my-student", "label": "Not my student" }
  ]
}
```

**Not my student** suits any group: it is for a child added to the wrong class. Keep an `id` once teachers
have used it; change the `label` freely. Each leave is saved as a **Placement Log** record (`reason`,
`effectiveDate`, `note`). The teacher's steps are in the
[Teach admin setup](../../teach/admin-setup.md#learners-who-leave-a-class).

## Feedback

Feedback is written in the **Feedback** tab of the form editor and shown on the Student grouping report. Each feedback item has a subtask (or all subtasks), a score band (or all bands), a message, and optional `example`, `skill` and `assignment` fields. The message is shown as HTML, so you can format it:

```
<div class='feedback-example'>An example for the teacher.</div>
```

## Scoring

There are 3 options for scoring in Teach:
- Using a TANGY-TIMED grid
- Using section scoring: tick **This section includes scoring in section header** on the section, then
  toggle the questions that count (default scoring) or write a **Custom scoring logic** formula that
  returns 0 to 100. Tangerine adds the score fields to the response by itself on submit. The rules and an
  example are in [Set up a Teach group](../../teach/admin-setup.md#behaviour).
- Using a score calculated at report run-time.
