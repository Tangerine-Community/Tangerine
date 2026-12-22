# Downloading your data (Download CSV)

Every record that tablets upload can be downloaded from the server as a spreadsheet (CSV). Each file holds
some metadata columns plus one or more columns per question. To see how your questions map to columns,
print the form's metadata first: on **Author → Forms**, click the print icon and choose **Print Metadata**.

## The Data page

Open the group and select **Data**. The page shows the cards your role allows:

- **Dashboard**: the group's custom reports. Needs `can_access_dashboard`.
- **Download Data/Exports**: the spreadsheets. Needs `can_access_download_csv`. It has three buttons:
    - **Request Spreadsheets**: build a set of spreadsheets, one per form, downloaded together as a zip.
    - **Spreadsheet Requests**: the requests made before. Files older than one month are removed.
    - **Manage Spreadsheet Templates**: choose which columns a spreadsheet has, and in which order.
- **Database Conflicts**: shown only in groups that still run the legacy sync.
- **Modules**: one card per module the group runs that adds a Data screen, such as **Roster** and
  **Integration**. See [Turning modules on and off](modules.md).
- **Uploads**: the form responses uploaded from devices. Needs `can_access_uploads`.

The Case Module is temporarily not maintained. Its **Case Management** card is not covered here.

<img src="../media/downloadCsv.png" alt="The Data page" width="570">

## The Data Dashboard

In a group made from the default content set, **Dashboard** opens the **Data Dashboard**: charts of every
record uploaded for one form in one month. Pick them with the cards at the top:

- **Year**: the last three years; the current year is picked when the page opens.
- **Month**: the current month is picked. In the current year, months still to come are greyed out.
- **Form**: the first form is picked. Click the form card to open the list and choose another; the list
  folds again once you pick. Archived and hidden forms (About, User profile, the report itself and any
  form set to not listed) are not shown.

The report shows the number of submissions in that month, then one chart, map or table per question.

![The Data Dashboard with year, month and form cards above the report](assets/data-dashboard-cards.jpg)

![The form list open over the report](assets/data-dashboard-form-list.jpg)

![Charts further down the report](assets/data-dashboard-charts.jpg)

A group whose dashboard page was changed keeps its own page; see the v3.50.3 upgrade instructions to copy
the new one over it.

## Request spreadsheets

1. Click **Request Spreadsheets**.
2. Optional: choose a **Month** and **Year**. Leave **All months** and **All years** to export everything.
3. Optional: type a **Description**.
4. Optional: tick **Exclude PII?** to leave out personal information (see below).
5. Tick the forms to export, under **Active Forms** or **Archived Forms**. Tick the box beside **Form Title**
   to select all forms.
6. For each form, choose a **Spreadsheet Template**, or leave **All data**.
7. Click **Submit Request**.

<img src="../media/image85.png" alt="A spreadsheet request with three forms" width="570">

The files build in the background. You can leave the page and do other work. While they build, each form
shows its status and **download all** is greyed out.

<img src="../media/downloadGeneration.png" alt="Spreadsheets being built" width="570">

When the request is complete:

- click **download file** beside a form to get one file;
- click **download all** to get every file in one zip.

<img src="../media/downloadLIsting.png" alt="A finished request" width="570">

## Earlier requests

Click **Spreadsheet Requests** on the Data page. The list shows each request, newest first, with its
**Status**. **Download** gets the zip. **More info** opens the request's page, where you can download each
file. A request older than one month shows **File removed**.

<img src="../media/downloadCsvFile.png" alt="A request's page" width="570">

## Exclude PII

**Exclude PII?** removes these columns:

- every question marked as PII (**identifier**) in the form editor;
- every name in the group's list on **Configure → Data exports**. See
  [App settings and Data exports](app-settings.md#data-exports).

The export without PII still carries the collector's user-profile columns, such as school and location,
but without the profile fields marked as PII.

!!! Warning
    Mark a question as PII before you collect data with it. Only marked questions and listed names are
    removed.

!!! tip "Forgot to mark a question as PII?"
    Open [Configure → Data exports](app-settings.md#data-exports), type the question's variable name, press
    **Add field**, then **Save**. The next export without PII leaves that column out. You do not need to
    change the form or release the app. Add any other column you want to keep out in the same way.

## Read the columns

Each row is one form response. The values are the values you gave each answer option when you built the
form.

A question can fill more than one column:

- a checkbox group has one column per option, named `VariableName_Value`;
- a grid has one column per item, named `GridVariableName_ItemPosition`;
- a ranking question has one column per option, holding its rank.

<img src="../media/interpretMetadata.png" alt="Reading the metadata print" width="570">

## Metadata included in CSV

<img src="../media/meta01.png" alt="The metadata print" width="570">

Every CSV has these metadata columns:

|Variable Name |	Meaning |
| ---------- | ------------------------------------------------|
|_id	|32-digit uuid identifying the unique form taken|
|formId	|text name of the form|
|startUnixtime	|unix timestamp that the form was first opened|
|startDatetime, endDatetime	|the same times as readable dates, in ISO 8601 UTC (`2026-11-26T15:04:05.000Z`)|
|endUnixtime	|unix timestamp that the form was completed|
|lastSaveUnixtime	|unix timestamp that the form was last opened and saved|
|buildId	|32-digit uuid identifying the app version|
|buildChannel	|type of build: will be either build or production|
|deviceId	|32-digit uuid identifying the registered device|
|groupId	|identifier of the Tangerine group to which this device is registered|
|complete	|TRUE or FALSE, whether the form is complete|
|tangerineModifiedByUserId	|32-digit uuid identifying the registered user who filled the form|
|caseId, eventId, eventFormId, participantId	|Case Module only. The Case Module is temporarily not maintained.|
|Var.startTime, Var.firstSelectionTime, Var.selectionTime	|For a question Var on a form that records response times, when it opened and when it was answered|
|GridVar.duration	| For a grid variable GridVar, this indicates the time limit/duration for the grid|
|GridVar.time_remaining	  |For a grid variable GridVar, this indicates the time remaining on the grid|
|GridVar.gridAutoStopped	  |For a grid variable GridVar, this indicates if the grid stopped using the auto stop rule|
|GridVar.autoStop	  |For a grid variable GridVar, this indicates the number of items that trigger the auto stop|
|GridVar.startTime, GridVar.endTime	|For a timed grid GridVar, when it started and when it stopped|
|GridVar.item_at_time	  |For a grid variable GridVar, this indicates the item at the Xth second|
|GridVar.time_intermediate_captured	  |For a grid variable GridVar, the time of the intermediate capture|
|GridVar.number_of_items_correct	  |For a grid variable GridVar, indicates the number of correct items on the grid|
|GridVar.number_of_items_attempted	  |For a grid variable GridVar, indicates the number of items attempted on the grid|
|GridVar.items_per_minute	  |For a grid variable GridVar, indicates the number of items per minute read by the child. |
|SectionId_firstOpenTime	 |For a section with ID "sectionId", the time stamp when it was first opened.|
|AudioVar_p2, AudioVar_p3	 |For a recording that was resumed, a link to each later part of the file|
|sr_classId	 |For Teach, the Id of the class for this student|
|sr_studentId	 |For Teach, the Id of the student|
|submitted_at, gps_lat, gps_lng, gps_accuracy, closed, closed_reason	|For a Teach register, the register's own values, on every learner row. A register with no learners exports one row with an empty `sr_student_id`.|
|DigestVar.period	 |For a digest variable DigestVar, the window the user picked, for example week4|
|DigestVar.periodLabel	 |For a digest variable DigestVar, the wording shown for that window|
|DigestVar.digestNode	 |For a digest variable DigestVar, the location the figures were read for|
|DigestVar.digestCounts.figure	 |For a digest variable DigestVar, one column per figure the digest holds, for example DigestVar.digestCounts.usage.days|

Every other property a digest input saved gets its own column in the same way. Figures the digest held but did not display are included. The label, hint text and list of figures to show, which the form author wrote, are not.

### User Profile Metadata

Each row also carries the profile of the user who filled in the form. The location columns follow the
levels of your location list. The table shows three levels as an example.

|Variable Name |	Meaning |
| ---------- | ------------------------------------------------|
|user-profile._id	|32-digit uuid identifying the registered user who filled the form|
|user-profile.item-1_firstOpenTime	|unix timestamp of when the form was opened|
|user-profile.item-1.first_name	|user's first name|
|user-profile.item-1.last_name	|user's last name|
|user-profile.item-1.gender	|user's gender|
|user-profile.item-1.phone	|user's phone number|
|user-profile.item-1.location.Region	|user's assigned Region|
|user-profile.item-1.location.District	|user's assigned District|
|user-profile.item-1.location.Village	|user's assigned Village|

### UNIX Timestamps conversion

To turn a unix timestamp into a date in Excel, add a column with this formula:

`=A2/(60*60*24000) +"1/1/1970"`

Replace `A2` with the cell that holds the timestamp. Format the column as a date, or date and time.

Use the timestamps to:

- **Check how long an assessment or subtest takes.** Find the subtests that take the most time.
- **Confirm when data was collected.** The timestamps change only if the user changes the device's date
  and time settings.

### Downloading data video

<iframe width="560" height="315" src="https://www.youtube.com/embed/sKrcRaCG-VE?cc_load_policy=1" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen=""></iframe>

## See also

- [App settings and Data exports](app-settings.md)
- [Creating a New Form](create-new-form.md)
- [Turning modules on and off](modules.md)
