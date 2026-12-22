# App settings and Data exports

Two pages under **Configure** let a group manager change the most used settings without editing files:

- **App settings**: settings of the tablet app, stored in the group's `app-config.json`.
- **Data exports**: the fields removed from exports without PII, stored in the group's `reporting-config.json`.

Open them from **Configure → App settings** and **Configure → Data exports**. App settings needs the
**can_access_releases** permission; Data exports needs **can_access_download_csv**.

![The two new cards on the Configure page](assets/configure-app-settings-cards.png)

The pages show only the settings listed below, and each setting accepts only the values listed. Every other key
in the file stays as it is. For the full list of `app-config.json` keys, see
[Configuration](../advanced-form-programming/configuration.md).

## App settings

!!! note "Release after you save"
    Changes reach tablets only after a release (**Deploy → Releases**) and an app update on each tablet.

![App settings page](assets/app-settings.png)

### Language

| Setting | Key | Values |
|---|---|---|
| Language of the app | `languageCode` | The languages Tangerine ships, from `translations/translations.json` |

The text direction comes with the language. When you choose a right-to-left language, such as Arabic,
Dari, Pashto or Urdu, the server also writes `languageDirection: "rtl"`. There is no separate direction
setting.

### Tablet behaviour

| Setting | Key | Values | What it does |
|---|---|---|---|
| Upload records not submitted yet | `uploadUnlockedFormReponses` | on / off | Sync also sends records that are still open. Teach registers, classes and learners need this on. |
| Go back to the form list after Submit | `goHomeAfterFormSubmit` | on / off | After Submit the app returns to the list of forms. Leave off for forms that end with a summary page. |
| Kiosk mode | `kioskMode` | on / off | Adds **Kiosk mode** to the tablet menu. In kiosk mode the top bar and menu are hidden, so a child using the tablet cannot leave the form. |
| Taps within 2 seconds to leave kiosk mode | `exitClicks` | a whole number from 5 to 15 | Tap the screen this many times within 2 seconds to turn kiosk mode off. Shown when Kiosk mode is on. |
| Hide the user profile | `hideProfile` | on / off | When on, teachers cannot edit their profile on the tablet. The profile must be filled in at registration. Use only when profiles are managed through the roster. |

### Login screen

| Setting | Key | Values |
|---|---|---|
| Text under the login form | `customLoginMarkup` | Plain text, up to 500 characters. Empty by default. |

Use it for a short message, for example who to call for help. The characters `<` and `>` are refused, so the
text cannot carry HTML or scripts.

### Teach

This card shows only when the group runs the Teach (class) module. The server refuses Teach settings for a group
without it.

![Teach settings on the App settings page](assets/app-settings-teach.png)

| Setting | Key | Values |
|---|---|---|
| Terms | `teachProperties.unitDates` | A name (up to 60 characters), a first day and a last day. The last day cannot be before the first. Add or remove terms. `teachProperties.units` is written from the term names. |
| Reasons a learner leaves a class | `teachProperties.studentLeaveReasons` | At least one reason; each label up to 60 characters and different from the others. |
| Report colours | `attendance…`, `scoring…`, `behavior…` `PrimaryThreshold` and `SecondaryThreshold` | 0 to 100 in steps of 5. The upper limit cannot be below the lower limit. |

Each leave reason gets an id from its label when you add it. The id never changes, so renaming a reason keeps the
records that already use it. See [Learners who leave a class](../advanced-form-programming/teach.md#learners-who-leave-a-class).

Report colours: at or above the upper limit shows green, between the limits amber, below the lower limit red.

Other Teach keys, such as `studentRegistrationFields`, stay in `app-config.json` and are not changed by this page.

## Data exports

![Data exports page](assets/data-exports.png)

The list on this page is the `pii` list in `/tangerine/groups/<groupId>/reporting-config.json`.

- Names in this list are removed from the sanitized CSV and from every MySQL export.
- They are added to the inputs a form already marks as PII; they do not replace them.
- Add a name here when you do not want it in exports without PII, for example a field written by code that no
  form defines.
- MySQL always removes these columns: there is no switch to keep them.

Type the input name exactly as it appears in the form or the CSV header, then **Add field**, then **Save**. The
lower card lists the inputs your forms mark as PII; change those in the form itself.

A new group starts with this list:
`first_name`, `last_name`, `studentName`, `byUsername`, `tabletUserName`, `phone`, `student_num`, `teacher_no`,
`display_name`, `username`, `Teacher_label`, `teacher_label`.
A content set that ships its own `reporting-config.json` keeps its own list.

The page changes only `pii`. Other keys in `reporting-config.json` stay as they are.

## See also

- [Downloading your data](downloading-your-data.md)
- [Configuration](../advanced-form-programming/configuration.md)
- [User management](user-management.md)
