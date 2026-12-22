# Modules

Modules add features to Tangerine®. An administrator with the site permission `can_administer_modules`
manages them in the editor, under **Modules** (step by step: [Turning modules on and off](../editor/getting-started-editor/modules.md)). Each module has a card with what it does, what it
needs, where it shows up, its status and a **?** link to its section on this page.

## System modules and group modules

There are two kinds of module.

- **System modules** (CSV export, MySQL export, Integration) are set in the server configuration,
  `config.sh`, not on the page. Their card shows **System · On** or **System · Off** and has no
  Enable button. System modules can be enabled by a system administrator and configured to reflect
  your needs. After a change to `config.sh`, run `./start.sh`.
- **Group modules** (XLSForm, Roster, Form Library) are turned on and off on the page:
    - **Enable for this group** and **Disable for this group** act on the group chosen at the top.
    - **Enable for all groups** turns the module on in every existing group and makes it a
      **site default**: every group created later gets it too, with its permissions for the
      group's Admin role. The card shows **Site default**.
    - **Disable for all groups** turns the module off in every group and removes the site default.
    - Disabling, for one group or all, takes the module's permissions back from every role in
      that group. Enabling again gives them to the Admin role only.

Integration is a system module that is also enabled per group: once its worker is set up, its
card offers **Enable for this group**, to be used in the group that receives the digests.

### CSV export

Builds the spreadsheets (CSV) downloaded from **Data**, including the sanitized export without
personal data. Every group's responses are turned into columns as they arrive.

- **Setup:** list `csv` in `T_MODULES` in `config.sh` (it is there by default), then run `./start.sh`.
- **Where:** Data > Download CSV, Request Spreadsheets.
- **More:** [Downloading your data](../editor/getting-started-editor/downloading-your-data.md).

### MySQL export

Copies every group's responses into a MySQL database, one table per form, for analysts working in
SQL, Power BI, Tableau or R.

- **Setup:** list `mysql-js` in `T_MODULES` and provide a MySQL server, either the bundled one
  (`T_USE_MYSQL_CONTAINER=true`) or your own; then run `./start.sh`.
- **Where:** outside the editor, in MySQL.
- **More:** [MySQL-JS module](./mysql-js.md).

### Integration

Combines records from one group into summary digests (counts per teacher, school and period),
delivered to coaches' tablets in another group. Enable it only in the group that receives the digests.

- **Setup:** Integration runs in its own worker container next to Tangerine. In `config.sh`:
    - `T_INTEGRATION_CONTAINER=true` starts the worker and unlocks the module on the Modules page.
    - `T_INTEGRATION_SOURCE_URL` is the database of the group the records come from.
    - `T_INTEGRATION_DEST_ENDPOINT` and `T_INTEGRATION_DEST_GROUP` name the group that receives the digests.
    - `T_INTEGRATION_TZ_OFFSET_MINUTES` sets the timezone for week and month boundaries (180 is East Africa Time).
    - The other `T_INTEGRATION_*` settings have working defaults.

  Then run `./start.sh`, and on the Modules page choose the receiving group and press
  **Enable for this group**.
- **Where:** Data > Modules > Integration; a digest card on coach tablets.
- **More:** the module's user guide and technical guide, `server/src/modules/integration/USER-GUIDE.md`
  and `TECHNICAL.md`, in the Tangerine source.

### XLSForm

Export a group's listed forms as XLSForm workbooks (.xlsx) for other XLSForm tools or review in Excel,
and import XLSForm workbooks as new unlisted forms.

- **Setup:** none on the server. Users need `can_import_export_forms` (import also `can_manage_forms`).
- **Where:** Author page > XLSForm.
- **More:** [XLSForm interoperability](../editor/getting-started-editor/xlsform-interoperability.md).

### Roster

Import schools, students, teachers, classes and assignments from spreadsheets, with a preview before
anything is saved. Handles period close and a new school year.

- **Setup:** users need `can_import_roster`.
- **Where:** Data and Configure menus > Roster.
- **More:** [Importing schools, teachers, students and classes](./roster.md).

### Form Library

Browse the Tangerine Central form library, preview a form and copy it into this group. Copies arrive
unlisted; nothing reaches tablets until an admin lists and releases it.

- **Setup:** the group's library key (**Enter key** on the module page). The library URL and key
  are in `config.sh` (the default library is library.tangerinecentral.org).
- **Where:** Author page > Form Library.
- **More:** [Shared forms](../editor/getting-started-editor/shared-forms.md).
