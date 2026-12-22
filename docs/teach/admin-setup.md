# Set up a Teach group

Tangerine:Teach is the classroom app: teachers keep their classes, register children, take attendance and
assess each subject on a tablet. This page is for the person who sets up a Teach group in the editor.

## What a new Teach group comes with

With the **class** module on (your system administrator adds `class` to `T_MODULES`), every new group
starts as a Teach group and gets:

- **Class Registration**: the tablet's Add Class form.
- **Student Registration**, **Attendance**, **Scores** and **Student Log**.
- **Math (sample)** and **Language (sample)**: two example assessment forms.
- A **class curriculum list** with one grade and two groups, each pointing at one sample form:

```
Grade 1
├── Mathematics (group) → Mathematics (subject) → Math (sample)
└── Language    (group) → Language    (subject) → Language (sample)
```

A teacher can add a Grade 1 class and assess it straight away. Replace the samples with your own grades,
groups and forms before you go live.

## 1. Make your assessment forms

Build one form per subject per grade, or reuse one form across grades. See
[Create a new form](../editor/getting-started-editor/create-new-form.md). Note each form's id
(`form-…`); the curriculum list points at it.

## 2. Write the class curriculum list

The list, `locations/class-curriculum-list.json`, says which grades exist, how each grade is split into
groups, and which form each subject uses. Edit it under **Configure → Location Lists**.

<img src="../media/teach-location-lists.png" alt="Configure, Location Lists: the group location list and the Class Curriculum List" width="700">

- **Grade**: a year of schooling, for example Grade 3.
- **Group**: one class's worth of teaching inside a grade, with its own teacher and records. Usually one
  group per subject: Language, Mathematics, Science.
- **Subject**: what is assessed. Each subject carries the `formId` of its form.

