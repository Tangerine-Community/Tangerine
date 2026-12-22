# Authoring a coach form and its feedback

How to build an observation form for the Coach app and write the feedback a coach is handed at the
end of a visit. Everything here is done in the Form Editor and in the group's own content; none of
it needs a client release beyond publishing the group.

The Coach app is a **custom app**: the screens ship as group content and read a facade the client
exposes at `window.T.coach`. A group opts in through its `app-config.json`, so turning coach on for
one group does not touch any other.

---

## 1. Before you start: switch the group into coach mode

The group's `client/app-config.json` needs a `coachProperties` block:

```json
{
  "homeUrl": "custom-app",
  "coachProperties": {}
}
```

`coachProperties` does two things. It puts the **Feedback Editor** tab of the form editor into coach mode —
without it the tab only appears for a group with the `class` (Teach) module, and it authors Teach
feedback rather than coach feedback. And it is what the coach screens check before they render.

An empty `{}` is valid and means "coach mode, all defaults". Nothing else is required to begin.

> The Feedback Editor tab is a **build-time** feature of the editor. If it is missing after adding
> `coachProperties`, the editor bundle on that server predates the coach work — rebuild the editor,
> don't keep editing the config.

---

## 2. Create the form

Use the Forms list in the editor as normal. A coach form is an ordinary Tangerine form; what makes
it an observation is what you put in it.

Three parts, in this order:

| Item | Purpose |
|---|---|
| **Visit** | who and where — a `<tangy-location>`, optionally a GPS and a date |
| **Teaching** (any name) | the questions the coach answers while watching the lesson |
| **Feedback** | the summary item that shows the shortlist and captures the conversation |

### The Visit item

```html
<tangy-location name="teacher" show-levels="" location-src="./assets/location-list.json">
</tangy-location>
```

- **`show-levels` decides the depth.** Blank means every level the group has. A form that observes a
  storeroom rather than a person declares `show-levels="county,school"` and the app will not prefill
  or ask for a teacher.
- **The input's name is yours to choose.** The app finds the location by shape, not by the name
  `location`, so renaming it to `teacher` is safe.
- **A date input is optional but worth adding.** If the form asks for a date or time, that answer
  dates the visit everywhere in the app. Without one the app falls back to when the record was
  saved — so a visit written up two days later is filed two days late.

### The questions

Ordinary `tangy-checkboxes`, `tangy-radio-buttons` and `tangy-input`. Two rules that cost real time
when broken:

- **Every item's children must sit inside `<template>`.** An item authored without one reads as
  empty and the next save writes that emptiness back — the questions vanish with no error anywhere.
  Count `<template>` against `<tangy-form-item>`: they must be equal.
- **Never put a raw `<div>` in a form item.** The editor treats it as an image and returns it empty.
  Group things with `<tangy-box>`, address inputs by `name` (not `id`), and hide with
  `style="display:none"` — an attribute the editor does not model is dropped on the next save.

### Letting the coach choose the window on a usage question

`<tangy-digest>` shows a teacher's figures from the integration digest. By default it shows one
window, the one named by its `period` attribute. Add `periods` and the coach gets a picker instead:

```html
<tangy-digest name="app_usage" period="week4" periods="week,week4,month,current" …>
```

The list is the menu, in order, and `period` is what it opens on. Leave `periods` out and nothing
changes. What each option covers is written under the picker, so a coach is never guessing:

| option | what it covers |
|---|---|
| `week` | Monday of this week to today |
| `week4` | four whole weeks — Monday three weeks ago to today. **Not** a rolling 28 days |
| `month` | the 1st of this month to today |
| `current` | everything up to today |

Three things worth knowing:

- **Switching costs nothing.** Every window is already in the document on the tablet, so the picker
  re-reads what is in hand — no sync, no waiting, and it works offline.
- **The suggested answer follows the window on screen.** Switching re-reads the figures and
  re-applies the threshold, so the answer the form offers always matches what the coach is looking
  at — including one they had already been offered for another window. A window the pipeline does
  not publish produces no suggestion at all, and there the answer already on the form stands.
