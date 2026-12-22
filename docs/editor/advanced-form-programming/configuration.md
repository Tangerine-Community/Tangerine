# Configuration

Each group has an `app-config.json` that sets how its tablet app behaves. Most of its keys are
edited by hand in the group's `client/app-config.json` (then release the app); a few are also
editable in the editor.

## Editing app settings in the editor

In the editor, **Configure → App settings** edits the keys listed in `server/src/group-settings.js`:
`languageCode`, `uploadUnlockedFormReponses`, `goHomeAfterFormSubmit`, `kioskMode`, `exitClicks`,
`hideProfile`, `customLoginMarkup`, and in `teachProperties` the `unitDates`, `studentLeaveReasons`
and the six threshold keys. Every other key is kept as it was. See
[App settings and Data exports](../getting-started-editor/app-settings.md).

## Modules

Modules that have a card are turned on per group on the editor **Modules** page (see
[Turning modules on and off](../getting-started-editor/modules.md)). The system modules, such as
`csv` and `mysql-js`, are set in `T_MODULES` in `config.sh` and cannot be turned on or off for one group.

The `modules` key of `app-config.json` lists the modules the tablet app uses:

- `class` - enables the Teach module on the tablet. On the server the `class` module is loaded from `T_MODULES` in `config.sh`; it has no card on the Modules page. See [Teach](teach.md).

!!! warning "Legacy"
    The case module is legacy, temporarily not maintained, to be upgraded soon. The `case` and `sync-protocol-2` entries of `modules` and the `case-home` home URL belong to it. `sync-protocol-2` was always used with `case` enabled and gives the interface for configuring sync protocol 2.

## App Configuration

`app-config.json` can have the following properties defined.

- `homeUrl:string`  The default route to load when no route is specified. Think of this as the root url
    - `"homeUrl": "case-management"` – for basic apps or Coach
    - `"homeUrl": "dashboard"` – for basic Teach apps with formative assessment only
    - `"homeUrl": "attendance-dashboard"` – attendance-dashboard that uses the SART summary as the main page
    - `"homeUrl": "custom-app"` – allows you to create your own app through index.html and components
    - `"homeUrl": "case-home"` – legacy: for case module enabled groups
- `securityPolicy` - an array of security policies, found only in the legacy case module and custom-app content sets. The current client and server code does not read it; use `noPassword` and the password policy below instead.
- `appName` - can set a custom app name
- `packageName` - change the package name so that more than one apps can be installed e.g. org.rti.tangerine.**YourName**
- `columnsOnVisitsTab` - enables the display of a text or number column on the Visits tab
- `uploadToken` - set automatically, the token used by the app. It must be the same as that in config.sh
- `languageDirection` - can set the default direction of the language in the app. The direction is associated with the language and can be overwritten by the user if they change the language
- `languageCode` - the language code, same as a defined language in translations.json
- `customLoginMarkup` - allows you to enter some html to show up on the app login screen. You can use this for branding.
- `hideProfile` - will disable the user profile, usually we use this in conjunctions with centrallyManagedUserProfile
- `centrallyManagedUserProfile` - makes the app work only with predefined user profiles. The end user needs the user profile ID (last X chars) to login
- `uploadUnlockedFormReponses` -  instructs the app to upload all results, even those that have not been submitted
- `goHomeAfterFormSubmit` -  will redirect the user to the form listing after they submit a form - does not work well if using summary sections
- `kioskMode` - enables a link in the top right menu to enter Kiosk Mode
- `exitClicks` - number of taps on a non-input to exit the kiosk mode - this is to avoid that children interacting with the app can browse away
- `coachProperties` - an object that gates Tangerine Coach. An empty `{}` is valid. See [Coach authoring](../../coach/authoring.md).
- `teachProperties` - an object of settings for Teach, described below

### Other settings

These keys are defined in `client/src/app/shared/_classes/app-config.class.ts`.

| Key | Meaning |
|---|---|
| `dateFormat` | Format of dates shown in the app, as a [Moment format](https://momentjs.com/docs/#/displaying/format/). Default `M/D/YYYY`. |
| `useEthiopianCalendar` | Show dates in the Ethiopian calendar. |
| `listUsernamesOnLoginScreen` | List the usernames on the login screen. Default true. |
| `securityQuestionText` | The security question text. Default "What is your year of birth?". |
| `passwordPolicy` / `passwordRecipe` | Regular expression and description for device account passwords. See [Password Policy](password-policy.md). |
| `noPassword` | Disregard password functionality. |
| `hideAbout` | Hide the about page. |
| `turnOffAppLevelEncryption` | Turn off app level encryption; the app then reports that it depends on system (disk) level encryption. |
| `disableGpsWarming` | Prevent the GPS chip from running constantly, to save battery. |

## Teach properties

`teachProperties` holds the settings of the Teach module. Some of these are editable in **Configure → App settings** (see above).

- `units` - the units for grouping of continuous assessment scores and attendance
- `unitDates` - the unit, same as in **units** and the start and end dates
- `studentRegistrationFields` - inputs to be used in results for students. Make sure that here you have at least the student_name, and classId. Failure to include student_name will result in an empty listing of students on the app.
- `useAttendanceFeature` - turn the attendance feature on. Default off in the client; new Teach groups start with it on.
- `useBehaviorFeature` - turn the behavior feature on. Behavior and Scores toggle independently; an omitted key falls back to `useAttendanceFeature`.
- `useScoresFeature` - turn the scores feature on, same rule as `useBehaviorFeature`.
- `showAttendanceCalendar` - show the attendance calendar on a student's details.
- `editableAttendanceDate` - when true (default), the teacher can pick the date of the attendance; when false, the date is fixed.
- `cutoffRange` - on the attendance dashboard, scores from the scoring primary threshold down to this many points below it show as "good"; lower scores show as "mediocre".
- `attendancePrimaryThreshold` - dashboard threshold for attendance upper limit
- `attendanceSecondaryThreshold` - dashboard threshold for attendance lower limit
- `scoringPrimaryThreshold`  - dashboard threshold for scoring upper limit
- `scoringSecondaryThreshold` - dashboard threshold for scoring lower limit
- `behaviorPrimaryThreshold`  - dashboard threshold for behavior upper limit
- `behaviorSecondaryThreshold` - dashboard threshold for behavior lower limit
- `studentLeaveReasons` - the reasons a teacher can pick under **Actions** on a child's record when the child leaves the class, as `[{ "id": "transferred", "label": "Transferred" }, ...]`. Default: Transferred only. See [Learners who leave a class](teach.md#learners-who-leave-a-class)

```
"teachProperties": {
        "units": ["Semester 1", "Semester 2"],
        "unitDates": [
          {
            "name": "Semester 1",
            "start": "2024-02-15",
            "end": "2024-04-23"
          },
          {
            "name": "Semester 2",
            "start": "2024-04-24",
            "end": "2024-06-30"
          } ],
        "attendancePrimaryThreshold": 80,
        "attendanceSecondaryThreshold": 70,
        "scoringPrimaryThreshold": 70,
        "scoringSecondaryThreshold": 60,
        "behaviorPrimaryThreshold": 90,
        "behaviorSecondaryThreshold": 80,
        "useAttendanceFeature": true,
        "studentRegistrationFields": [
          "student_name",
          "student_surname",
          "gender",
          "age",
          "classId",
          "student_num"
        ]
     }
```