Write every new list with the three levels Grade → Group → Subject. Groups are how several teachers
teach the same children without getting in each other's way: each group is its own class, so the
Mathematics teacher and the Language teacher of Grade 3 each keep their own attendance, scores and
records. A list with only Grade → Subject still works (see
[Groups set up before groups existed](#groups-set-up-before-groups-existed)).

The [roster guide](../editor/getting-started-editor/roster.md#the-class-curriculum-list-teach) explains
groups in full and shows the file.

On Add Class, each tick box shows the subject label from the list, then the form title in brackets, for
example "Mathematics (Math Grade 3)". Inside a class, the subject shows the form title. Give each form a
clear title.

A class keeps the forms it was made with. Changing the list changes what new classes get, not the classes
that already exist.

## 3. Set the Teach options

Under the group's app configuration, `teachProperties` sets the terms (units), the colour thresholds for
attendance, scores and behaviour, and `studentRegistrationFields`. List the student name fields there
(for example `student_name` and `student_surname`), or the class lists show children with no name. See
[Teach](../editor/advanced-form-programming/teach.md).

### Attendance

The group's **Attendance** form decides what a teacher can pick for each child and what is asked next.
You change it in the editor like any other form, then release the app. Without the steps below the
tablet offers only Present and Absent.

**1. Add the status question.** Open the Attendance form and add a **Radio Blocks** (or **Radio
Buttons**) question after the hidden fields. Its **variable name must be exactly `status`**. Add one
option per status. The option's **value** tells Teach what it means; the **label** is what the teacher
sees, in any language, and each option can also have an **image**:

| Value | Meaning | Counts as present? |
|---|---|---|
| `1` | Present | Yes |
| `2` | Absent | No |
| `3` | Left early | No |
| any other value, for example `4` | Your own status, for example **Late** | No: it is saved and shown, but counted as absent |

```html
<tangy-radio-blocks name="status" label="Status">
  <option value="1" image="./assets/media/present.png">Present</option>
  <option value="2" image="./assets/media/absent.png">Absent</option>
  <option value="3" image="./assets/media/left-early.png">Left early</option>
  <option value="4" image="./assets/media/late.png">Late</option>
</tangy-radio-blocks>
```

Only `1` counts toward a child's attendance percentage.

**2. Add follow-up questions.** Any question placed **after** `status` is asked in a pop-up when the
teacher picks a status. Give it its own variable name (the answer is saved under that name) and a
**show-if** naming the status value, written exactly like this: `getValue('status') === '2'`. A question
with no show-if is asked for every status. **Required** questions must be answered before Save.

```html
<tangy-radio-buttons name="absent_reason" label="Why absent" show-if="getValue('status') === '2'">
  <option value="sick">Sick</option><option value="travel">Travel</option>
</tangy-radio-buttons>
<tangy-input name="early_time" type="time" label="Time left" show-if="getValue('status') === '3'"></tangy-input>
<tangy-radio-buttons name="early_reason" required label="Why left early" show-if="getValue('status') === '3'">
  <option value="clinic">Clinic</option><option value="other">Other</option>
</tangy-radio-buttons>
<tangy-input name="late_time" type="time" label="Time arrived" show-if="getValue('status') === '4'"></tangy-input>
```

**3. Ask why a child was away when they come back.** Add a question whose show-if names the Present value
and `missed_sessions` (how many registers in a row the child was just absent from):

```html
<tangy-radio-buttons name="absence_reason" required label="Reason for absence"
    show-if="getValue('status') === '1' && getValue('missed_sessions') > 0">
  <option value="health">Health</option><option value="transport">Transport</option>
</tangy-radio-buttons>
```

It is asked when the teacher marks a returning child Present, and a child who is Present by default gets an
**Add reason** link on their card. The answer is saved on today's register and on each day missed.

Show-if must use these simple forms only: `getValue('status') === 'value'`, optionally with
`&& getValue('missed_sessions') > N` (also `>=`, `<`, `<=`, `==`, `!=`). Images go in the group's media
folder. The full field list is in the [Teach data dictionary](../developer/teach-data-dictionary.md).

### Learners who leave a class

On a child's record the teacher taps **Actions** (⋮), picks why the child is leaving, sets the **last day
in class** (today or earlier) and can add a note, such as the school they went to. The child leaves the
class list at once. A register for a day on or before the last day still lists them, and **Undo** brings
them back.

`teachProperties.studentLeaveReasons` sets the reasons the teacher can pick. Each has an `id`, which is
saved and exported, and a `label`, which the teacher sees. Without the setting the only reason is
**Transferred**.

**Where to set it.** Add `studentLeaveReasons` inside the `teachProperties` object of the group's
`data/groups/<groupId>/client/app-config.json`, then release the app (**Deploy → Releases**). Tablets get
the new list with the release. The editor documentation has the same setting under
[Teach](../editor/advanced-form-programming/teach.md#learners-who-leave-a-class).

Pick reasons that fit your programme. **Not my student** suits any group: it is for a child who was added
to the wrong class, so the teacher can take them off the list without calling it a transfer.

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

Keep an `id` once teachers have used it: the reports and exports read it. Change the `label` freely. Each
leave is saved as a **Placement Log** record (`reason`, `effectiveDate`, `note`), so it is in the CSV and
MySQL exports of that form.

### Behaviour

Behaviour is on when `teachProperties.useBehaviorFeature` is `true` (the default for new groups). The
group comes with a **Behavior** form (`form-internal-behaviour`, not listed on the home screen). You can
replace its questions with your own: keep its form id, and keep the section's id the same as the form id.

**The scoring contract: every behaviour score is a percentage, 0 to 100.** Whichever scoring you choose,
default or custom, the tablet shows and colours the form's score normalised to 100. There is no fixed
maximum: a form with 4 questions and a form with 12 both score out of 100.

Turn on scoring for the section: open the section and tick **This section includes scoring in section
header**. When the form is submitted, Tangerine adds the score to the response by itself: the points, the
maximum and the percentage. The tablet shows the percentage. You do not add any score field yourself.

The **Behavior** form that comes with the group asks 12 questions answered 0 to 3 and already uses custom
scoring (below) that returns 0 to 100. To score behaviour your own way, edit this form and change its
**Custom scoring logic**, or clear it and use default scoring. Nothing else needs to change.

**Default scoring.** Under the scoring settings, toggle the questions that count. Each question gives
points out of a maximum:

| Question type | Points | Maximum |
|---|---|---|
| Radio buttons, select | The value of the chosen option | The highest option value |
| Checkbox group | The values of the ticked options, added up | The highest option value |
| Single checkbox | 1 if ticked, 0 if not | 1 |
| Number input | The number entered (blank counts as 0) | The input's **max**, or 100 if it has none |
| Grid (timed or untimed) | Percent correct | 100 |
| Any other question | Its value | 1 |

The percentage is all points divided by all maximums, times 100, rounded. If the section has a grid, the
score is the average of its grids' percentages and other questions are ignored. Use numbers as option
values: an option value that is not a number makes that question's maximum the number of options.

**Custom scoring.** For any other rule, write a formula in the section's **Custom scoring logic**. The
result is taken as the percentage, so make it 0 to 100. Example: four questions answered 0 (never) to 3
(often), where "often" is the worst, scored so that 100 means no concerns:

```js
Math.round((12 - (Number(getValue('q1')) + Number(getValue('q2')) + Number(getValue('q3')) + Number(getValue('q4')))) / 12 * 100)
```

12 is the highest possible total (4 questions × 3). All answers 0 gives 100; all answers 3 gives 0. The
group's Behavior form does the same over its 12 questions, dividing by 36 (12 × 3). A formula that returns
a raw total instead of 0 to 100 shows that total as the percentage.

The colours on the tablet come from `teachProperties.behaviorPrimaryThreshold` (default 70: green at or
above) and `behaviorSecondaryThreshold` (default 60: amber at or above; red below).

### Write the feedback teachers see

In the **Student Grouping** report a teacher taps a child and reads what to do next (see
[Student grouping and feedback](user-guide.md#student-grouping-and-feedback)). You write those messages, one
for each subtask and result range.

1. On **Author → Forms**, open the assessment form and choose the **Feedback Editor** tab. It lists the
   messages the form already has.
2. Press **Add Feedback**, or the pencil on a row to change a message.
3. Fill in the fields below and press **Save feedback**.
4. Repeat for each subtask and range, then [release the app](#6-release-the-app).

<img src="../media/teach-feedback-editor-list.png" alt="The Feedback Editor of a Teach form: one row per message with its subtask and percentile" width="570">

| Field | What to enter |
|---|---|
| **Kind** | Activity, Lesson or Other. |
| **Subtask** | The section of the form the message is about, or the whole form. |
| **Percentile** | The result range the message is for, for example 20% - 39%, or all ranges. |
| **Feedback message** | What the teacher reads. For headings and lists, type HTML tags such as `<h3>`, `<p>`, `<ul>` and `<li>`. |
| **Teacher nudge (optional)** | One short sentence. A customised Teach app shows it as the tip under the child in **Curriculum**. |
| **Custom JS Code** | Optional code for advanced cases. Leave it empty. |

<img src="../media/teach-feedback-editor-message.png" alt="One message open in the Feedback Editor" width="570">

A message is easier to use when it always has the same parts. For example:

- **In the student's words**: "I can follow a short story when you read it slowly. When it is long, I forget
  the beginning."
- **Teacher self-reflection**: Did I stop during the story to check that everyone was following?
- **Next steps**: Read a story of four sentences and ask about each one. Test again in two weeks.

Write at least one message for each low range of each subtask. For a range with no message the teacher sees
"No feedback is available for this selection."

The Coach app uses the same editor with other fields: see
[Author the feedback](../coach/authoring.md#3-author-the-feedback-the-feedback-editor-tab).

## 4. Choose how classes are made

| | On the tablet | With the Roster |
|---|---|---|
| Who | Each teacher | You, from a spreadsheet |
| How | Add Class: pick a grade, tick subjects | Import schools, teachers, students and assignments |
| Children | The teacher registers them in the class | Imported once, shared by every class of their stream |
| Best for | Small pilots, single schools | School systems, many teachers per grade |

With the Roster, two teachers can teach different subjects to the same children without registering
them twice. See [Roster](../editor/getting-started-editor/roster.md).

## 5. Sync settings

Under [Sync settings](../editor/getting-started-editor/sync-configuration.md):

- Set the group to **2-way** sync. Changes made on the server, such as closing a class, only reach
  tablets that download.
- For imported teachers, choose **By assignment** so each teacher downloads only their own classes.
- Choose **Open** or **Closed** registration, and give teachers the group entry code or their
  personal QR codes. See
  [Choose who may register](../data-collector/registration.md#for-administrators-choose-who-may-register).

## 6. Release the app

Release the app after every change to forms, the curriculum list or the app configuration. Tablets get the
change the next time they update. See [Deployment](../data-collector/deployment.md).

## Groups set up before groups existed

Older Teach groups have a list with only `Grade → Subject`. They keep working on the tablet. To use the
Roster's class import, your system administrator converts the list once; see
[Older lists with only Grade → Subject](../system-administrator/roster.md#older-lists-with-only-grade-subject).
Existing classes keep their subjects.

## See also

- [Using Teach on the tablet](user-guide.md)
- [Registration and login](../data-collector/registration.md)
- [Roster](../editor/getting-started-editor/roster.md)
- [Teach](../editor/advanced-form-programming/teach.md)
