# xlsform module

Converts XLSForm workbooks (`.xlsx`) to and from Tangerine® forms, on the server. It replaces the standalone `xlsform-tangerine` tool, which is
retired.

User guide: `docs/editor/getting-started-editor/xlsform-interoperability.md`.

## Where things are

| Path | What |
|---|---|
| `manifest.json` | module id `xlsform`, permission `can_import_export_forms`, an Author-page card, `ui/index.html` |
| `index.js` | hook: `declareAppRoutes` mounts the API |
| `routes.js` | the API under `/api/v1/:groupId/xlsform` |
| `enablement.js` | is the module on for a group: site `T_MODULES` plus the group's own list, minus disabled |
| `lib/convert.js` | `importWorkbook`, `exportForm`, choice validation, form id normalising |
| `lib/workbook-guard.js` | zip and shape checks on an upload, before conversion |
| `lib/engine/` | the converter itself (no browser, no I/O) |
| `ui/` | the screen, at `/editor-modules/<groupId>/xlsform/index.html` |

## API

All routes are `/api/v1/:groupId/xlsform`, need a signed-in member of the group, and answer 404 when
the module is not enabled for that group.

| Route | Needs | Does |
|---|---|---|
| `GET /permissions` | member | what the caller may do (`importExport`, `manageForms`); only hides buttons |
| `GET /forms` | `can_import_export_forms` | the group's **listed** forms: `id`, `title`, `platform` |
| `GET /export?formIds=a,b` | `can_import_export_forms` | one `.xlsx`, or a zip of workbooks plus `report.json` for several. At most 50 ids. `&dryRun=true` returns the reports only |
| `POST /import` | `can_import_export_forms` and `can_manage_forms` | multipart: field `files` (workbooks) and an optional `choices` (JSON array, one entry per file by position). `?dryRun=true` converts and writes nothing |

Rules:

- Export lists and exports only forms with `listed` not `false`. Unlisted forms are never exported.
  Archived but listed forms are exportable. A listed form whose `form.html` is missing is a 404 for
  that form.
- Import writes every form with `listed: false`, never over an existing form. If the id is taken, a
  new id is chosen. The id from the workbook is normalised to `[a-z0-9_-]` first. A platform form id
  (`about`, `user-profile`, `reports`, `class-registration`, `student-registration`,
  `form-internal-behaviour`, `attendance`, `scores`) counts as taken even where the group lacks it.
- The forms.json title has `<` and `>` turned into entities, as the form.html title has.
- Each file in an import is a result of its own (`ok`, or `code` and `message`). One bad file does
  not stop the others. A dry run plans the same ids a real import would write.
- Import is refused (409) while the group is open in the form editor.
- A request over the file, field or count limits gets a plain-text 413 for the whole request.
- Only fields named `files` are accepted. A `choices` entry is validated strictly: an unknown key, an
  element the editor does not offer, or a row that is not in the workbook gives `BAD_CHOICES`.
  `tangy-template` is not offered: tangy-form runs its content as a JavaScript template literal.
- The download name is built from the form title: an ASCII `filename=` plus `filename*=UTF-8''`.

Choices per file: `{ consent: [rowName], overrides: { rowName: element }, grids: { rowName: {
columns, duration, autoStop, autoStopMode } }, langMode: 'tlang' | 'single' | 'all', language }`.

## Permissions and enabling

- `can_import_export_forms`: export. Import needs it **and** `can_manage_forms`.
- The platform grants it, as it does every module's permissions (`server/src/modules/module-permissions.js`):
  enabling the module for a group gives that group's Admin role the permission, and a new group's Admin
  gets it when `xlsform` is in `T_MODULES`. If the grant fails, the enable fails and the module is not
  marked enabled. Disabling the module removes nothing. The role editor offers the permission only in
  groups that run the module.
- `server/src/upgrade/v3.50.3.js` grants each group's Admin the permissions of the modules that group
  runs. It runs once per server, so a server already past v3.50.3, or a site that adds `xlsform` to
  `T_MODULES` later, re-runs `node server/src/upgrade/v3.50.3.js` by hand. A second run changes nothing.

## Limits and environment

