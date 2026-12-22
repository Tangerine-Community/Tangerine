# Input Types

Press **Insert Here** inside a section to open **Add Elements**. It lists every question type, in nine groups:

<img src="../media/inputs1.png" width="570">

| Group | Question types |
|---|---|
| [Inputs](#inputs) | Text, Number, Email, On-screen keyboard |
| [Date/Time](#datetime) | Date, Partial Date, Ethiopian Date, Time |
| [Location](#location-group) | GPS, Location |
| [Lists](#lists) | Checkbox Group, Radio Buttons, Radio Blocks, Dropdown, Ranking |
| [Boolean](#boolean) | Checkbox, Toggle Button |
| [Media](#media) | Image, Photo Capture, Video Capture, Audio Playback, Audio Recording, Audio Recording NLP |
| [Html Containers](#html-containers) | HTML content container, HTML template, Repeatable HTML Group |
| [Specialty](#specialty) | Signature, Consent, QR Code Scanner, EF Touch, Acasi, Timed Grid, Untimed Grid, Conditional Gate, Prompt Box |

Every question type below is described the same way:

- **Settings** - the fields it has besides the common settings.
- **On the tablet** - what the respondent sees and does.
- **In the data** - what is saved and which CSV columns it gets.

The screenshots show each question as it looks on the tablet.

## Common settings

Most question types share these fields:

<img src="../media/inputVar.png" width="570">

- **Variable name** - must be unique in the form. It names the question's CSV column. Use lowercase letters, numbers and underscores only (for example `age`).
- **Label** - the question shown to the respondent (for example "How old are you?").
- **Question number** - shown before the label, which moves the question to the right.
- **Hint Text** - help shown under the label (for example "Enter the child's age or year of birth").

Switches:

- **Required** - the respondent must answer before moving on or finishing the form.
- **Disabled** - the question shows, but its answer cannot be changed.
- **Hidden** - the question does not show and cannot be answered.
- **Is Identifier (PII/PHI)** - marks personal information, so it can be left out of the CSV export to share de-identified data.

The **Conditional Display** tab:

- **Skip if** - the question is skipped when the condition is true.
- **Show if** - the question shows only when the condition is true.

See [skip logic examples](skip-logic.md).

The **Validation** tab:

- **Valid if** and **Error text** - the answer is accepted only when the condition is true; otherwise the error text shows.
- **Warn if** and **Warning Text** - the warning shows once when the condition is true. Pressing **Next** again moves on.

See [validation examples](validation.md).

**Record response times** is a switch on the form settings page. When it is on, every question saves three times next to its answer: when it was first shown (`startTime`), first answered (`firstSelectionTime`) and last answered (`selectionTime`). The CSV export has a column for each. When it is off, no times are saved.

**CSV column names.** A question's column is `<form id>.<section id>.<variable name>`. Below, `…name` stands for that full name. For example, the `age` question in section `item1` of form `household` is `household.item1.age`.

## Inputs

### Text

The respondent types any text.

<img src="../media/input-text.png" width="570">

**Settings**

- **Inner Label** - grey text inside the empty box. Default: "Enter your response to above question here".
- **Allowed pattern** (Validation tab) - the characters the respondent may type, as a regular expression. Any other character is ignored. For example, `[0-9.]` allows digits and a point. It does not check the whole answer; use **Valid if** for that. See [Decimals and codes](validation.md#decimals-and-codes).

**On the tablet** - the respondent taps the box and types.

**In the data** - the text, in column `…name`.

### Number

The respondent types a number. Tablets open the number keyboard.

<img src="../media/input-number.png" width="570">

**Settings**

- **Inner Label** and **Allowed pattern** - as for Text.
- **Minimum** and **Maximum** - the smallest and largest number accepted.

Only whole numbers are accepted. For a decimal, use a Text question: see [Decimals and codes](validation.md#decimals-and-codes).

**On the tablet** - letters cannot be typed. A number outside the minimum and maximum is not accepted.

**In the data** - the number, in column `…name`.

### Email

The respondent types an email address.

<img src="../media/input-email.png" width="570">

**Settings**

- **Inner Label** - as for Text.

**On the tablet** - an answer that is not an email address is not accepted.

**In the data** - the address, in column `…name`.

### On-screen keyboard

The respondent types with large keys on the screen instead of the tablet keyboard. It is mostly used in self-administered evaluations, for example "Type the word that you hear".

<img src="../media/input-keyboard.png" width="570">

**Settings**

- **Keys** - the keys to show, separated by spaces (for example `a b c d e`).
- **Prefix** and **Postfix** - text shown before and after the typed answer.

**On the tablet** - each key adds its letter to the answer. The eraser key removes the last letter.

**In the data** - the typed text, in column `…name`.

## Date/Time

### Date

The respondent picks a date from a calendar.

<img src="../media/input-date.png" width="570">

**Settings** - only the common settings.

**On the tablet** - tap the box or the calendar icon to pick a date.

**In the data** - the date as `YYYY-MM-DD`, in column `…name`.

### Partial Date

A date where the day, month or year may be unknown, such as a date of birth.

<img src="../media/input-partial-date.png" width="570">

**Settings**

- **Show today button** - adds a **Today** button that fills in today's date.
- **Allow unknown day**, **Allow unknown month**, **Allow unknown year** - adds an "Unknown" choice to that list.
- **Disallow future date** - a date after today is not accepted.
- **Missing date error text**, **Invalid date error text**, **Future date error text** - the messages shown for each problem.
- **Minimum year** and **Maximum year** - the range of the year list.

**On the tablet** - the respondent picks the day, month and year from three lists. The round-arrow button clears them.

**In the data** - the date as `YYYY-MM-DD`, in column `…name`. An unknown day or month is saved as `99`, an unknown year as `9999`.

### Ethiopian Date

The same as Partial Date, using the Ethiopian calendar.

<img src="../media/input-ethio-date.png" width="570">

**Settings** - the same as Partial Date.

**On the tablet** - the day, month and year lists follow the Ethiopian calendar.

**In the data** - the Ethiopian date as `YYYY-MM-DD`, in column `…name`.

### Time

The respondent picks a time.

<img src="../media/input-time.png" width="570">

**Settings** - only the common settings.

**On the tablet** - tap the box to pick hours and minutes.

**In the data** - the time as `HH:MM` (24-hour), in column `…name`.

## Location group

### GPS

Records where the tablet is (latitude and longitude). Put a GPS question in its own section.

<img src="../media/input-gps.png" width="570">

**Settings** - only the common settings.

**On the tablet** - the question shows the latitude, longitude and accuracy as soon as the tablet finds its position, and rates the accuracy (for example "Good").

**In the data** - columns `…name.latitude`, `…name.longitude` and `…name.accuracy` (in metres).

### Location

Dropdowns for a place from the group's location list, such as county and school.

<img src="../media/input-location.png" width="570">

**Settings**

- **Location list** - which of the group's location lists to use.
- **Show levels** - tick the levels to show (for example county and school).
- **show meta-data** - shows the fields of the picked place.
- **Metadata Labels** - a template with `${field}` placeholders for the fields of the picked place, for example `${label} (${id}) Lat: ${latitude}`. Leave it blank to list every field. Any other `${...}` expression shows nothing.
- **Filter by locations in the user profile?** - lists only the places the user is assigned to.

**On the tablet**

- The respondent picks each level in turn. Each list shows only the places inside the level above.
- A search box sits above the lists. Type part of a place name to list the matching places from every shown level, each with its level in brackets. Tap a result to fill every level down to that place; the levels below it stay open.

**In the data** - for each level, the place id in column `…name.<level>` and its label in `…name.<level>_label`, plus a column for each other field of the place (`…name.<level>_<field>`).

!!! Warning
    Without a location list, no place shows and the question stays "loading".

!!! warning "Grouping on the tablet needs a Location question"
    The list of complete and incomplete forms on the tablet can be grouped by location. It reads the place
    from the form's Location question, so forms without one all fall under **No location**. See
    [Find your forms](../../data-collector/data-collector.md#find-your-forms).

!!! warning "Coach groups"
    The Coach home screen groups schools by area. Without a Location question in the visit form, and a level
    above the school in the location list, that grouping does not work.

#### Set up a location list

Create the list and its levels before you add a Location question. See [Location lists](location-lists.md).

## Lists

Checkbox Group, Radio Buttons and Radio Blocks share two layout settings:

- **Layout** - **List** (one option per line, the default), **Wrap** (options side by side, wrapping), **Squares** (equal tiles) or **Fit** (all options on one row).
- **Option pictures** (Checkbox Group and Radio Blocks) - **Picture beside the text** (default), **Picture above the text** or **Picture fills the tile**.

Each option has a **Value** (saved in the data) and a **Label** (shown to the respondent). Press **Add another** to add an option.

### Checkbox Group

The respondent ticks one or more options.

<img src="../media/input-books.png" width="570">

**Settings**

- **Layout** and **Option pictures** - see above.
- Per option: **Value**, **Label**, **Image** (a picture for the option) and **Mutually exclusive** (ticking it clears the other options, for example "None").

**On the tablet** - tap an option to tick or untick it.

**In the data** - one column per option, `…name_<option value>`, holding `1` when ticked and `0` when not.

### Radio Buttons

The respondent picks one option.

<img src="../media/input-radio.png" width="570">

**Settings**

- **Layout** - see above.
- Per option: **Value**, **Label** and **Correct**. **Correct** works with the section's **Threshold**: with a threshold of 4, the section stops (hides the remaining questions) after 4 answers in a row that are not correct. Use it for EGMA tasks, for example.

**On the tablet** - tap an option to pick it. Picking another option replaces it.

**In the data** - the picked option's value, in column `…name`.

### Radio Blocks

The respondent picks one of several large tiles, which can have a picture and a sound.

<img src="../media/input-radio-blocks.png" width="570">

**Settings**

- **Orientation** - **Columns** (default) or **Rows**.
- **Layout** and **Option pictures** - see above.
- Per option: **Value**, **Label**, **Correct**, **Image** and **Sound** (played when the tile is tapped).

**On the tablet** - tap a tile to pick it. The picked tile has a green border.

**In the data** - the picked option's value, in column `…name`.

### Dropdown

The respondent picks one option from a list. Use it when there are many options.

<img src="../media/input-select.png" width="570">

**Settings** - per option: **Value** and **Label**.

**On the tablet** - tap the box to open the list, then tap an option.

**In the data** - the picked option's value, in column `…name`.

### Ranking

The respondent taps the options in order of preference.

<img src="../media/input-favorite-fruits.png" width="570">

**Settings**

- Per option: **Value** and **Label**.
- **At least** and **At most** (Validation tab) - see the table below.

**On the tablet**

- Each tap puts the next number in the top-right corner of the option (top-left in a right-to-left language). The first tap is 1, the second is 2, and so on.
- The options stay in place. Only the numbers change.
- Tapping a ranked option removes its rank. Each rank after it goes down by one (3 becomes 2), so there are no gaps.
- The question shows "Tap the items in order of preference" under the label. Text in **Hint Text** replaces it.

| Setting | Where | What the respondent must do |
|---|---|---|
| **Required** only | Question tab | Rank every option |
| **Required** + **At least** N | Question + Validation tabs | Rank at least N options |
| **At most** N | Validation tab | Rank no more than N; further options are disabled |
| **Required** + **At least** N + **At most** N | Question + Validation tabs | Rank exactly the top N |
| Not required | Question tab | Nothing; any ranking (or none) is accepted |
| **Valid if**, **Error text**, **Warn if** | Validation tab | Same as any other question |
| **Skip if**, **Show if** | Conditional Display tab | A skipped or hidden ranking is not checked |

- **At least** has an effect only with **Required** on.
- With **At most** and **Required** on but no **At least**, one ranked option is enough.
- To ask for exactly the top 3, turn on **Required** and set **At least** and **At most** to 3.
- Leave both fields empty when every option must be ordered.
- Set **Error text** on the Validation tab. Without it, an incomplete ranking shows only an error icon.

**In the data** - one column per option, `…name.<option value>`, holding that option's rank. An unranked option is empty. For the example above (question `favorite_fruits` in section `item1`):

| …item1.favorite_fruits.apple | …item1.favorite_fruits.banana | …item1.favorite_fruits.mango | …item1.favorite_fruits.orange |
|---|---|---|---|
| 2 | | 1 | 3 |

## Boolean

### Checkbox

A single checkbox. The label is the text beside the box.

<img src="../media/input-checkbox.png" width="570">

**Settings** - only the common settings.

**On the tablet** - tap to tick or untick.

**In the data** - `1` when ticked and `0` when not, in column `…name`.

### Toggle Button

An on/off switch. The label is the text beside the switch.

<img src="../media/input-toggle.png" width="570">

**Settings** - only the common settings.

**On the tablet** - tap to switch on or off.

**In the data** - `on` when switched on and empty when off, in column `…name`.

## Media

Photo Capture, Video Capture and Audio Recording save their files on the server, not inside the form data. This is the same on the tablet (APK and PWA) and in online surveys. An online survey uploads them when the respondent submits, before it saves the answers; if the upload fails, the respondent sees **Retry upload** (see [Submitting an online survey](../../data-collector/deployment.md#submitting-an-online-survey)). In the CSV export, their column holds a link to the file.

Video Capture and Audio Recording save the recording every 5 seconds while it records, so a crash or a closed app loses at most the last 5 seconds. Both stop by themselves at the max length.

The buttons of these questions (Capture, Record, Play, Stop, Delete), their messages and the **Recording** badge follow the app's language. In an online survey they change as soon as the respondent picks another language; on a tablet, after the language is changed in Settings. English, French and Spanish (Guatemala) have these strings.

### Image

Shows a picture. The respondent does not answer it.

<img src="../media/input-image.png" alt="A picture in a form" width="150">

**Settings**

- **Select Image File** - a picture from the group's assets.
- **Width** - the width of the picture, in pixels.

**On the tablet** - the picture shows in the section.

**In the data** - nothing is saved.

### Photo Capture

Takes a photo with the tablet's back camera.

<img src="../media/input-photo.png" width="570">

**Settings**

- **Photo size** - how large the saved photo is, measured on its longest side. A larger photo is sharper but takes longer to sync. A new question is **Small**.
- **Hide output** - hides the saved photo's data under the question.

| Photo size | Longest side | JPEG quality | Typical file |
|---|---|---|---|
| **Small** (default) | 640 px | 70% | ~60 KB |
| Medium | 1280 px | 80% | ~250 KB |
| High | 1920 px | 85% | ~600 KB |

Photo file sizes are estimates, because a photo with a lot of detail uses more data. Small is enough to see who or what is in the photo. Choose Medium or High when someone must read text in the photo, such as a document or a register.

A question made before Photo size existed shows **Current: N px** and keeps that size until you choose another.

**On the tablet** - the camera picture shows with a red border. **Capture** takes the photo, and the border turns green. **Clear** deletes it so a new one can be taken.

**In the data** - a link to the photo, in column `…name`.

### Video Capture

Records video with the tablet camera. It works on the APK, the PWA and in online surveys.

<img src="../media/input-video.png" width="570">

**Settings**

- **Front camera** - records with the camera on the screen side of the tablet. Off (the default) uses the back camera, which films away from the person holding the tablet. If the tablet has no camera on the chosen side, it uses any camera it has.
- **Record Audio** - records sound with the video (32 kbps). Off records a silent video.
- **Max length** - how long the video can be: 5, 15, 30 or 60 minutes. **Default** means 5 minutes. The max length sets the resolution and quality, so the file can never grow past the size in the table below.

| Max length | Video quality | Largest file |
|---|---|---|
| **5 min** (default) | 720p, 1.5 Mbps | ~57 MB |
| 15 min | 720p, 1 Mbps | ~116 MB |
| 30 min | 480p, 600 kbps | ~142 MB |
| 60 min | 360p, 350 kbps | ~172 MB |

Video sizes are estimates, because video uses more data when the picture moves a lot.

An older question that had **No Video Constraints** loses that setting when you save it. It then uses the camera you chose above.

**On the tablet** - **Record** starts and stops the recording. **Play** plays it back. With **Required** on, the form cannot move on until a video is recorded.

**In the data** - a link to the video, in column `…name`.

### Audio Playback

Plays a sound file, such as instructions. The respondent does not answer it.

<img src="../media/input-playback.png" width="570">

**Settings**

- **Audio source** - the sound file, from the group's assets.
- **Show Audio Playback Controls?** - shows the play button, progress bar and volume. On by default.

**On the tablet** - tap play to listen.

**In the data** - nothing is saved.

### Audio Recording

Records the assessor or participant with the tablet microphone. Audio is recorded as Opus.

<img src="../media/input-recording.png" width="570">

**Settings**

- **Minimum Duration (seconds)** - the shortest recording accepted. A shorter one shows "Recording must be at least ... seconds long" and the form cannot move on. Leave it empty for no minimum.
- **Max length** - how long the recording can be: 5, 15, 30 or 60 minutes. **Default** means 5 minutes, or 60 minutes with **Record in the background**. The max length sets the quality, so the file can never grow past the size in the table below.
- **Record in the background** - records with no buttons. It never stops the assessor from moving on.
    - It starts by itself when the section that holds the question first opens.
    - It keeps recording across the sections that follow. It stops when the form is submitted or closed, or at the max length.
    - Only one background recording runs at a time. When a later section starts its own background recording, the earlier one stops and is saved.
    - Going back to an earlier section does not record it again.
    - If a form is resumed, the recording continues in a new part (`_p2`, `_p3`, ...). The max length counts all parts together.
    - A **Recording** badge shows while it records (see below).

| Max length | Audio quality | Largest file |
|---|---|---|
| **5 min** (default) | 64 kbps, full band (48 kHz) | 2.4 MB |
| 15 min | 32 kbps, full band (48 kHz) | 3.6 MB |
| 30 min | 24 kbps, super-wideband (24 kHz) | 5.4 MB |
| 60 min | 16 kbps, wideband (16 kHz) | 7.2 MB |

Even at 16 kbps, speech stays clear.

**On the tablet** - **Record** starts the recording and **Stop** ends it; it can then be played back or deleted. With **Required** on, the form cannot move on until a recording is made, and a running recording must be stopped first.

**While a background recording runs**, a **Recording** badge with a blinking red dot and the elapsed time stays at the top left, just below the header (top right in a right-to-left language), on every section, until the recording stops. It never covers the buttons of a timed or untimed grid: when a grid's buttons are pinned to the top of the screen, they sit below the badge. A normal recording (with the Record button) does not show the badge; it shows its own timer in the question.

<img src="../media/recording-badge.png" width="570">

<img src="../media/recording-badge-grid.png" width="570">

**In the data** - a link to the recording, in column `…name`. A resumed background recording has one file per part: part 1 keeps the plain name, and the later parts end in `_p2`, `_p3`, and so on. The CSV export has a link column for each part (`…name`, `…name_p2`, `…name_p3`, ...). A part that was never recorded shows `UNDEFINED`.

### Audio Recording NLP

Sends the recording of an Audio Recording question on the same page to a speech-recognition (NLP) model, and shows and saves the model's results. English and Swahili are supported.

<img src="../media/input-recording-nlp.png" width="570">

**Settings**

- **NLP Model URL** - where the speech model is.
- **Stimuli** - the text the respondent reads aloud.
- **Language** - English or Swahili.
- **Connected Audio Recording** - the Audio Recording question whose recording is analysed.

**On the tablet** - the recorded audio can be played back, and the results show under it.

**In the data** - the model's results, in columns starting with `…name`.

## Html Containers

### HTML content container

Shows headers, instructions or transition messages. The respondent does not answer it. Use **Show if** to show different text after different answers.

<img src="../media/input-box.png" width="570">

**Settings**

- **Template HTML** - the content, in HTML (for example `<br>` for a line break, `<b>text</b>` for bold text).

The toolbar above the HTML box formats text without typing tags: select text and press Bold, Italic, Underline, Heading, Paragraph, Bullet list, Numbered list or Link, or press a button with nothing selected to insert an example. Image inserts an image tag for a file in the group's assets.

You can paste from Microsoft Word: bold, italic, underline, headings, paragraphs, lists, tables and web links are kept, and Word's fonts, colours and styles are removed. Pictures pasted from Word are not kept; upload them to the group's assets and use Image.

The Preview under the HTML box shows how the content looks on the tablet and updates as you type. It is not saved. Any other HTML stays exactly as you wrote it; change it in the HTML box.

**On the tablet** - the content shows in the section.

**In the data** - nothing is saved.

!!! Tip
    Assessments usually start with instructions. Put them in an HTML content container in the same section as the grid that follows.

### HTML template

Like the HTML content container, but the content can include answers from the form with `${...}` placeholders, for example "Thank you. The child's name is ${getValue('child_name')}."

<img src="../media/input-template.png" width="570">

**Settings**

- **Template HTML** - the content. The toolbar is the same as for the HTML content container, plus **Insert ${}**, which adds a placeholder.

**On the tablet** - the content shows with the placeholders filled in.

**In the data** - nothing is saved.

### Repeatable HTML Group

Asks the same questions several times, when you don't know how many times are needed (for example once per household member).

<img src="../media/input-member.png" width="570">

**Settings** (on the group's start band)

- **Namespace** - the group's name in the data.
- **Initial count** - how many copies show when the form opens. Default: 1.
- **Max count** - the most copies the respondent can add. Leave it empty for no limit.

**On the tablet**

- The respondent sees one card for each copy of the questions. The cards are titled with the group's label and a number: "Household member 1", "Household member 2", and so on.
- **Add another** adds a copy at the end.
- A count next to **Add another** shows how many copies there are. When the group has a maximum, it shows "N of M", for example "2 of 5".
- When the maximum is reached, **Add another** is switched off and "Maximum reached" shows.
- The X button on a card removes that copy. The copies after it are renumbered, and their answers move with them.
- If the copy has answers, the respondent is asked to confirm before it is removed.
- The last copy cannot be removed.

Put validation on the questions inside the group: **Required**, **Valid if** and **Error text** on an inner question apply to that question in every copy. **Required** on the group itself has no effect.

When **Skip if** or **Show if** on the group's start band skips the group, the required questions inside it do not block **Next**. When the group shows again, they are required again.

**In the editor**

The editor shows a group as two bands: **Start of repeatable group** and **End of repeatable group**. The questions between the bands are indented with an orange line; these are the questions that repeat.

<img src="../media/repeatable_group_editor.png" width="570">

- Each question inside the group has its own card, with the same **Edit**, skip logic and validation tabs as any other question.
- To add a question to the group, press **Insert Here** under the start band or under any question inside the group. **Insert Here** under the end band adds the question after the group.
- Drag a card between the bands to move it into the group, or outside the bands to take it out.
- Edit the start band to set the group's **Namespace**, **Initial count**, **Max count**, label, skip logic and validation.
- The end band has no settings of its own. Deleting the start band leaves its questions outside any group.
- The form is saved in the same format as before, so older forms open and save unchanged.

A group that also holds custom HTML (anything that is not a question) stays as one card with its markup in a **Template** box, so nothing is lost.

**In the data** - each question inside the group is saved as `<group name>.<copy number>.<question name>`. Copy numbers start at 0: the `age` question in the second copy of group `member` is `member.1.age`. The CSV export has one column per question per copy, `<form id>.<section id>.<group name>.<copy number>.<question name>`. For the household example (group `member` in section `item1`):

| …item1.member.0.member_name | …item1.member.0.member_age | …item1.member.1.member_name | …item1.member.1.member_age |
|---|---|---|---|
| Amina | 34 | Joseph | 9 |

A response with fewer copies leaves the extra columns empty.

## Specialty

### Signature

Collects a signature, for example for consent or for delivery of materials.

<img src="../media/input-signature.png" width="570">

**Settings** - only the common settings.

**On the tablet** - the person signs inside the box with a finger. **Accept** saves the signature. **Clear** wipes it to sign again.

**In the data** - a link to the signature picture, in column `…name`.

### Consent

Asks for consent. Answering **No** ends the form. Put a consent question in its own section.

<img src="../media/input-consent.png" width="570">

**Settings**

- **Prompt** - the consent question.
- **Display confirmation message if No?** - asks the assessor to confirm before the form ends.

**On the tablet** - **Yes, Continue** goes on with the form. **No, Stop** ends it.

**In the data** - `yes` or `no`, in column `…name`.

### QR Code Scanner

Scans a QR code, a Data Matrix code or a barcode such as an ISBN number. Use it for student numbers or a book inventory, for example.

<img src="../media/input-qr.png" width="570">

**Settings**

- **Hide output** - hides the scanned text under the question.

**On the tablet** - **Scan** opens the camera. Hold the code in front of it; the scanned text shows in the box.

**In the data** - the scanned text, in column `…name`.

### EF Touch

The Executive Function (EF Touch) question: the child taps pictures, with sounds, time limits and feedback, to measure executive function. Contact us for a demo.

<img src="../media/input-eftouch.png" width="570">

**Settings**

- **Open sound**, **Input sound**, **Transition sound** - sounds played when the question opens, on each tap, and when it moves on.
- **Transition delay** and **Transition message** - the pause and message before moving on.
- **Time limit**, **Warning time**, **Warning message** - how long the child has, and the warning shown before time runs out.
- **Multi select** - how many pictures the child can pick.
- **Go next on selection** and **Go next on time limit** - move on by itself after a pick or when time runs out.
- **Required correct**, **Required all** - what counts as a complete answer.
- **If incorrect selection, then highlight correct answers.** and **Incorrect message** - feedback after a wrong pick.
- **Disable after selection** - a picture cannot be tapped again.
- **Options markup** - the pictures, as `<option>` tags.

**On the tablet** - the child taps a picture to pick it.

**In the data** - columns `…name.selection` (the picked values, separated by `|`) and `…name.correct`, plus the response times.

### Acasi

Audio computer-assisted self-interview. The assessor hands the tablet to the participant, who listens to each question and answers by tapping a picture, in private.

<img src="../media/input-acasi.png" width="570">

**Settings**

- **Path to audio file that plays when the page loads** - the question's sound.
- **Path to images** - the answer pictures, separated by commas.
- **Path to each audio file** - the sound for each picture, in the same order.
- **Transition sound** - played when the question moves on.

**On the tablet** - the question's sound plays when the page opens; **Replay** plays it again. Tapping a picture plays its sound and picks it.

**In the data** - the name of the picked picture, in column `…name`.

### Timed Grid

A grid of items (letters, words or sums) read against a timer, as in EGRA and EGMA subtests.

<img src="../media/input-timed.png" width="570">

**Settings**

- **Number of columns** - fewer columns for longer items, such as words or sums.
- **Duration in seconds** - the time allowed, for example 60.
- **Capture Item at** - the second at which to record the item the child had reached (must be less than the duration).
- **Auto Stop** - stops the grid after this many incorrect items in a row. With **Auto Stop Mode** set to **First X items** (default), only the first items count: with 10, a child who gets the first 10 items wrong stops, but a child who gets 4 right and then 10 wrong does not. **Apply to any consecutive items** counts any run of incorrect items.
- **Show text labels on the control buttons** - adds words under the button icons.
- **Mark entire rows** - adds a button to mark a whole row incorrect, for example when the child skipped a row.
- **Button font size (optional)** - the size of the item text.
- **Options** - the items, separated by spaces. Remove extra spaces.

**On the tablet**

- Press play to start the timer. Tap an item to mark it incorrect; tap again to unmark it.
- When time runs out, or the assessor presses stop, the assessor taps the last item the child attempted.
- The buttons stay pinned to the top of the screen when the grid scrolls.

**In the data** - one column per item, `…name_<item>`: `1` correct, `0` incorrect, `.` not attempted (after the last attempted item). Also `…name.duration`, `…name.time_remaining`, `…name.gridAutoStopped`, `…name.autoStop`, `…name.item_at_time`, `…name.time_intermediate_captured`, `…name.number_of_items_correct`, `…name.number_of_items_attempted` and `…name.items_per_minute`.

### Untimed Grid

The same as the Timed Grid, without a timer.

<img src="../media/input-untimed.png" width="570">

**Settings** - the same as the Timed Grid, without **Duration** and **Capture Item at**.

**On the tablet** - tap items to mark them incorrect. Then press the last-attempted button and tap the last item the child attempted.

**In the data** - one column per item, `…name_<item>`, as for the Timed Grid. Also `…name.number_of_items_correct`, `…name.number_of_items_attempted`, `…name.gridAutoStopped` and `…name.autoStop`.

### Conditional Gate

A checkpoint that blocks **Next** until form logic marks it as passed, for example after a check with the server.

<img src="../media/input-gate.png" width="570">

**Settings**

- **In progress message** - shown while the gate is closed. Default: "Working...".
- **Success message** - shown once it is passed. Default: "Done."
- **Invisible** - hides the gate; it still blocks **Next**.

**On the tablet** - an empty box with the in-progress message, which becomes a tick with the success message once the gate is passed.

**In the data** - no CSV column.

### Prompt Box

A character or picture that plays a spoken prompt, usually to read questions aloud to a child. It can play the sounds of the options of a Radio Blocks question.

<img src="../media/input-prompt-box.png" width="570">

**Settings**

- **Which side should the prompt box appear on?** - left or right.
- Per option: **Value**, **Label**, **Image**, **Sound**, **Play on Open** (plays when the section opens) and **Prompt For** (a Radio Blocks question whose options it reads out).

**On the tablet** - tap a picture to play its sound. While it plays, the other pictures dim.

**In the data** - one column per option, `…name.<option value>`.

## Copying Items

To reuse a question, press the copy icon on it. The copy has all the original content except the variable name, which is set to `widget_` followed by random letters and numbers. Edit the copy as needed.

<img src="../media/copying_items.png" width="570">
