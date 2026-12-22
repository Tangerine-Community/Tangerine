# Adding Sections and Question to a Form

A section is one screen on the tablet. Add sections to a form, then add items (questions and content) to
each section.

## Add a section

In the form editor, click **Add section**.

<img src="../media/add_section.png" alt="The Add section button" width="100">

Drag a section row to move it. The order of the rows is the order of screens on the tablet.

## Section Editor

When you add a section, or click **Edit** on one, the section editor opens.

<img src="../media/sectionEditor.png" alt="The section editor" width="570">

To rename the section, click the pen icon on the right of the section header and change the **title**.
Change any other option, then click **Submit** to save.

<img src="../media/sectionEditor.gif" alt="Editing a section" width="570">

## Section Options

- **Show this item in the summary at the end**: shows this section on the summary screen after the form.
  Tick it only for a section that holds a summary or feedback.
- **Hide the back button**: removes **Back** from this section on the tablet.
- **Hide the next button**: removes **Next**. Use it when an answer moves the user on, as some EF Touch
  items do. Usually leave it unticked.
- **right-to-left orientation**: swaps **Back** and **Next** for right-to-left languages.
- **Hide navigation labels**: shows the **Back** and **Next** buttons as arrows, without text.
- **Hide navigation icons**: removes the arrows from **Back** and **Next**. With both options ticked, the
  buttons show neither text nor arrows.
- **on-open** and **on-change** logic: code that runs when the section opens or an answer changes. Use it
  for skip logic. See [Skip logic](skip-logic.md).
- **Threshold: Number of incorrect answers before disabling remaining questions**: for radio button
  questions only. Set the number of wrong answers in a row that stops the section. Mark one option of each
  question as **Correct**.

### Section scoring

!!! note "For Teach groups only"
    These rules apply to Teach forms whose score the tablet shows (scores and behaviour). Other groups'
    tablet screens do not show this score.

Tick **This section includes scoring in section header** to score a section. When the form is submitted,
Tangerine adds the score to the response by itself: the points, the maximum and the percentage (0 to 100).
You do not add any score field yourself.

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
result is taken as the percentage, so make it 0 to 100. Example: four questions answered 0 to 3, where 3
is the worst, scored so that 100 means no concerns:

```js
Math.round((12 - (Number(getValue('q1')) + Number(getValue('q2')) + Number(getValue('q3')) + Number(getValue('q4')))) / 12 * 100)
```

`getValue` returns an empty value for a number input holding 0, so read a number input as
`(parseInt(getValue('total')) || 0)`. Radio button values are text, so `'0'` is read correctly.

Teach reads the section score for its scores and behaviour screens. See
[Set up a Teach group](../../teach/admin-setup.md#behaviour).


## Add an item

<img src="../media/insertButton.png" alt="The add item button" width="100">

Click the add item button in a section. The item picker opens.

<img src="../media/itemInterface.png" alt="Add Elements: the item types in their groups" width="570">

The picker groups the item types as below. For each type's settings, see [Input types](input-types.md).

## Inputs

- **Text**: letters and numbers.
- **Number**: opens the number keyboard and accepts numbers only.
- **Email**: checks that the answer is an email address.
- **On-screen keyboard**: a keyboard with your own keys, shown above the answer. It is the only way to type
  the answer.

## Date/Time

- **Date**: a calendar.
- **Partial Date**: a date where parts can be left empty.
- **Ethiopian Date**: a partial date in the Ethiopian calendar.
- **Time**: a clock.

## Location

- **GPS**: records the tablet's GPS coordinates.
- **Location**: a choice from the group's location list, for example region, district and school. See
  [Location lists](location-lists.md).

## Lists

- **Checkbox Group**: several answers from a list.
- **Radio Buttons**: one answer from a list.
- **Radio Blocks**: one answer from large buttons, which can carry text, an image or a sound.
- **Dropdown (select)**: one answer from a long list.
- **Ranking**: the respondent taps options in order of preference. Optional **At least** and
  **At most** limits. The CSV has one column per option, holding its rank.

## Boolean

- **Checkbox**: on or off.
- **Toggle Button**: on or off.

## Media

- **Image**: shows an image from the group's media library.
- **Photo Capture**: takes a photo. **Photo size** is **Small** (the default), **Medium** or **High**.
- **Video Capture**: records a video. **Use front-facing camera to film the person holding the tablet** is
  off by default.
- **Audio Playback**: plays a sound file.
- **Audio Recording**: records the respondent's voice.
- **Audio Recording NLP**: records audio and sends it to a natural language processing (NLP) service.

Audio and video recordings have a **Max length** of 5, 15, 30 or 60 minutes. The length sets the quality,
so a file never grows past its limit.

## Html Containers

- **HTML content container**: headers, help text or instructions that need no answer.
- **HTML template**: HTML with values filled in from answers. Put code inside `${}`.
- **Repeatable HTML Group**: a set of questions the user can repeat, like rows in a table. In the editor
  the group shows as a start band and an end band, with its questions as ordinary items between them. Drag
  items in or out of the group. Set **Initial count** and **Max count** on the group's edit card.

## Specialty

- **Signature**: captures the assessor's signature.
- **Consent**: asks for consent. If the participant does not consent, the form closes and the answer is
  saved.
- **QR Code Scanner**: scans a QR or Data Matrix code and saves its content.
- **EF Touch**: assesses executive functions, such as working memory, inhibitory control and cognitive
  flexibility. Its images and sounds must be uploaded to the group.
- **Acasi**: questions with audio and images, for self-assessment.
- **Timed Grid**: a timed task, such as letter sounds, oral reading fluency or math operations.
- **Untimed Grid**: a task with many items and no timer, such as oral counting.
- **Conditional Gate**: confirms that a condition is true before the user can go on.
- **Prompt Box**: shows audio and visual feedback linked to **Radio Blocks**, for self-guided
  assessments.

After you pick a type, the item editor opens for that item's details.

## See also

- [Editing the Form](edit-form.md)
- [Input types](input-types.md)
- [Skip logic](skip-logic.md)
- [Validation](validation.md)