| Setting | Default |
|---|---|
| File size | 5 MB (fixed) |
| Files per request | 20 (fixed) |
| `choices` field | 64 KB (fixed) |
| `T_XLSFORM_MAX_ENTRIES` | 1000 zip entries |
| `T_XLSFORM_MAX_UNCOMPRESSED` | 50 MB unpacked |
| `T_XLSFORM_MAX_RATIO` | 100 (unpacked against file size) |
| `T_XLSFORM_MAX_ROWS` | 5000 rows per sheet |
| `T_XLSFORM_MAX_CELL` | 10 000 characters per cell |
| `T_RATE_LIMIT_XLSFORM_READ_MAX` | 300 per user (GET routes) |
| `T_RATE_LIMIT_XLSFORM_CHECK_MAX` | 120 per user (import `?dryRun=true`) |
| `T_RATE_LIMIT_XLSFORM_WRITE_MAX` | 10 per user (real import) |

The zip check really inflates every entry against the total budget, because a zip header can
understate its size. A second end-of-central-directory record, or ZIP64, is refused.

## Differences from the standalone tool

- HTML in labels, hints and titles shows as literal text. `**bold**`, `*italic*` and line breaks (what the export writes) become `<strong>`, `<em>` and `<br>`.
- When a grid becomes `tangy-timed`, an `integer` row named `<grid>_attempted` (what the export
  adds) is dropped and reported; `${<grid>_attempted}` becomes `numberOfItemsAttempted(inputs.<grid>)`
  and `(${<grid>_attempted} - count-selected(${<grid>}))` becomes `numberOfCorrectItems(inputs.<grid>)`.
- A row with a name that is not an XLSForm name is dropped and reported.
- A choice code must be letters or digits (any script) and `_ . : -`; any other (a space, for
  example) is dropped and reported.
- Media files are not in a workbook. They are copied into the group's media library by hand.
- A `<t-lang>` label in a language the group has no translation file for shows blank. The review
  reports `missingLanguages`; plain-text language modes need no translation file.

## What converts, and what is lost

Nothing is guessed. A row or a rule with no faithful equivalent on the other side is **dropped and
reported**, with the spreadsheet row number or the element name. Elements a workbook can only hint at
(a consent screen, a literacy grid) are **suggested** in the review, never applied automatically. On
the way back, only the canonical JavaScript the engine emits is recognised; a hand-written
`on-change` block is reported as unconvertible.

Status key: ✅ kept. ⚠️ partial (the report says what is lost). ❌ dropped (the report names it).
❌ silent: not converted and nothing reports it. **Planned** means agreed but not built. **Possible**
means a Tangerine equivalent exists but nothing is decided.

These tables are carried over from the standalone tool as of 2026-11-02. Every exported form was
checked with pyxform, the reference XLSForm compiler. No XForm validator has been run. Media columns in the workbook are dropped and reported; the files
themselves are never in the workbook.

### XLSForm → Tangerine

