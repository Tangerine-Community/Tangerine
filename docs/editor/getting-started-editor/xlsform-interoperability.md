# XLSForm Import and Export

Move forms between Tangerine® and the XLSForm format (`.xlsx` workbooks). Export a Tangerine form as a workbook. Import a workbook as a new Tangerine form.

The screen is under **Author › XLSForm interoperability** in a group where an administrator has
enabled the **xlsform** module.

<img src="../media/xlsform-author-menu.png" width="570">

## Permissions

| Permission | Lets a user |
|---|---|
| `can_import_export_forms` | open the screen, see the group's forms and export them |
| `can_import_export_forms` **and** `can_manage_forms` | import workbooks (check and import) |

The screen shows only what you can do: without the permission, **Check**, **Download** and **Import**
are hidden.

## Export a form

1. Open the **Export** tab and tick one or more forms.

    <img src="../media/xlsform-export-list.png" width="570">

2. Press **Check** to see what will not convert. Each form gets a report: a row for every question
   or rule that was left out or changed, and why.

    <img src="../media/xlsform-export-check.png" width="570">

3. Press **Download**. One form downloads as an `.xlsx`. Several download as a zip with one
   workbook per form and a `report.json`.

Only **listed** forms are offered. A form that is not listed is never shown and never exported.
An archived form that is still listed can be exported. At most 50 forms go in one export.

Forms the platform itself uses (such as `user-profile`) are marked **platform form**. They are not
hidden, so check before you export one.

Nothing is guessed. A question or rule with no equivalent in XLSForm is left out, and the report
names it. Read the report before you rely on the workbook.

What the export carries over that is easy to miss:

- **Labels are text.** XLSForm tools show HTML tags literally, so formatting is converted:
  paragraphs and line breaks become new lines, bold becomes `**bold**`, italic becomes `*italic*`,
  and every other tag (tables, colours, boxes) keeps only its words.
- **Skips on how far the student got.** A rule that reads a timed grid's progress (for example "skip
  the second addition page if nothing was correct") needs to know the last item reached. The export
  adds a "Last item the student reached" number question after each timed grid such a rule reads.
  The assessor types it in, where Tangerine counted it.
- **Stop after N wrong in a row.** A screen's incorrect threshold becomes a rule on each of its
  questions: a question is hidden once N questions in a row before it were answered wrong.

## Import a workbook

1. Open the **Import** tab and drop one or more `.xlsx` files on the box, or choose them.

    <img src="../media/xlsform-import-drop.png" width="570">

2. Press **Check**. Each file is converted and nothing is saved. You see the id the form will be
   saved under, suggestions, the choices below, a report and a preview of the form.

    <img src="../media/xlsform-import-review.png" width="570">

    Change a choice and the file is checked again. The report and the preview update.

    <img src="../media/xlsform-import-report.png" width="570">

3. Press **Import** and confirm. Each file shows the id it was saved under.

    <img src="../media/xlsform-import-saved.png" width="570">

Each workbook becomes a new form. It arrives **unlisted**: tablets do not see it until you list it.
Open it in the form editor, review it, then list it.

- An import never overwrites a form. If the form id in the workbook is already taken, the new form
  gets a different id. The screen shows the id it was saved under. The ids of the forms the
  platform itself uses (such as `attendance`, `reports` or `user-profile`) always count as taken.
- If one file in the batch is refused (an `.xls`, a password-protected or damaged workbook, a
  workbook with no `survey` sheet), that file shows the reason and the others still import.
- Import is refused while someone has the group open in the form editor. Try again when they have
  finished.
- Media files (images, audio, video) are not in the workbook. Copy them into the group's media
  library by hand.

## Choices in the review

After **Check**, each file has choices. The defaults suit most forms.

- **Consent.** The report suggests questions that look like consent. Tick **make it a consent
  question** to turn one into a Tangerine consent screen. Nothing is made a consent question unless
  you tick it.
- **Elements.** Under **Elements and grids** you can change the Tangerine element a question
  becomes. Only elements the form editor can edit are offered.
- **Grids.** A timed or untimed grid can take its columns, duration and auto-stop settings.
  A workbook cannot say a question is a grid, so the review suggests one for a long list of short
  choices. Pick `tangy-timed` or `tangy-untimed-grid` for it, then fill in the grid settings.

    <img src="../media/xlsform-import-grids.png" width="570">

