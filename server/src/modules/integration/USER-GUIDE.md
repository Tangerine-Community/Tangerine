# Integration module — user guide

For the person configuring it. No code. If you want to know how it works inside, read
[`TECHNICAL.md`](./TECHNICAL.md).

---

## What it does

It copies a **summary** of one group's data into another group, as a document the receiving group's
tablets can sync.

The pilot case: teachers collect data in a teacher group. Coaches work in a different group and visit
schools to fill a *Classroom observation* form. Today that form asks the coach to judge things the
teacher's own data already knows — does the teacher evaluate children, how often, how many classes.
The coach cannot see any of it, so the visit is spent asking instead of discussing.

The integration module builds one **digest** document per school (and per district, if you ask for
both) containing those numbers, and delivers it to the coaches who cover that school.

**It never copies raw records.** A digest holds counts, sums and averages. A coach never receives a
child's assessment.

---

## The two halves, and why you have to know

| | What it is | Where it lives | How you change it |
|---|---|---|---|
| **The module** | The screen, the permissions, the digest form registration | Inside Tangerine | Enable it for a group |
| **The worker** | The thing that actually reads and writes | A second container beside Tangerine | A server restart |

You need **both**. Enabling the module for a group does not start the worker; starting the worker does
not make a group participate. This is deliberate — see *Enabling* below.

---

## Enabling it

### 1. Enable the module on the **destination** group

That is the group that will *receive* the digests — the coach group. Not the teacher group.

**Admin → Modules → Integration → Enable**, on the destination group.

Enabling does three things: it registers a form called `integration-digest` in the group (without
which nothing can ever be delivered), it creates a private database for pipeline definitions, and it
writes a marker document holding a snapshot of the group's location list.

> ⚠️ **The Enable button does not re-run an install that already ran.** If you enabled this group
> before a newer version shipped, press **Disable** and then **Enable** again. Nothing is lost — both
> steps are repairs, not deletions.

### 2. Turn the worker on for the host

Someone with server access sets `T_INTEGRATION_CONTAINER=true` in `config.sh` and restarts. There is
nothing you can do from a screen for this step.

### 3. Write a pipeline definition

**Data → Modules → Integration**, on the destination group. Press **+ New pipeline**.

The form covers the common fields. For anything it has no box for — `label`s, `partitionBy.labelField`,
an input's own `periods` or `partitionBy`, `rollingWeeks`, `rollingDays` — press **Edit as JSON**. That
shows the whole definition. **Back to form** returns to the form with your JSON changes kept.

Saving from the form keeps every key it does not show. Before 2026-10-29 it deleted them, so a
definition saved from the form on an older server has lost its labels; re-add them as JSON.

---

## Writing a pipeline

A pipeline says: *take these documents from that group, group them this way, count these things, and
deliver the result here.*

### Source group

The group the data comes from. **You must have `can_access_data` on that group**, not just on the
group you are configuring. If you do not, the save is refused with *no source access* — which is the
whole point of the check, because authoring a pipeline is how someone would grant themselves another
group's data.

The check runs on the server, on every save and every delete. A picker that only lists your own groups
is a convenience, not the control.

### ⭐ Which form is the source? — `match`

This is the question everyone asks first. **The source form goes in each input's `match`.**

An input is one stream of source documents plus the numbers you want out of it. A pipeline can carry
several inputs, each over a different form:

| You want | `match` |
|---|---|
| Only responses to the *Evaluation* form | `{"form.id": "evaluation"}` |
| Only app usage rows | `{"type": "usage-log"}` |
| Only attendance | `{"type": "attendance"}` |

So "a digest for evaluations, a digest for student results, a digest for usage logs, each summarised
differently" is **one pipeline with three inputs**, not three pipelines. Each input has its own
`match` and its own list of things to compute, and the results sit side by side in the same digest
document, filed under the input's name.

### Narrowing further — `where`

`match` picks the form. `where` picks rows within it.

```
{"input:type": "session"}            only rows whose "type" answer is "session"
{"doc:grade": {"$in": [1, 2]}}       only grades 1 and 2
{"input:score": {"$gte": 50}}        only scores of 50 or more
```

`doc:` reads a field on the document. `input:` reads an answer inside the form. A bare name means
`doc:`.