| XLSForm | Tangerine | Status | Next |
| --- | --- | --- | --- |
| `text`, `date`, `time` | `tangy-input` of that type | ✅ kept | |
| `integer`, `decimal` | `tangy-input type=number`; an integer also gets `allowed-pattern="[0-9]"` | ✅ kept | |
| `range` | number input | ⚠️ partial: no slider; `parameters` (start, end, step) are not read | Possible: write `min`/`max`/`step`, which `tangy-input` supports |
| `select_one` | `tangy-radio-buttons`; `tangy-select` when `minimal`/`autocomplete`; `columns=2` when `horizontal` | ✅ kept | |
| `select_multiple` | `tangy-checkboxes` | ✅ kept | |
| `rank` | `tangy-rank` | ✅ kept: `required` means every option is ranked, as in XLSForm | Needs a tangy-form release with `tangy-rank`; until then it shows as a blank tag on a tablet |
| `geopoint`, `image`, `audio`, `video`, `barcode`, `acknowledge` | gps, photo, audio recording, video, qr, checkbox | ✅ kept | |
| `image` with `signature`/`draw` | `tangy-signature` | ✅ kept | |
| `note` | `tangy-box` | ✅ kept | |
| `calculate`, `hidden` | hidden `tangy-input` and an `on-change` handler | ✅ kept | |
| `begin_group` | one `tangy-form-item` (one screen) | ⚠️ partial: nested groups are flattened into screens | |
| `label`, `hint`, language columns | `<t-lang>` | ✅ kept | |
| `required`, `readonly` | `required`, `disabled` | ✅ kept | |
| `relevant`, `constraint` + `constraint_message`, `calculation` | `show-if`, `valid-if` + `error-text`, `on-change` | ✅ kept, for the supported functions below | |
| Number ranges written as a `constraint` (`. >= 5 and . <= 99`) | `valid-if` | ✅ kept (XLSForm has no min/max column) | |
| `required_message` | — | ❌ dropped | **Planned**: `error-text`, which shows when a required input is left empty |
| `guidance_hint` | — | ❌ dropped | **Planned**: a `tangy-box` placed before the question |
| Media columns (`image`, `audio`, `media::image`) | — | ❌ dropped | **Planned**: an image in the label, `tangy-audio-playback` for audio. The files are not in the workbook: copy them into the group's media library by hand |
| `begin_repeat` | `tangy-input-groups`; a fixed `repeat_count` sets `initial-count` and `max-count` | ⚠️ partial: answers save as `<name>.<copy>.<question>`, so rules reading a question inside by name find no copy; a repeat inside a repeat is flattened into the outer one | |
| `choice_filter` | — | ❌ dropped | Possible, for cascades only (region, district, school): a `tangy-location` with its own `locations/<name>.json` file. A group can hold several location lists |
| `select_multiple_from_file` | — | ❌ dropped | Possible: `tangy-checkboxes-dynamic` (`options-list-source`), with the CSV converted to JSON |
| `select_one_from_file <file>` | `tangy-location` showing every level, on a new location list `locations/<file>.json` built from the workbook sheet named after the file | ⚠️ partial: each column is a level and each row a location; a `name`/`label` pair is the last level, named after the file. No sheet: the question is dropped and the report asks for one. A list id the group already has gets `-2` | |
| `pulldata`, external CSV/XML | — | ❌ dropped | No equivalent element; `pulldata` would need hand-written JS |
| `dateTime` | `tangy-input` `type="date"` named `<name>_date` and `type="time"` named `<name>_time` | ⚠️ partial: two answers instead of one; a rule reading `${<name>}` finds nothing | |
| `geotrace`, `geoshape` | — | ❌ dropped | |
| Question matrix (`begin_kobomatrix`) | each inner question becomes radio buttons | ⚠️ partial: the matrix layout is lost | |
| Metadata (`start`, `end`, `today`, `deviceid`, `username`, `audit` …) | — | shown as "metadata" in the row table; no question to convert | |
| `default`, `parameters`, `trigger`, any other survey column | — | ❌ dropped | |
| `bind::`, `body::`, `instance::` columns | — | ❌ dropped | |
| Extra choices columns (filter columns, choice images) | — | ❌ dropped | |
| `appearance` values other than `minimal`, `autocomplete`, `horizontal`, `signature`, `draw` (for example `field-list`, `multiline`) | — | ❌ silent | |
| `settings`: `form_id` / `id_string`, `form_title` | `tangy-form` id and title, forms.json entry | ✅ kept | |
| `settings`: `version`, `default_language` | — | ❌ dropped | Possible: form metadata. Check first that it survives an editor save |
| Other `settings` (`style`, `namespaces`, `instance_name` …) | — | ❌ dropped | |

Supported expression functions: `selected`, `not`, `count`, `count-selected`, `string-length`, `int`, `number`, `today`, `now`, `concat`, `coalesce`, `if`, `regex`, `selected-at`, `join`, `once`, `substr`, `string`, `round`, `max`, `min`. A rule using anything else is dropped and reported; its question still converts.

### Tangerine → XLSForm