- **Title.** The form's title. It starts as the workbook's title, or the file name when the workbook
  has none (some tools keep the form name on their server, not in the workbook).
  When the workbook names no form id, the id is made from the title.
- **Language mode**, for a workbook with more than one language:
  - **Tangerine translation elements**: one `<t-lang>` per language, and the tablet shows the one it
    is set to.
  - **One language, as plain text**: pick the language; the others are dropped.
  - **Every language, as plain text**: all languages together on screen, one per line.

### Missing-languages warning

In the first mode, a label in a language the group has no translation file for shows **blank** on a
tablet. The review warns you and names the languages. Pick a plain-text language mode, or add the
language to the group.

## What changes compared with the earlier standalone tool

- HTML in labels, hints and titles shows as literal text. It is not run.
- `**bold**`, `*italic*` and new lines in a label (the Markdown the export and XLSForm tools use)
  become bold, italic and line breaks again.
- A grid you make a **timed grid** in the review counts the last item reached itself. So the
  "Last item the student reached" question the export added after it (named `<grid>_attempted`) is
  dropped and reported, and the rules that read it read the grid's own count again. Any other
  element keeps the question.
- A date-and-time question becomes two questions: a date (`<name>_date`) and a time
  (`<name>_time`). A question matrix becomes one radio-button question per row. A repeat becomes an
  input group the assessor can add copies to, and an input group exports as a repeat.
- A ranking question becomes a **Ranking** input, and a Ranking input exports as a ranking question.
  The export drops the Ranking input's "at least" and "at most" limits and reports it, because a
  ranking question has no limits.
- A question that picks from a choice file needs that file in the workbook, as a sheet with the file's
  name (for `schools.csv`, a sheet named `schools`). The import creates a new location list with that
  name, and the question becomes a **Location** input on it. Each column of the sheet is a level and
  each row is a location. A `name` and `label` pair is the last level, named after the file. If the
  sheet is missing, the question is dropped and the report asks you to add it.
- A row whose name is not a valid XLSForm name is dropped and reported with its row number. A valid
  name starts with a letter or `_` and then holds only letters, digits, `_`, `-` and `.`.
- A choice code may hold letters and digits (in any script) and `_ . : -`. A choice with any other
  character (a space, for example) is dropped and reported.

## Limits

A workbook is untrusted input, so uploads are checked before they are read.

| Limit | Default | Environment variable |
|---|---|---|
| File size | 5 MB | none |
| Files per import | 20 | none |
| Parts inside a workbook (zip entries) | 1000 | `T_XLSFORM_MAX_ENTRIES` |
| Size when unpacked | 50 MB | `T_XLSFORM_MAX_UNCOMPRESSED` |
| Unpacked size against file size | 100 times | `T_XLSFORM_MAX_RATIO` |
| Rows in a sheet | 5000 | `T_XLSFORM_MAX_ROWS` |
| Text in one cell | 10 000 characters | `T_XLSFORM_MAX_CELL` |

A workbook over a limit, or one that uses the ZIP64 format, is refused with a reason. Too many
files, or a file over the size limit, refuses the whole upload.

Request limits, per user:

| Request | Default | Environment variable |
|---|---|---|
| Reading the screen's lists, and export | 300 | `T_RATE_LIMIT_XLSFORM_READ_MAX` |
| **Check** on an import | 120 | `T_RATE_LIMIT_XLSFORM_CHECK_MAX` |
| **Import** | 10 | `T_RATE_LIMIT_XLSFORM_WRITE_MAX` |

Over a limit, the screen says to wait a few minutes.

## For administrators

### Enable the module

Enable **xlsform** for a group in the group's module settings, or for the whole site by adding
`xlsform` to `T_MODULES` in `config.sh`.

Enabling it for a group gives the group's **Admin** role `can_import_export_forms` automatically.
If that grant fails, the enable fails and the module is not marked enabled; try again. The role
editor offers `can_import_export_forms` only in groups where the module is enabled. Disabling the
module does not take the permission away. Give `can_manage_forms` as well to anyone who should import.

### Upgrade note

The upgrade step in `server/src/upgrade/v3.50.3.js` gives the Admin role of every group the
permissions of the modules that group runs, so `can_import_export_forms` only where xlsform is on. It runs once per server. So on a server already past v3.50.3,
or on a site that adds `xlsform` to `T_MODULES` later, run it by hand:

```bash
node server/src/upgrade/v3.50.3.js
```

It is safe to run again: a second run changes nothing.