Operators: `$eq $ne $in $nin $gt $gte $lt $lte $exists`. Anything else is refused rather than ignored
— a filter that quietly fails open is worse than one that stops.

A pipeline-wide `where` is also available, and is combined with every input's own.

### What to compute — the aggregate list

| Function | What it gives you |
|---|---|
| `count` | how many rows |
| `sum` | total of a field |
| `avg` | average of a field — the only one that can come out fractional; a coach's form shows it to two decimal places |
| `min` / `max` | smallest / largest |
| `distinctCount` | how many *different* values (e.g. how many separate days) |
| `latestBy` | the most recent value, decided by a timestamp field you name |
| `rate` | one field divided by another |

Every one of these gives the same answer regardless of the order the data arrived in. That is why the
list is fixed: it is what makes a digest safe when the same document is seen twice.

There is no free-text formula option, and there will not be one until a separate piece of security
work lands.

### Grouping — `partitionBy`

By default every row in a school is pooled together. `partitionBy` splits them — most usefully by
teacher, so the coach sees per-teacher rows rather than one school total. Grouping by class, or by any
other field, works the same way.

**One input can group differently from the rest.** Put a `partitionBy` on the input itself and it
wins for that input only; an input that sets nothing follows the pipeline. You need this whenever an
input is *about* a teacher rather than *written by* one — a teacher's profile record is filed by the
roster import, not by the teacher, so grouping it the usual way files all of them under a single
"roster import" row and the per-teacher names never appear.

### Inputs that carry a fact rather than a measurement

Some inputs exist to supply an attribute — a teacher's employment number, a class name — not a weekly
figure. Give those `"periods": ["current"]` on the input. A record with no date cannot be placed in a
week or a month, and asking for one sends every such record to the skipped list as
`undatable-source-doc` while the digest quietly gains nothing.

### Cutting each row again — `subgroupBy`

`partitionBy` decides *whose row this is* — normally the teacher. `subgroupBy` cuts every one of
those rows a second time, by an answer on the source document. This is how you get *"average result
for girls and for boys"* without building a second pipeline.

```
"subgroupBy": { "field": "input:sex" }
```

The digest then carries, beside the ordinary totals, a `subgroups` block holding the same figures for
each value the field took.

- **Your existing totals do not change.** Every subgroup is also counted into the overall number, so
  switching this on never moves a figure you were already reporting.
- **A row with no answer is counted under `unassigned`**, not thrown away — so the subgroups always
  add up to the total, and a gap in the data is visible rather than silent.
- ⚠️ **One exception: `distinctCount` becomes approximate.** Counting *different* values across two
  subgroups can only add the two counts, so three visits on the same day split across girls and boys
  read as two days rather than one. The figure is marked `approx` when this happens, and it stays
  exact inside a single subgroup. Every other function is unaffected.

### Grain — `correlate.levels`

Which levels of the location tree get their own digest. `["School", "District"]` produces a document
per school **and** a document per district. The pilot runs at `["School"]` alone.

A coach whose sync scope sits at a district receives the district rollup *and* every school digest
underneath it. A coach scoped to one school receives only theirs. You do not configure this — the
coach's existing sync scope decides it.

> ⛔ **A coach scoped BELOW the grain receives nothing, silently.** Only the deepest point of a
> coach's sync scope is used to decide what they receive. With a pipeline at `School`, a coach scoped
> at a *teacher* asks for teacher-level documents, no digest is one, and nothing arrives — no error,
> no dead letter, an empty screen. Scope coaches at the grain or above it, never below.

Per-teacher figures come from `partitionBy`, which splits the rows *inside* a school digest. They do
not come from a deeper grain.

### Retention

`retain` says how many weeks and months of history to keep. Older periods are dropped entirely.
Anything past the compaction window keeps its **totals** and drops the underlying row list — the
numbers survive, the detail does not.

### A rolling window — "the last four weeks"

`"rollingWeeks": [4]` adds a **last four weeks** total, this week included, beside the individual
weeks. Ask for it on a form as `period="week4"`.

Use it in preference to `month`. A month here is a **calendar** month, so on the 1st it shows almost
nothing — which looks to a coach like the teacher has stopped working. A rolling window never has that
day.

Two things to know:

- `retain` must keep at least that many weeks, or the window quietly covers fewer than it says. Eight
  is the default and covers any window up to eight.