- **A last-sync date and a count by age band are the same on every window.** `sync.since` and a
  histogram figure such as `placement.age.over` (that teacher's children flagged as stuck) are read
  as of today whichever window is picked.
- **A completed visit shows no picker.** Its figures are the snapshot the coach saw when they
  answered, and a snapshot cannot be re-cut. The window they chose is saved with the response.

The option names — `this week`, `the last 4 weeks`, `this month`, `in total` and the four lines shown
under them — **are translated for you**. French, Spanish and Swahili ship inside the integration
module and arrive with the card, so a group that enables the module gets them with no translation
work. A form that serves one language can still write the words inline:
`periods="week|Wiki hii,current|Kwa jumla"`, and a group that wants its own wording overrules the
module by putting the key in its own `translation.<code>.json`. A pipeline publishing some other
rolling window, say `rollingWeeks: [6]`, needs the key `the last 6 weeks` adding, or it reads
English.

### The Feedback item

Mark the item **summary** and give it the on-open hook:

```html
on-open="window.coach.buildSummary()"
```

The hook runs through a synchronous eval, so it must stay this one bare call — wrapping it in an
`async` function or a top-level `await` is a syntax error and the hook silently never runs.

Then one block per shortlist slot. **The number of blocks is the number of messages a coach can be
offered** — three blocks means at most three, whatever the limits say:

```html
<tangy-box name="feedback_1_slot">
  <tangy-input name="feedback_1_topic"></tangy-input>
  <tangy-input name="feedback_1_id"></tangy-input>
  <tangy-input name="feedback_1_tag"></tangy-input>
  <tangy-checkbox name="feedback_1_discussed" label=""></tangy-checkbox>
  <tangy-input name="feedback_1_comment" label="What did you agree?"></tangy-input>
</tangy-box>
```

Repeat as `feedback_2_*`, `feedback_3_*`. The hook fills the hidden inputs and writes the authored
message into the checkbox's label; the coach ticks what they actually discussed and types what was
agreed. `feedback_<n>_id` is the one that lets the teacher record show, months later, the exact
message that was given — do not drop it.

---

## 3. Author the feedback: the Feedback Editor tab

Open the form in the editor and choose **Feedback Editor**. The screen has two halves: the form-level
settings at the top (**What the coach is shown**), and the list of messages below. **Add Feedback**
opens an empty message; the pencil on a row opens that message.

<img src="../media/feedback-editor-list.png" alt="The Feedback Editor message list with Add Feedback and one row per message" width="600">

### One message

| Field | What it does |
|---|---|
| **Kind** | Praise, Tip, or Other. "Other" takes your own word for it. |
| **Topic** | The thread this message belongs to. Free text. |
| **Score range (optional)** | Score band. Coach forms have no score — leave it blank. |
| **Condition** | When this message fires. |
| **Feedback message** | What the coach reads out. |
| **Teacher nudge (optional)** | Shown as **Try a different approach** when the topic is still a tip, or has slipped from praise to tip. |
| **Custom JS Code** | Optional code for advanced cases. |

Press **Save feedback** to keep the message, or **Cancel**.

<img src="../media/feedback-editor-message.png" alt="One message open in the Feedback Editor: kind, topic, condition, message and teacher nudge" width="600">

**Topic is what the teacher reads on the tablet**, so write it as a name, not a variable:
`Assessing learners`, not `assessment`. It is also the key that ties a praise to its tip: the
teacher record draws one line per topic and shows how it moved visit by visit, so the *same* topic
string has to be used by both. The field offers back every topic already used in this form —
take the suggestion rather than retyping, because two spellings are two topics.

Several messages may share a topic. That is how one topic offers the right sentence for what was
actually seen: an "Assessing learners" tip for a coach who saw no assessment at all, and a different
one for a coach who saw an assessment that was never explained to the learner.

### Writing a condition

A condition is a JavaScript expression over the answers. It can read any input on the form, not just
the item it sits beside.

```js
getValue('group_match') === '1'                       // a radio: one value
getValue('teach_use').indexOf('0') !== -1             // checkboxes: an array of ticked values
getValue('assessment').indexOf('1') !== -1 && getValue('assessment').indexOf('2') === -1
```

- **`tangy-radio-buttons` gives you a string** — compare with `===`.
- **`tangy-checkboxes` gives you an array of the ticked option values** — test with `.indexOf(...)`.
  `isChecked(name)` is for a standalone `tangy-checkbox`, not for an option inside a group.
- **Compare against the option's `value`, not its label.** This is the one that bites: changing an
  option's value in the form does not error, it just means the condition can never be true again and
  the message silently stops appearing. Re-read your conditions whenever you edit option values.
- An unanswered question returns `''`, so guard where "not answered" and "answered badly" differ.

### What the coach is shown — the form-level settings

Every message whose condition matches is a **candidate**. These settings decide which candidates
become the shortlist the coach actually discusses.

| Setting | Meaning |
|---|---|
| **Messages in total** | The size of the shortlist. Required. Saving sets the form's summary to hold exactly that many message boxes. |
| **At most, Praise** / **At most, Tip** / **At most, Other** | A ceiling per kind. |
| *(a blank box)* | **No cap on that kind.** Blank is not zero — clearing a box removes a limit. |

**Praise is filled first, always.** A coach who only ever delivers tips stops being listened to, and
the teacher should hear what went right before what to change. This is also why you rarely need a
praise floor: with a total of 3 and tips capped at 2, one slot is a praise by arithmetic.

Four switches sit under the caps:

| Switch | What it does |
|---|---|
| **Always show when a topic was a praise last visit and is a tip now** | A topic that has slipped is shown even if the shortlist is full. |
| **Always show when a topic was discussed last visit and is still a tip** | An unresolved topic keeps coming back until it moves. |
| **Always show at least 1 tip** | Reserves one of the total slots for a tip. |
| **Hold back a praise given on the last 2 visits, unless nothing else matched** | Sends that praise to the back of the queue, so it appears only if a slot is still free. |

<img src="../media/feedback-editor-settings.png" alt="What the coach is shown: total, caps per kind, the four switches and Save settings" width="600">

The first two are **history rules**: they look at the teacher's most recent visit only — a topic that
was a tip a year ago is not news — and a matching message is shown *past* the caps. A first visit
forces nothing.

The third works differently and it is worth being precise about: it does **not** add a message. It
holds one of the existing slots open, so praise fills to `total − 1` and a tip takes the last one.
With a total of 3 it turns *praise, praise, praise* into *praise, praise, tip*. It reserves nothing
when no tip matched, when you have capped tips at zero, or when a history rule already forced a tip
through.

Press **Save settings** — the caps and switches save separately from the messages.

---

## 4. What this produces

`feedback-<formId>.json` in the group's content:

```json
{
  "formId": "observation",
  "rules":  { "regression": true, "unresolved": true, "minTip": true },
  "limits": { "total": 3, "praise": 3, "tip": 2 },
  "items": [
    {
      "id": "fb-group-match-praise",
      "formItem": "Skill groups",
      "tag": "praise",
      "message": "I checked one skill group and the names matched exactly...",
      "condition": "getValue('group_match') === '1'"
    }
  ]
}
```

The selection runs in three stages on the device: **match** every condition against this response,
apply the **history rules** to force topics through, then fill to the **caps**, praise first.

---

## 5. Retiring a message

**Do not delete a message that has already been given.** A record stores the message's `id`, and the
teacher record resolves the words from that id alone — deleting the item blanks the message on every
visit that ever discussed it.

Instead mark it and leave it in the file:

```json
{ "id": "fb-obs-pacing-tip", "retired": true, "condition": "getValue('pacing') === 'fast'" }
```

A retired item whose condition reads an input the form no longer has can never fire again —
`getValue` returns `''` — while old visits keep the words the teacher actually heard.

---

## 6. Publishing

Feedback and form content are group content: publish the group as usual. Changing a message, a
condition, a topic or the settings needs no client build — only a release, so the device pulls the
new content.

Changing anything under `client/` (the app itself) is a different matter and needs a client build
and release. See the deploy notes for that path.

---

## Checklist

- [ ] `coachProperties` in the group's `app-config.json`
- [ ] Location item, with `show-levels` set to the depth this form actually observes
- [ ] A date input, if the visit may be written up later than it happened
- [ ] Every form item's children inside `<template>`; no raw `<div>`
- [ ] Summary item marked **summary**, with `on-open="window.coach.buildSummary()"`
- [ ] One `feedback_<n>_*` block per shortlist slot, `feedback_<n>_id` included
- [ ] Every message has a Kind, a readable Topic, a Condition and text; Score range left blank
- [ ] Conditions compare against option **values**, re-checked after any edit to the options
- [ ] Caps and switches saved
- [ ] Group released