| Tangerine | XLSForm | Status | Next |
| --- | --- | --- | --- |
| `tangy-input` (text, number, date, time, hidden) | the matching type, or `calculate` | ✅ kept | |
| `tangy-input` `min` / `max` | — | ⚠️ partial: reported, add a constraint by hand | Possible: `constraint . >= min and . <= max` |
| `tangy-radio-buttons`, `tangy-select`, `tangy-checkboxes` | `select_one` (`minimal`), `select_multiple` | ✅ kept | |
| `tangy-rank` | `rank` | ⚠️ partial: `at-least` and `at-most` are lost, since an XLSForm rank has no limits | |
| gps, photo, signature, audio recording, video, qr, checkbox, box | the matching type, or `note` | ✅ kept | |
| `tangy-consent` | yes/no `select_one` | ⚠️ partial: the consent screen look is lost | |
| `tangy-timed`, `tangy-untimed-grid` | `select_multiple` | ⚠️ partial: the timer, auto-stop and item numbering are lost | |
| `numberOfItemsAttempted(timed grid)` | `${grid_attempted}`, a "last item reached" question, added on its own for each timed grid a rule reads | ⚠️ partial: the assessor types the value in | |
| `incorrect-threshold="N"` on a screen | each radio question gets a `relevant` that hides it once N questions in a row before it were answered wrong | ✅ | |
| `numberOfCorrectItems(untimed grid)` | — | ❌ dropped (known gap) | |
| `show-if`, `skip-if`, `valid-if` + `error-text` | `relevant`, `not(...)`, `constraint` + `constraint_message` | ✅ kept, canonical forms only | |
| Section gates in the form `on-change` | `relevant` on the group | ✅ kept, recognised gate shapes only | |
| Hand-written `on-change`, `itemShow`/`itemHide`, running totals | — | ❌ dropped, each named | |
| `(getValue(x) \|\| []).includes(...)` | — | ❌ dropped (known gap) | |
| `disable-if` | — | ❌ dropped | |
| `disabled` | `readonly: yes` | ✅ kept | |
| `tangy-location` | — | ❌ dropped | Possible: cascading selects with `choice_filter`, read from the list file named in `location-src` |
| `tangy-input-groups` | `begin_repeat` … `end_repeat` | ✅ kept: equal `initial-count` and `max-count` become `repeat_count`; different counts are lost | |
| `tangy-eftouch`, `tangy-template`, other elements | — | ❌ dropped | |
| Selects with no `<option>` (filled at run time) | — | ❌ dropped | |
| Names with spaces, a leading digit, or duplicates | renamed (`reader_id`, `age_2`) | ⚠️ partial: renamed, and rules follow the rename | |
| Rules reading a field outside the form | — | ❌ dropped | |

### Round trip only (Tangerine → XLSForm → Tangerine)

- **Choice lists:** each select gets its own list, so two questions that shared one list come back with two identical lists.
- **`coalesce()`:** comes back spelled `or`. The JavaScript is identical either way.
- **Grid counts:** `${grid_attempted}` turns back into `numberOfItemsAttempted` only when the grid is made `tangy-timed` in the review.
- **Equivalent spellings:** `.` comes back as `${self}`, and `= 1` as `= '1'`. These account for every unstable round trip across 359 test forms (340 come back identical).

## Attribution

**This project contains no code from any other XLSForm tool or from pyxform.** It was
written from scratch against the published XLSForm specification. Its dependencies are
`exceljs`, `node-html-parser`, `lit`, `redux`, `underscore`, `uuid` and `tangy-form`.

What it does owe them is the *format*, and that is a real debt:

- **[XLSForm](https://xlsform.org)** is the specification this converter reads and
  writes. Every column name, type name and expression
  function here comes from that spec.
- Some XLSForm tools extend the format with their own columns and question types. Where
  this converter handles one (a question matrix, for example) it reads the file those
  tools produce; it does not use their code.
- **[pyxform](https://github.com/XLSForm/pyxform)** (BSD-2-Clause) is the reference
  XLSForm→XForm compiler. It is **not** a dependency and no part of it was ported: it
  is Python, it converts in one direction only, and this project deliberately works on
  the workbook rather than on XForm XML. It is named here because anyone comparing
  behaviour should compare against it.

If you add code taken or adapted from any of these projects, say so in this section and
carry their licence. Right now there is none to carry.

---

Tangerine® is a registered trademark of Research Triangle Institute, used under exclusive license.