- "How many different students" counted over a window that reaches back past the compaction window is
  an **upper bound**, not a count, and the digest marks it as approximate. Inside the retained window
  it is exact.

---

## Reading the screen

**Data → Modules → Integration**

- **Worker last seen** — a timestamp. *Never* means the worker is not running, or is running against a
  different group. Hours old means it has stopped.
- **Lag** — how many changes behind the source the worker is. A big number that is falling is normal
  after a restart. A big number that is not falling is a problem.
- **Dead letters** — how many source documents were skipped. See below.
- **Pipelines** — every definition that names this group as a destination.

---

## Skipped documents (dead letters)

When the worker reads a document it cannot process, it **records it and moves on**. It does not stop,
and it does not silently drop it — either would be worse. One unprocessable document must never block
every document behind it, and a document that vanishes without a trace is a bug you find months later.

The listing at the bottom of the screen shows ten at a time, newest first, with **Newer / Older**
buttons.

It shows the source document's **id** and the **reason**. It never shows the document's contents —
someone reading this screen may hold no access to the source group at all.

### What the reasons mean

| Reason | What happened | What you do |
|---|---|---|
| `change-has-no-doc` | The change arrived with no document body | Usually transient; nothing |
| `unsafe-source-doc-id` | The document's id contains characters that cannot be used safely | Investigate the source; this should not occur naturally |
| `node-not-on-destination-location-list` | The row's school is not on the **destination** group's location list | Add the school to the destination group's location list, then Disable → Enable so the worker sees it |
| `level-not-in-location-list` | The pipeline asks for a level the destination group does not have | Fix `correlate.levels` |
| `undatable-source-doc` | No usable date on the row, so it cannot be placed in a week or month | Check the source form stamps a date |
| `unsupported-where-operator` / `unsupported-where-value` | A filter uses something not on the allowed list | Fix the `where` clause |
| `unknown-aggregate-fn` | A computation names a function that does not exist | Fix the aggregate |
| `slot-compacted` | The row belongs to a period already summarised and closed | Expected for very late data; see *Retention* |
| `digest-too-large` | The digest hit its size ceiling | Reduce `retain`, or tighten compaction |

### Replaying

Fix the cause, then replay by **document id** — the id in the listing is exactly what you need. The
worker keeps a fuller copy, including the whole document, in a file beside itself.

Replaying everything is also safe: the digest is built so that seeing the same document twice produces
the same answer. The cost is time, not correctness.

---

## Showing the figures on a coach's form

A digest that nobody reads is a document in a database. The module ships a form input,
`<tangy-digest>`, that puts the week's figures in front of the coach while they fill in a visit.

Enabling the module installs it on the group automatically. To use it, add the tag to a form — by
hand, in the form definition — wherever the question belongs:

```html
<tangy-digest name="app_usage" label="Does the teacher use Tangerine:Teach?"
                    period="week4" period-label="the last 4 weeks"
                    hint-text="These figures come from the teacher's tablet as of their last sync."
                    show="evals.students,evals.n,evals.avgPercentage,usage.n,activities.n"
                    location-input="teacher">
  <option value="1">Yes, they have</option>
  <option value="0">No, they have not</option>
</tangy-digest>
```

| attribute | what to put in it |
|---|---|
| `period` | `week`, `month`, `current` (all time), or `week4` for the rolling window above |
| `period-label` | what to call that period on screen. Write it in the form's own language — it is shown exactly as typed |
| `hint-text` | a line under the question, above the figures. Also shown exactly as typed |
| `show` | which figures, in which order. Leave it out to show everything the digest carries |
| `location-input` | the name of the question that asks which teacher. Usually `teacher` |
| `overdue-period` | the window "Due for testing" counts over. `day14` matches Teach's 14-day rule; the pipeline must declare `"rollingDays": [14]`. Leave it out to use `period` |

- It reads whichever teacher the coach has selected and shows that teacher's figures for the period.
- **`show` decides what is on screen and in what order.** Name a measure as `input.measure`
  (`evals.students`) or an input on its own (`usage`) for its count. Anything you leave out is still
  **recorded** with the answer — off the screen is not off the record. Leaving `show` out shows
  everything, which is useful while piloting and usually too much for a real form.
- It **pre-selects an answer** from those figures. The coach can always change it, and the figures
  that were on screen are saved beside whatever they choose — so a disagreement is visible later
  rather than lost.
