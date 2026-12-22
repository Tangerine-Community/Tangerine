# Facades for custom apps

A custom app is group content (HTML, JS and forms) that runs inside the Tangerine client. It reaches the client through the global `window.T`. This page lists what hangs off `T` and documents the two stable facades, `T.teach` and `T.coach`. Prefer a facade over reaching into Angular services or the database.

`T` is assembled in `client/src/app/app.component.ts`. See also [Tangerine globals](tangerine-globals.md).

## The core `window.T`

| Member | What it is |
|---|---|
| `T.form.Get` | The `Get` helper from tangy-form. |
| `T.router`, `T.http` | Angular router and HTTP client. |
| `T.user`, `T.lockBox` | Signed-in user and lock box services. |
| `T.syncing`, `T.sync`, `T.syncCouchdbService` | Sync state and sync services. |
| `T.appConfig` | App config service. |
| `T.update`, `T.search`, `T.device` | Update, search and device services. |
| `T.tangyFormsInfo`, `T.tangyForms`, `T.formTypes` | Form metadata, form markup and form types. |
| `T.languages`, `T.translate` | Language service and the translate function. |
| `T.variable` | Key/value store in the `tangerine-variables` database. |
| `T.classForm`, `T.classDashboard` | Class services behind `T.teach`. Prefer `T.teach`. |
| `T.teach` | The Teach facade. See [T.teach](#tteach). |
| `T.coach` | The Coach facade. See [T.coach](#tcoach). |
| `T.activityService` | Activity log service. |
| `T.dateLocale()` | The locale to format dates in, from the document language. |
| `T.SetHeaderText(text)` | Sets the app header text. |
| `T.case`, `T.cases`, `T.caseDefinition` | Legacy, to be upgraded. Do not use in new apps. |

`window.PouchDB` is also set.

## Readiness

`window.T` exists as soon as the app component is constructed. The Teach facade is ready to use only after login and database setup. When it is ready the client dispatches `teach:ready` on `document.documentElement`, with `detail.version`.

```js
document.documentElement.addEventListener('teach:ready', (event) => {
  console.log('Teach API', event.detail.version)
})
```

If the event may already have fired, test for the facade instead: `window.T?.teach`. There is no equivalent ready event for `T.coach`.

## T.teach

`TeachApiService` in `client/src/app/class/_services/teach-api.service.ts` is the one public contract for the Teach and class feature. The core class screens use it too, so both sides share one interface. It is a thin layer over the dashboard, class-form, router and variable services.

### Feature detection

Do not compare version strings. `'1.10.0' < '1.5.0'` is true in JavaScript, and some versions changed what a method returns without changing its shape. Test for the capability or the method.

```js
const teach = window.T?.teach
if (teach?.capabilities.includes('placement-exclusive-sets')) {
  // rely on the folded roster
}
if (typeof teach?.listStudentIds === 'function') {
  // use it
}
```

- `teach.version` is a string such as `1.11.0`. It is bumped on additive changes, and a breaking change gets a major version.
- `teach.capabilities` is an array of names that describe behavior. A name is added when a capability arrives and is never removed or reused. Current names include `usage-log`, `placement-log`, `placement-fold`, `placement-exclusive-sets`, `placement-status`, `student-ids`, `access-ids`, `response-conflict-merge`, `change-token`, `eval-log-destination-per-set`, `response-access-generic`, `eval-log-config` and `attendance-status-form`.
- `teach.context$` is a `BehaviorSubject` of the current selection (`gradeId`, `classId`, `curriculumId`, `subtaskId`, `classIndex`).
- `teach.attendanceRules` is the attendance status rule that core applies.

### Method groups

| Group | Methods |
|---|---|
| Config and classes | `getTeachConfig`, `getEnabledClasses`, `listAllClasses`, `refresh`, `getClassDoc`, `getClassResponse`, `setClassArchived`, `getGradeId`, `getGradeLabel`, `getClassLabel`, `getOptions`, `initForms` |
| Selection | `getContext`, `setCurrentGrade`, `setCurrentClass`, `setCurrentSubject`, `setCurrentSubtask`, `clearSelection`, `selectNewestClass` |
| Lists | `listGrades`, `listGradeStreams`, `listClasses`, `listSubjects`, `listSubtasks`, `listStudents`, `listStudentIds`, `getRoster`, `getField` |
| Navigation | `openDashboard`, `openAttendanceDashboard`, `openAttendanceCheck`, `openBehaviorCheck`, `openScores`, `openSettings`, `openClassRegistration`, `openStudentRegistration`, `openStudentRecord`, `openAssessment`, `openReport`, `openBehaviorForm`, `resume` |
| Reports | `getTaskReport`, `getTaskReportAll`, `getGroupingReport`, `getGroupingReportAll`, `getGroupingReportForGrade`, `getSubtestReport`, `getClassGroupReport`, `getReportBarItems`, `getStudentReportCards`, `rankStudentScores`, `calculatePercentile`, `calculatePercentileRange` |
| Attendance, behavior, scores | `getAttendance`, `saveAttendance`, `buildAttendanceRegister`, `getAttendanceStatusConfig`, `getAttendanceDashboard`, `getReturnRun`, `getReturnRuns`, `saveReturnReason`, `getBehavior`, `saveBehavior`, `getScores`, `saveScores` |
| Assessments and repeats | `getStudentResponseId`, `getRepeatSettings`, `repeatsLeftFor`, `getRepeatInfo`, `startRepeat`, `getResultsByClass`, `getAllStudentResults`, `getCurriculumResponse`, `getCurriculumResultRows`, `getLastAssessmentTimestamps` |
| Feedback and lessons | `getFeedback`, `getFeedbackList`, `getFeedbackItems`, `logFeedbackView`, `getLessonProgress`, `saveLessonProgress`, `completeLesson` |
| Logs | `logUsage`, `getUsageLog`, `getUsageIdentity`, `getActivityLog`, `startEvalLog`, `stopEvalLog`, `getEvalLog` |
| Placement | `logPlacement`, `getPlacementLog`, `getPlacementStatus`, `currentClassIds`, `leaveClass`, `undoLeave`, `getLeave`, `getLeaveReasons`, `leftOn` |
| Access and change | `accessIdsForClasses`, `changeToken`, `invalidateGroupAnnotations` |
| Raw documents | `getDoc`, `saveDoc`, `archiveDoc`, `saveClassResponse`, `getResponsesByStudentId`, `searchDocs` |

Read the source for exact parameters. Each method has a doc comment.

### Reading a response

A `TangyFormResponse` stores values in `items[].inputs[]`. This helper flattens one into a name/value object.

```js
async function responseValues(id) {
  const doc = await T.teach.getDoc(id)
  const values = {}
  for (const item of doc.items) {
    for (const input of item.inputs) values[input.name] = input.value
  }
  return values
}
```

## T.coach

`CoachApiService` in `client/src/app/shared/_services/coach-api.service.ts` is the public contract for the Coach feature. It does I/O only. Decisions such as feedback selection and trends live in `feedback-selection.ts`. It never touches the class module or the `tangy-class` design document.

`T.coach` is present on every device and does nothing until content calls it. The only app-config key it reads is `coachProperties.staleDays`, the number of days after which a teacher counts as not visited. It is not a security boundary. Access control lives in the sync scope.

`coach.version` is a number, currently `1`.

| Group | Methods |
|---|---|
| Structure | `levels`, `listSchools`, `listTeachers`, `locationPathTo` |
| Visits and history | `getVisits`, `getFeedbackHistory`, `topicHistory`, `getTeacherProgression`, `outcomesOf`, `listResponses` |
| Starting a visit | `listStartableForms`, `startResponse` |
| Feedback | `summarySlots`, `matchFeedback` |
| Report | `reportSummary` |
| Cache | `reset` |

Call `reset()` after saving a response so the next read sees it.

`levels()` takes the last level of the location list as the teacher and the one above it as the school. Authoring feedback files is covered in [Coach authoring](../coach/authoring.md).

## Adding a method to a facade

1. Add the method to the service with a doc comment. Keep business logic in the underlying services.
2. For `T.teach`, bump `version`. If the change adds behavior content must detect, add a capability name.
3. Add a Karma spec next to the service. See [Testing](../TESTING.md).