- The figures come from the copy already on the tablet. If the coach has not synced, they are from
  the last sync. There is no live lookup and there cannot be one offline. Say so in `hint-text`; a
  coach seeing nothing otherwise assumes the figures are wrong rather than old.
- **The names beside the numbers come from the pipeline, not from the form.** Give an input or an
  aggregate a `label` and it is named everywhere, with no new release — a definition is a PUT. An
  unnamed measure shows its raw id, which is the cue to name it.
- ⚠️ **It is not in the editor's "Insert here" list, deliberately.** The editor's palette would wrap
  the question in a way that destroys it on save. Add the tag by hand.
- ⚠️ **A label is translated through the app's translation file.** An English label with no key shows
  English inside a Swahili form. Either add the key, or — for a single-language group — write the
  label in that language. `period-label` and `hint-text` need no key at all, which is why they are the
  easy place to put a sentence.

---

## Limits to know before you promise anything

- **A coach must be able to *receive* data.** Many installations have every user set to upload-only.
  Such a user receives nothing at all, whatever the digest says. Setting each coach's sync scope to
  *down* or *both*, at the right school, is a prerequisite, not a detail.
- **Removing a coach does not remove what they already have.** Re-scoping a coach away from a school
  stops new digests arriving. The copy already on that tablet stays until the device is reset. There is
  no cheap fix for this and there is not going to be one soon.
- **A newly assigned coach receives the whole history**, including periods from before they held the
  school.
- **Deleting a pipeline stops future digests only.** The screen's confirmation says so.
- **`period="week4"` needs `"rollingWeeks": [4]` on the pipeline.** Without it there is no such cell
  and the form shows no figures. Change the definition first, then release the form.
- **Rows with no location are pooled, not lost.** They go to a per-level `no-location` bucket that
  syncs to nobody, so an administrator can see them and no coach can.
- **The two groups must share the ids of the places you deliver to.** Location ids are minted per
  list, so the same school in two separately created lists has two different ids, and a digest for an
  id the destination does not hold is skipped as `node-not-on-destination-location-list`.
  The lists do **not** have to be identical: the destination may carry extra levels (a `Teacher`
  level below the grain) and extra places the source knows nothing about. A difference in the level
  names is reported as a warning in the worker's log, not a refusal.
- ⛔ **Adding a school to the location list does nothing on its own.** The worker reads a *snapshot*
  of the list taken when the module was enabled; it never reads the file. After editing the list,
  **Disable → Enable** the module on the destination group, or everything for the new school is
  skipped while the screen still shows a healthy worker.
- ⛔ **Anything that arrives while the worker is refusing to start is lost, not queued.** The worker
  marks a change as seen even when it could not process it, so a period of mis-configuration leaves a
  hole that fixing the configuration does not fill. Recover by re-saving the affected source
  documents so they are seen again.

---

## Permissions

| Action | Needs, on the destination group | Needs, on the source group |
|---|---|---|
| Open the screen, read status, read the skipped list | `can_read_integration` | — |
| Create, edit or delete a pipeline | `can_configure_integration` | `can_access_data` |

Reading is destination-only on purpose: an administrator must be able to audit what their own group
*receives* without holding access to the group it comes from. What that discloses is a group id and a
field list — wiring, not data.

---

## When something is wrong

| Symptom | Most likely cause |
|---|---|
| Screen says *No definitions database* | The module was enabled before that database existed. Disable → Enable. |
| *Worker last seen: never* | The worker container is not running, or points at another group. |
| Worker seen, but no digests | The pipeline is disabled, or no source document matches its `match`. |
| Digests exist, coach sees nothing | The coach is upload-only, or scoped to a different school. Check the sync scope first — this is the usual answer. |
| Digests exist, **every** coach sees **every** school | The digest form lost `filterByLocation`. Disable → Enable. |
| Save refused, *no source access* | You do not hold `can_access_data` on the source group. Working as intended. |
| A school you just added gets nothing | The list snapshot is stale. Disable → Enable on the destination group. |
| One coach sees nothing, others are fine | Their sync scope is deeper than the grain — scoped to a teacher where the digest is per school. |
| The form shows the question but no figures | That teacher has no row in the digest, or the tablet has not synced since the digest was written. |
| Figures appeared once and never changed | The tablet is showing what it holds. Sync, then reopen the form. |
