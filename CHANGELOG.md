# What's new

## v3.50.4

__Server upgrade instructions__

Follow the v3.50.3 steps below.

**Most sites:** no change. Run step 2 as written there.

**Large sites only** (for example 100 groups or more, or groups with very many records): upgrade in a quiet period, and replace step 2 with these steps:

<details markdown="1">
<summary><b>Prerequisite for large sites: build the indexes before the upgrade</b></summary>

For sites on v3.32.x or older (CouchDB 2). Do this on the old version, before the day of the upgrade. The site keeps working, but can be slower. In our test it took about 4 hours for 180 groups. Check free disk space first (`df -h`). Run the commands on the host, in the Tangerine folder.

1. Let CouchDB open more files. The second command must show the `--ulimit` line above `couchdb:2`:

    ```
    sed -i 's|^   couchdb:2$|   --ulimit nofile=65536:65536 \\\n   couchdb:2|' start.sh
    grep -A1 'ulimit' start.sh
    ```

    If it shows nothing, add the `--ulimit` line by hand above the `couchdb:` line.

2. Limit the CouchDB processes:

    ```
    printf '[query_server_config]\nos_process_limit = 15\n' | sudo tee data/couchdb/local.d/os-process-limit.ini
    ```

3. Start the **same version you run now**, so that both changes take effect:

    ```
    ./start.sh <current version>
    ```

4. Copy the new index script into the container:

    ```
    git fetch origin --tags
    git show v3.50.4:server/src/scripts/index-all-groups-views.js > /tmp/index-all-new.js
    git show v3.50.4:server/src/scripts/lib/prewarm-views.js > /tmp/prewarm-views.js
    docker exec tangerine mkdir -p /tangerine/server/src/scripts/lib
    docker cp /tmp/index-all-new.js tangerine:/tangerine/server/src/scripts/
    docker cp /tmp/prewarm-views.js tangerine:/tangerine/server/src/scripts/lib/
    ```

5. Run it in the background and look at the log from time to time:

    ```
    docker exec -d tangerine sh -c 'node /tangerine/server/src/scripts/index-all-new.js > /tmp/pre-index.log 2>&1'
    docker exec tangerine tail -n 5 /tmp/pre-index.log
    ```

    Continue only when the last line is `done: all indexes built`. If it says `NOT BUILT`, fix the cause and run it again.

6. Take the line out of the old `start.sh` again, then upgrade. The new `start.sh` already has it:

    ```
    sed -i '/--ulimit nofile=65536:65536/d' start.sh
    ```

Keep the process limit during the upgrade: step 1 below is then already done, and step 5 below removes it.

</details>

1. **Limit CouchDB first**, or the server can run out of memory. Skip this if you did the prerequisite. On the host, in the Tangerine folder:

    ```
    printf '[query_server_config]\nos_process_limit = 15\n' | sudo tee data/couchdb/local.d/os-process-limit.ini
    docker restart couchdb
    ```

    Without the prerequisite, 5 was too slow and more upgrade scripts timed out, and with 25 CouchDB ran out of memory (13 GB for CouchDB). With the prerequisite, 25 passed; 15 is the safer value and was not tested together with it. This limit is only for the upgrade; step 5 removes it.

2. The groups with a record in the last 30 days:

    ```
    docker exec -it tangerine push-all-groups-views --active-days 30
    ```

3. All the others, for example overnight. Groups with no dated record come first, the largest old groups last:

    ```
    docker exec -it tangerine push-all-groups-views
    ```

    Continue only when the last line is `done`. If it says `NOT DONE`, fix the cause and run it again.

4. If the log named a failed upgrade script because of a CouchDB timeout, run that script again now, with the command in step 1 of v3.50.3.

5. **Remove the limit** when step 3 has finished and no group or script needs another run. On the host, in the Tangerine folder:

    ```
    sudo rm data/couchdb/local.d/os-process-limit.ini
    docker restart couchdb
    ```

    Otherwise CouchDB stays limited to 15 processes. Restart it at a quiet time. On a large site CouchDB can need a few minutes to answer after this restart (150 seconds in our test). The site is offline until then and starts again by itself.

A group is ready when its line starts with `ok`. A group with `FAIL` is tried again after the others. If the command stops or ends with `NOT DONE`, run it again: views already written are not written again. A group still waiting works, but registration and some lists are slower there.

<details markdown="1">
<summary><b>Optional, after the upgrade: move photos out of the database</b></summary>

Older versions saved each photo inside its response, which makes the database large and indexing slower. This command saves those photos as files in the group's `client-uploads` folder and removes them from the responses. CSV photo links stay the same.

1. Back up CouchDB and the group content folders (`data/couchdb` and `data/groups`).

2. Count the photos of one group. This changes nothing:

    ```
    docker exec -it tangerine move-photos-to-files <group-id>
    ```

3. Move them, then open a few photo links from a CSV of that group:

    ```
    docker exec -it tangerine move-photos-to-files <group-id> --apply
    ```

4. Repeat for the other groups, or use `all` instead of the group id. Do this at a quiet time.

If a line says `NOT SAVED`, run the command again. A line that starts with `left` names a photo that stays in the database, with the reason. Tablets on older versions still send photos inside responses: run the command again after all tablets are updated.

</details>

__What changed__

- **Upgrade:** `push-all-groups-views` finishes all indexes of a group before the next one, groups in use first. The new option `--active-days <n>` does only the groups with a record in the last n days. A group with a failed view or index is tried again after the others; what still fails is listed at the end, and the command ends with an error.
- **CouchDB open files:** functional change. `start.sh` lets CouchDB open 65536 files, so a site with many groups no longer gets errors from the usual limit of 1024. `index-all-groups-views` tries a failed index 3 times, then lists the ones it could not build and ends with an error.
- **Photos out of the database:** the new command `move-photos-to-files` saves photos stored inside responses as files in `client-uploads`. It runs only by hand, and only counts without `--apply`.
- **Upgrade scripts:** `v3.50.3.js` and `v3.50.3-rc5.js` try a group again, for up to 3 minutes, when CouchDB times out while it builds indexes, so fewer groups need the script to be run again.
- **Dashboard for group admins:** the Admin role of a new group now has the dashboard permission. An upgrade script (`v3.50.4.js`) gives it to the Admin role of every existing group at the first server start. Group admins see the Dashboard card after they sign in again.
- **Location labels in CSV and MySQL (`mysql-js` module):** a removed or moved location no longer has an empty label. The label comes from the location list the question is linked to; if the location is not there, exports use the label saved in the response. Responses already processed change only after the reporting data is rebuilt. #3898
- **Synced count on the Sync page:** with "Upload records not submitted yet" on, the number now includes finished records too, not only the unfinished ones. #3791
- **Incomplete and Complete Forms lists on the tablet:** a removed school shows its name, not its ID, and names come from the location list the question is linked to. Schools with the same name have separate groups, and a form with only the district answered is grouped under that district. The counts follow the 30, 60 and 90 day filter, and an incomplete form no longer shows 100%. #3899
- **Audio questions on the tablet:** a saved recording can be played again after Next and Back, and after the app restarts, as long as it has not been uploaded yet. #3788
- **Long videos on the tablet:** the app no longer closes after a long video is stopped. The recording is already saved in pieces, so it is not saved a second time in one go. #3913
- **App updates after a server move (APK):** the tablet app now looks for updates at the server address in the group's settings, the same one it syncs with. Before, it always used the address built into the APK. The address must start with `https`; if not, the app keeps the built-in one. Keep the old server running until the tablets have this version.
- **Spreadsheet Templates:** an export has the `_id` column only when the template includes it. Exports with **All data** are unchanged. #3253
- **Online surveys:** a form with `#` in its title can be published. #3738
- **Kiosk mode:** the Home / Sync / Reports bar comes back as soon as kiosk mode ends, and hides as soon as it starts. #3296
- **Integration worker:** `start.sh` starts it after CouchDB and Tangerine, so it no longer fails with "Cannot link to a non running container". #3901
- **Editor languages:** fixed three labels (two in Case Settings, and "Update Record" in the location list editor) that did not show in the chosen language.
- **Sync settings on narrow windows:** the cards on Sync Setup and on a user's Sync scope no longer disappear when the browser window is narrower than 900 px. They stack at full height.
- **Forms with damaged characters:** the server can now read a form whose text holds damaged characters (for example two broken halves of emoji) instead of failing with an error.
- **Help for registration:** on Sync Setup, a **?** beside **Registration** opens the tables of who can upload and download in Closed and Open groups. #3902
- **Libraries updated:** `axios`, `mysql2`, `parse5`, `css-what`, `domutils`, `unzipper`, `cross-spawn` and `semver` on the server; `axios`, `parse5`, `css-what`, `css-select`, `domutils`, `glob`, `webpack-dev-middleware`, `cross-spawn`, `hono`, `http-cache-semantics` and `semver` in the tablet app, the editor and the online survey app. No settings or upgrade steps change.
- **PWA start page:** the page that installs and updates a PWA no longer uses the old Polymer 2 and Bower packages. It works the same way. The offline file is now made with `workbox-cli` 7, and the first update from an older release deletes the old copy of the app from the device.
- **APK build:** `plist` and `xml2js` updated.
- **Preview package (`tangerine-preview`):** the release workflow now builds it on Node 24 and also publishes release candidates, with the npm tag `rc`.

## v3.50.3

__Server upgrade instructions (from v3.32.x: one path for v3.50.1, v3.50.2 and v3.50.3)__

**⚠️ Starting the new server does not finish the upgrade. You must run steps by hand:**

| When | Steps below |
|---|---|
| **Always, in this order** | 1 (check the log), 2, 3, 4, 5, 6, 8, 9 |
| **Only if the log shows a failed upgrade script** | the command for that script in step 1, before step 2 |
| **Only if it applies to your site** | 7 (replace report pages a group has edited), 10 (integration worker), 11 (users download their own older records) |

No v3.50.x release has shipped on its own, so a site upgrades from v3.32.x straight to v3.50.3. These steps cover all three versions; the v3.50.2 section below has no separate list.

**Before you start: back up the data folder.** The upgrade scripts run by themselves at the first server start, so there is no pause to back up afterwards. Check free space first (`du -sh data`, `df -h`), then, with the server stopped:

```
cp -r data ../data-backup-$(date "+%F-%T")
```

Then deploy the server ([Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions)). **The site does not answer until the upgrade scripts finish.** Each script gets at most 15 minutes, then it is stopped, logged as failed, and the next one runs. Do not restart the server while they run.

1. **Check the log. If an upgrade script failed, run it by hand.**

   ```
   docker logs tangerine 2>&1 | grep '\[upgrade\]'
   ```

   - The last line reads like `[upgrade] 6 ran, 0 detected as already run`, with no `FAILED`: nothing to run here, go to step 2.
   - The last line ends with `FAILED: <script>, ...`: run **only the scripts it names**, one at a time, in the order of this table. Run by hand they have no time limit, and all are safe to run again.

   | Failed script | Run |
   |---|---|
   | `v3.50.1.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.1.js` |
   | `v3.50.2.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.2.js` |
   | `v3.50.3.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.3.js` |
   | `v3.50.3-rc5.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.3-rc5.js` |
   | `v3.50.3-rc5guard.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.3-rc5guard.js` |
   | `v3.50.3-rc5picker.js` | `docker exec -it tangerine node /tangerine/server/src/upgrade/v3.50.3-rc5picker.js` |

   `timed out after 15 min` in the log is normal on a site with many groups: with 180 groups, `v3.50.1.js` took 32 minutes by hand, `v3.50.3.js` 16 and `v3.50.3-rc5.js` 18. For any other failure, read the script's output just above its `FAIL` line in `docker logs tangerine` and fix the cause first. An error that names one group (`<group>: ...`) is about that group only; the script still does the others.

   A run by hand is not recorded, so the script runs once more at the next server start. Until `v3.50.3.js` has run, older CSV exports cannot be downloaded.

2. **Push the new views to every group:**

   ```
   docker exec -it tangerine push-all-groups-views
   ```

   ⚠️ It walks `/tangerine/client/content/groups`, not the databases, so a group with no content directory is skipped silently.

3. **Build the views before anyone registers or syncs:**

   ```
   docker exec -it tangerine index-all-groups-views
   ```

4. **Re-install the roster guard** on every group:

   ```
   docker exec -it tangerine node /tangerine/server/src/scripts/install-roster-guard.js --write
   ```

5. **Copy the roster archive flag onto `archived`** (dry run, then write):

   ```
   docker exec -it tangerine node /tangerine/server/src/scripts/copy-archive-to-archived.js
   docker exec -it tangerine node /tangerine/server/src/scripts/copy-archive-to-archived.js --write
   ```

6. **Unlist the platform forms** on existing groups (dry run, then write):

   ```
   docker exec -it tangerine node /tangerine/server/src/scripts/normalize-special-forms.js
   docker exec -it tangerine node /tangerine/server/src/scripts/normalize-special-forms.js --write
   ```

7. **Copy the report card pages into every group.** Upgrade `v3.50.3-rc5picker` runs by itself at start: it adds `client/report-picker.js` to every group and replaces `client/reports/form.html` (tablet report) and `editor/index.html` (Data Dashboard) only where a group still has an unedited earlier default. It logs `Kept edited <group>/<file>; run with --force to replace it.` for every group copy that was changed. To put the new pages into every group, edited copies included, run:

   ```
   docker exec -w /tangerine/server tangerine node src/upgrade/v3.50.3-rc5picker.js --force
   ```

   ⚠️ `--force` overwrites a group's own changes to those two pages; copy them aside first. Without `--force` it does the same as the automatic step and is safe to re-run. Tablets get the new report only after the release in step 9.

8. **Give every group a password rule.** Lists the groups with no rule in their `app-config.json` and saves the server rule (`T_PASSWORD_POLICY`) there, so tablets show and check the same rule as the server (dry run, then write):

   ```
   docker exec -it tangerine node /tangerine/server/src/scripts/set-group-password-policy.js
   docker exec -it tangerine node /tangerine/server/src/scripts/set-group-password-policy.js --write
   ```

   Groups with their own rule, with an empty rule (any password) or on "No password" are counted, not changed. To give a group a milder rule, set it in **Configure → Password Policy for Device Accounts** before `--write`. Tablets get the rule with the release in step 9.

9. **Release the client PWA** to every group, on both channels, with a NEW uuid each time. Do it straight after the steps above, before tablets sync: in improved-sync groups an older client cannot renew its device credential.

   ```
   release-pwa <groupId> /tangerine/groups/<groupId>/client qa   <new-uuid> <tag>
   release-pwa <groupId> /tangerine/groups/<groupId>/client prod <new-uuid> <tag>
   ```

   **Tell Android (APK) users to close the app fully and open it again after each update.** On APKs built from v3.32.x, the first over-the-air update shows at once, but a later one does not show until the app is closed from the recent-apps list (or the tablet is restarted) and opened again. No data is lost.

10. **Sites running the integration worker:** re-run `server/src/modules/integration/container/start-container.sh` on the host.

11. **Once every device has upgraded and synced at least once, stamp `createdBy` on records uploaded over the legacy path** (dry run, then write; safe to re-run):

    ```
    docker exec -it tangerine sh -c 'cd /tangerine/server && for g in $(ls /tangerine/groups); do node src/scripts/sp1-backfill-created-by.js $g; done'
    docker exec -it tangerine sh -c 'cd /tangerine/server && for g in $(ls /tangerine/groups); do node src/scripts/sp1-backfill-created-by.js $g --write; done'
    ```

    Only needed if a group uses two-way (improved) sync and its users should download their own records collected before this upgrade (upload + own records): without the stamp those records never come down to a new, rebuilt or re-onboarded tablet. Skip it otherwise. The upgrade does not run it (it can take a long time on a big site); run it by hand. Devices on the legacy upload, including users not yet confirmed in an improved group, upload without `createdBy`. A trusted user's records are stamped at sync, at most 500 per sync, so a user with more is missing records on the first download after being trusted. The script stamps a record only from its own `userProfileId`, and never one that belongs to another user.

__New__

- **Report cards (default group):** functional change. The tablet report and the editor's Data Dashboard pick the year, month and form from cards instead of drop-down lists: the last three years (it was five), the current year and month already picked, future months greyed out, every listed form shown (not archived forms, About, User profile or the report itself) and the first one picked. On a wide screen (editor, tablet in landscape) everything fits in two rows: the years beside January–June, the chosen form beside July–December, and tapping it opens the form list over the report; on a phone it folds the same way. Existing groups get the new pages from upgrade `v3.50.3-rc5picker` (see step 7 of the upgrade instructions).
- **Automatic sync, spread out:** functional change. The app syncs right after login, then about every 15 minutes (15–29, at random) instead of every 30; a busy server makes it wait 10–20 minutes, a locked account 2 hours; a tablet whose user is not yet trusted and has nothing to send makes no server call; two syncs never run at once.
- **One refused form record no longer stops sync:** functional change. If the server refuses a form record, the tablet sets it aside and sends all the others, on two-way and upload-only sync; the Sync page shows "Records refused by the server: N". A set-aside record never blocks the others: it is sent again at the next 2 syncs (3 tries in all), then waits until it is edited or the user logs in again, which gives it 3 more tries. On two-way sync the upload as a whole is tried up to 6 times in one sync. An outage, a server error, a bad token or an author the server does not admit stops the upload until the next sync. Tablets on older app versions still stop at a refused record until they update. A scope change first sends every record it can, then removes all records from the tablet, set-aside records included.
- **Teach: a learner leaves a class:** the student record has an **Actions** button: the teacher picks a reason, the last day in class and an optional note, and can **Undo**. The reasons come from `teachProperties.studentLeaveReasons` (default: Transferred). A leave is a placement-log row out of the class: the learner leaves rosters at once, and a register dated on or before the last day still lists them. A custom app opens the record straight to editing or to the leave dialog with `T.teach.openStudentRecord(classId, studentId, 'edit' | 'transfer')`. Functional change.
- Exports (Teach registers): CSV and MySQL rows carry the register's own values, such as the submit time, GPS and a closed day (`submitted_at`, `gps_lat`, `gps_lng`, `gps_accuracy`, `closed`, `closed_reason`), on every learner row. A register with no learners, such as a closed day, now exports one row of its own, with an empty `sr_student_id`. Functional change: count learner-sessions by rows with an `sr_student_id`.
- **App settings and Data exports pages** (editor, Configure): with **can_access_releases**, a group's managers change the tablet language, upload of unlocked forms, going home after submit, kiosk mode and its exit taps (3, 5, 7 or 10), hiding the profile, and a plain-text login message; with Teach on, also term dates, leave reasons and the report colour thresholds. Only these keys are written, each with fixed allowed values, and a value saved before this page existed is kept as it is. Data exports, which needs **can_access_download_csv**, edits the group's list of identifying fields removed from sanitized CSV and MySQL exports; a group with no list sees the suggested one, which applies once saved, and a group created from a content set gets it by default.
- **Export the device list:** the Devices page has an **Export CSV** button. The file holds one row per user per device: device id, user and username, app, Android, browser and WebView versions, last sync and last access, trust state, whether the device is locked, whether the user came from a roster import, the sync direction, the locations in the user's sync scope and the "upload records collected at this location" setting of each, whether the user uploads their own records, how many records they hold, how many roster assignments and participants are assigned to them (active ones only — archived and closed assignments are left out), and whether a personal registration code was issued, used or revoked, with the date it was used. The columns are a fixed list: registration codes, sync credentials and anything else held on the source records are never written to the file. Users with no device yet have their own section on the page, loaded when it is expanded, at most 50 at a time. Needs the same permission as the Devices page itself.
- **Last sync is per user:** the Devices page shows a **Last sync** column for each user on a device, and the CSV and MySQL exports carry the same figure. The server stamps it when that user's tablet finishes a replication, so two teachers sharing one tablet each get their own, and a sync that failed is not counted. An empty synchronisation still counts: the tablet asked and the server answered. A user reads "never" until their next sync after this release, and tablets still on the old `/db` transport are not stamped. When the stamp cannot be written -- the database is down, or the write is refused -- the next sync writes it instead of waiting out the hour the stamp is throttled to. The Coach digest counts the same figure per school: how many teachers synced in the last two weeks, how many have not synced for two weeks, and how many never have.
- **Sync Setup registration is one choice:** **Open (no PII collected)** lets anyone register with no code, untrusted and upload-only; **Closed (PII collected)** needs a code and sets what a trusted user downloads (Upload only, Two-way own records, Two-way by location). In Closed, one card holds the Generic QR (untrusted until approved) and Personal QR codes (trusted at once); both can be used together, and **Check who has a QR code** opens the list below. The server refuses two-way or codes on an Open group, and personal codes do not work there. On the tablet an Open group has no code step, a Closed group has only the code step, and every screen offers **I already have an account — sign in**.
- **Modules page:** one card per module, styled like Sync Setup, with a plain-language description, what it needs, where it shows up, a status chip (System · On / System · Off / Enabled / Disabled / Site default) and a **?** link to its section of the administrator guide. CSV export and MySQL export are system modules: they follow `T_MODULES` in config.sh and carry no Enable buttons. Integration is enabled per group once its worker is set up (`T_INTEGRATION_CONTAINER=true`, default `false`). **Enable for all groups** also turns the module on in groups created later; **Disable for all groups** turns it off everywhere. A group that has a module off gets 404 from its routes.
- **Editor languages:** the editor interface is now translatable and ships French, Spanish, Portuguese, Kiswahili and Modern Standard Arabic (right-to-left), machine translated as a first pass. It opens in the language last picked in that browser, else the browser's language, else English; the language button at the top right (EN), next to the user menu, switches it. Language files are `editor/src/assets/translation.<code>.json`, listed in `editor/src/assets/languages.json`.
- Exports: CSV, MySQL and logstash write the response times a form records (`startTime`, `firstSelectionTime`, `selectionTime` per input, with `record-response-times` on the form), under the column names EF Touch answers already use. Inputs without them get no new columns.
- Exports: a timed grid's `endTime` (when it stopped) is now a CSV, MySQL and logstash column beside its `startTime`, which was already exported.
- Exports: CSV, MySQL and logstash write every figure a `tangy-digest` input saved -- the window the coach picked (`period`, `periodLabel`), the teacher and school it read, and one column per count in `digestCounts` -- beside the input's own value. Columns follow each export's own naming, and a new digest figure needs no change here. The wording a form author wrote (label, hint, `show`) is not exported.
- Online surveys: a respondent's photo, video and audio answers are uploaded as media files (client-uploads) before the response is saved, and the answers are saved only after every file is accepted; a file too large to keep is reported and skipped; per-file caps photo 10 MB, audio 45 MB, video 260 MB; Safari MP4 recordings are kept as .mp4/.m4a.
- **XLSForm module** (Author page): export a group's listed forms as XLSForm workbooks (`.xlsx`) and import workbooks as new unlisted forms, with a review of title, consent, elements, grids and language mode (a workbook with no title starts from the file name). Exported labels are plain text (bold and italic as Markdown, turned back into HTML on import), and skips on a timed grid's progress and a screen's wrong-in-a-row threshold carry over (on import, a timed grid reads its own count again; a date-and-time question becomes a date and a time question, a question matrix becomes radio buttons, a repeat becomes an input group, and a ranking question becomes a Ranking input; on export an input group becomes a repeat and a Ranking input a ranking question; a choice file sent as a sheet of the workbook becomes a new location list). Needs `can_import_export_forms` (import also `can_manage_forms`); sites that add `xlsform` to `T_MODULES` after the upgrade run `node server/src/upgrade/v3.50.3.js` by hand to grant it to Admin roles.
- **Roster module:** import schools, students, teachers, classes and assignments from files (in the background, with a preview), including coaches and teachers at several schools and a Sync choice per user. Imported teachers are trusted by default; re-importing a class replaces its teachers; archive and restore set both archive flags. Period close locks teachers and also archives the classes it closes, so a tablet that knows only the archive flags stops showing them; reopen unlocks the teachers and un-archives only the classes that close archived, leaving an earlier archive alone; a New Year import archives last year's classes; a "Replace" class import moves a child out of the classes the file does not give them and lists every move on the preview before Apply. The teacher preview warns when a locked or blocked teacher in the file will be unlocked on all devices. A class import works with a Grade, Group, Subject curriculum list or a Grade, then Subject one (leave the group column empty). A schools import needs the group's own location levels (400 `NO_LOCATION_LEVELS` without them). An applied import answers as soon as its rows are written and updates record access in the background; a new import waits until then (409 `ACCESS_UPDATING`, progress at `GET /roster/access-update`). Needs only `can_import_roster`. Served at `/api/v1/:groupId/roster`.
- **Form Library module** (Author page): browse the Tangerine Central library, preview a form (questions, and every script flagged for review), open its attached PDF, and copy it into the group, up to 350 MB with its media (`T_FORM_SHARING_MAX_COPY_BYTES`). A form with a newer version in the library than the copy in the group is marked **New version**. A copy arrives unlisted; nothing reaches tablets until an administrator lists it and releases. The site administrator sets the library in config.sh (`T_FORM_SHARING_LIBRARY_URL`, `T_FORM_SHARING_LIBRARY_SIGNING_KEY`; empty uses `https://library.tangerinecentral.org` and its built-in key); a group manager enters the key from the group's library account (**Enter key** / **Replace key**). A copy waits while someone else has the group open in the editor. Rate limits: `T_RATE_LIMIT_FORM_SHARING_READ_MAX` (300) and `T_RATE_LIMIT_FORM_SHARING_WRITE_MAX` (10) per 15 minutes, per user.
- **Integration module:** pipelines fold records into digests that sync to coach tablets. The digest card shows the figures, including how many of each teacher's children are flagged as stuck, with an optional window picker and a 14-day "Due for testing" window; the `tangy-digest-usage` input asks whether the teacher uses Tangerine:Teach. English, Swahili, French and Spanish. The worker runs in its own container (`start-container.sh`).
- **Coach Reports:** one row per teacher and one dot per visit, flagged teachers first; the teacher record shows one row per topic with its status and a "Try a different approach" nudge.
- Modules can put a card on the Author page (`"slot": "author"`, `"icon"`), and their screens show that page in the breadcrumb and side menu. The upgrade gives each existing group's Admin role the module permissions, as a new group's Admin gets.
- Sync (improved mode): a tablet never changes a roster-owned record, such as a class from the roster import. A tablet that already holds its own copy of one drops that copy at the next sync and keeps the server's, so a class closed by a period close leaves the teacher's Home.
- Sync (improved mode): a teacher who loses a record (a child moved, the teacher taken off a class, a class closed) gets the tablet rebuilt on the next sync, after a clean upload.
- Each tablet signs in with its own JWT device credential. Registration QR codes can be personal or group-wide. A username taken on one tablet cannot be registered on another; when two tablets pick the same name offline, the second is offered a new one (e.g. `name_47`). The editor's Improved Devices and user Sync Scope screens ask "Are you sure?" before every user action.
- Editor: Print Content prints the form like a paper copy, with each question's settings, skip logic, validation and hooks written out as text; an "Only form elements" button shows just the questions.
- App start screen: the Tangerine fruit spins while the app loads, slows to a stop, then shows the tangerine® wordmark and "Actionable insights, anywhere." before opening the app. On the APK, Android's own splash before it now shows the same fruit on white instead of the bare launcher icon (needs the new APK installed).
- Inside a form, the header shows the form's location; apps can set it with `T.SetHeaderText(text)`.
- Teach results show the percentage the form saved. Attendance never opens a future date; a group with a fixed attendance date can view past registers read-only.
- Coach: the feedback page opens a topic discussed on the last visit as a follow-up; Home, teacher record and Reports count completed visits only.
- Teach: a grade with more than one stream lists one choice per stream in the class picker ("Daraja 2-A", "Daraja 2-B"), and picking one shows only that stream's classes; a grade with one stream, or classes without a stream, look as before. Custom apps get `T.teach.listGradeStreams()`; `listGrades()` is unchanged. Functional change.
- Teach attendance: the statuses come from a `status` input on the group's attendance form (codes 1/2/3 or present/absent/left_early), with follow-up questions tied to a status, and a reason for absence asked when a learner returns (show-if on `missed_sessions`), saved on the return day and on each missed day; core Teach and custom Teach apps use the same rule (`T.teach.attendanceRules`). Code 3 is Left early: saved with `absent: false`, it does not count as present in the 30-day strip or the class attendance report. A learner back from missed sessions with no return reason yet gets an **Add reason** link on their card that asks only that question. Functional change: there is no Late any more; `teachProperties.showLateAttendanceOption` is removed and no `late` field is saved.
- Teach (core and generic): Add Class asks for the grade, then lists only that grade's subjects; the class curriculum list is Grade, then Group, then Subject. The shared-attendance option is now "Use daily attendance for all selected subjects (once a day)"; left unchecked, attendance is taken for each subject. New groups get attendance, behaviour and scores on by default, plus sample Math and Language forms. `server/src/scripts/curriculum-list-to-groups.js` converts an old flat list (backup first). See the Teach docs. Functional change.
- Teach behaviour: the score on a child's card is the behaviour form's own percentage, normalised to 100, whatever scoring the form uses (it was the raw score divided by a fixed 36). The sample Behavior form's custom scoring now returns 0 to 100; a group whose behaviour form returns a raw total must change its custom scoring the same way. Functional change.
- **Recording length and background audio** (audio recording, video capture): a form builder picks a max length of 5, 15, 30 or 60 minutes, and the length sets the quality, so a file never grows past its size (audio up to 7.2 MB, video up to ~172 MB). Background audio starts when the section holding the question first opens and runs until submit, or until a later section starts its own background recording; a resumed form adds a new part (`<name>_<responseId>_p2.weba`). CSV exports link every part (`<name>_p2`, `<name>_p3` columns), and audio links open the `.weba` file. See Input types in the editor docs.
- **Ranking question** (`tangy-rank`, under Lists): the respondent taps options in order of preference and each shows its rank number; optional **At least** / **At most**. CSV has one column per option holding its rank. See Input types in the editor docs.
- **Repeatable groups:** in the editor a group shows as start and end bands with its questions as ordinary cards between them, so they can be edited, inserted and dragged in or out; **Initial count** and **Max count** are on the group's edit card. On the tablet each copy is titled "Label N", a count shows "N of M", removing a copy renumbers the rest and asks first when it has answers, and the last copy cannot be removed. Form markup is unchanged. Fix: opening and saving a group in the editor no longer drops its `initial-count` and `max-count`.
- **Photo and video capture:** photo capture has a **Photo size** (Small, the default; Medium; High); video capture's camera switch is **Use front-facing camera to film the person holding the tablet**, off by default, and video saves on the PWA and online survey too.

__Changes__

- **Form Sync (functional change, improved sync):** a form set to Download always comes down by the user's locations. The server ignores `filterByLocation: false` in `forms.json`, which used to send every record of the form in the group to everyone who downloads by location. Own records, records collected at a "Collected here" location and assigned records come down as before. Sync Setup, a user's Sync scope and Form Sync now say that a form must be set to Download, or none of its records come down, not even the user's own.
- **Passwords (functional change):** "No password" can no longer be chosen for a group; a group already on it keeps signing in without passwords. A group with no password rule of its own follows the server rule (`T_PASSWORD_POLICY`): a user whose password is weaker is asked for a new one at the next sign-in. See step 8 of the upgrade instructions.
- **Default content set:** new groups start with Example EGRA and Example EGMA forms, a sample location list of District 1 and District 2 with two schools each, and an About page with the Tangerine Central trademark paragraph. `content-sets/content-sets.json` is now tracked and lists only the default set, so the New Group picker offers only Default (functional change). The form list starts with User Profile, then the two examples, with Reporting Dashboard and About archived; the old Example Form is gone; these three platform forms cannot be deleted in the editor.
- `dat-output` answers 404 for a group that has the module off (functional change).
- Sync page, Files: a file the server refuses stays listed after later files upload. The pending count shows an error mark; tap it to see each refused file and the server's reason. The sync no longer ends on "Upload complete" when a file was refused.
- Sanitized CSV export: each row now carries the collector's user-profile columns (school, assigned schools, location, profile id), as the full export does; profile inputs marked `identifier` or listed in `reporting-config.json` `pii` are still left out (functional change: the sanitized export carried no profile columns). Reprocess a group to update rows already written.
- Online surveys: an RTL survey now renders right to left (functional change: `languageDirection` was not applied to the page). A background recording shows a blinking **Recording** badge below the header on the tablet and in surveys.
- Online surveys: a failed submit now opens a modal over the form with **Form could not be submitted** and a large **Retry upload** button (it was a browser alert); **Uploading...** shows as a banner at the top.
- Online surveys: the survey's own messages follow the language picker (Uploading..., Form could not be submitted, Retry upload, a file too large, and the Thank you page), and the photo, video and audio buttons and the Recording badge relabel when the language changes; the failed-submit modal uses the app's accent button and an inline icon. English, French and Spanish (GT) strings added.
- Media uploads (editor media library and tablets) take only the allow-listed image, document, audio, video and font types listed under Security; any other type is refused (functional change: `.svg`, `.html`, `.csv` and other files used to be accepted).
- Tablet: a photo answer is always saved as a media file in client-uploads, like video and audio, never as base64 inside the response (functional change: groups made before the `mediaFileStorageLocation` setting were saving photos into the database). Responses already saved keep their base64 photos.
- Forms: one listing rule everywhere: `listed: false` forms and their records are hidden, `archived` forms cannot be started but their records stay listed. Platform forms are always unlisted.
- Editor: removed the old Print Form Backup screen; Print Content replaces it.
- Editor: confirmations and notices open as in-app popups instead of browser `confirm`/`alert` boxes, and their text is translated (functional UI change).
- Upgrade scripts run by themselves at server start, so the first start after an upgrade is slower. A script that fails or runs longer than 15 minutes (`T_UPGRADE_TIMEOUT_MINUTES`) is stopped and logged with FAIL, the next one runs, and the failed one is retried at the next start.
- The server keeps its SSH deploy key when CouchDB looks empty, and `start.sh` stops if CouchDB cannot see its data folder.
- The largest media upload is a setting, `T_UPLOAD_MAX_BYTES` (default 1 GB).
- `centrallyManagedUserProfile` is deprecated in favour of improved sync (Upload + own records). Functional change: a legacy-sync tablet no longer downloads the user profile from the server, and importing a profile by short code at registration is retired. Turn the setting off and move the group to improved sync.
- The Sync Setup save route moved from `/nest/group/update` (removed) to `/nest/group/sync/<groupId>`.
- `config.defaults.sh` now lists, with their defaults, the server limits (body and upload sizes, claim attempts, XLSForm rate and workbook limits, online survey media limits, upgrade script time limit, secrets key, roster paging, CouchDB shards), and `start.sh` passes them and `T_LOCK_POLICY` to the container. Removed settings nothing read: `T_COUCHDB_SYNC_4_ALL`, `T_REPLICATE`, `T_LANG_DIRECTION`, `T_SYNC_USERNAME`, `T_SYNC_PASSWORD`.
- The MySQL container's host port is a setting, `T_MYSQL_PORT_MAPPING` (default `-p 3306:3306`), so MySQL can start on a host where 3306 is taken. Tangerine always reaches MySQL on 3306 inside Docker; `T_MYSQL_PORT` is no longer passed to the container.

__Security__

No v3.50.x release shipped on its own, so this list (v3.50.1 to v3.50.3) is the change from v3.32.x. Fixes made during v3.50 to features new in v3.50 are folded into the feature.

*Sync and devices*

- Trust is read only from the server trust store: no screen, sync or upload reads it from the user profile. A device cannot get a credential for a profile already on record without proving it (their code, their device's refresh token, or an admin admission).
- A device cannot write a trust state (`syncTrustState`) onto any record it syncs; the roster guard refuses it. The profile carries location only.
- One trust rule for every sync door: a locked or blocked user gets 423 `user_locked`/`user_blocked` with the wipe signal, and no record or an unknown state counts as `unconfirmed`.
- In an improved-sync group an upload must carry the tablet's own device credential: every author must be that user, a new record's creator must be that user, and a stored record's creator can be neither added nor changed. Functional change: a tablet without a credential (a legacy app version) can no longer upload to an improved group; legacy groups are unchanged.
- In an improved-sync group a media upload (photo, audio, video) must also carry the user's own device credential, on an unlocked tablet, for a user not locked or blocked (a closed group: trusted users only). The tablet now sends the credential with every record and media upload in improved groups. Release the client before deploying the server, or tablets on the old app stop uploading to improved groups.
- Registering with an entry code (or the site upload token) no longer replaces the temporary password an admin or a roster import set on someone's central account; only a proven registration (personal code, admission, or the device's own renewal) may (functional: a registrant who ignores a temp password signs in with it instead).
- Device registration refuses server-owned ids such as `roster-import-service-account` as a user, so no device can become the identity every imported record belongs to.
- Group media uploads, from the editor media library and from tablets, take only common image, document, audio, video and font types (jpg, png, gif, webp, pdf, doc, docx, txt, xls, xlsx, mp3, m4a, aac, wav, ogg, oga, opus, amr, weba, mp4, m4v, mov, webm, 3gp, woff, woff2, ttf, otf); anything else is refused, and a file of another type already in the media folder is served sandboxed. `.svg` can no longer be uploaded (finding 125). Functional change: a tablet file of another type (e.g. `.csv`, `.html`) is refused with "File type not allowed" and stays queued on the tablet.
- The tablet's case schedule escapes a case's label and other values inside its row templates (finding 126).
- Approving a user on the Devices screen can carry the location scope the administrator approved; it is checked against the group location list and written before the trust, and a refused scope leaves the user unapproved (ADR-125 D1).
- The Devices screen's Confirm opens an in-app popup listing the locations the user chose at registration, and approving sends exactly that scope; when it downloads, the popup warns that the user will get all records at those locations and every level below. Approving freezes the scope shown: a later edit of the user's own profile does not change it (ADR-125 D1).
- Devices replicate through a filtering proxy (`/api/:groupId/sync/db`), the editor through `/api/:groupId/couch/:db`; the pull selector is enforced on the server.
- `_design/roster-guard` runs on every write to a group database and refuses a device that attributes a record to another user or changes its `createdBy`, deletes another user's record, creates, changes or deletes another user's profile, writes a server-owned id (`module-registry`, `roster-active`, `roster-template:*`, ...), or changes a roster-owned record (also through a forged revision history). Every new group gets it, whatever modules are on; existing groups need it re-installed (upgrade step 4).
- Trust comes from the server's trust record; when it cannot be read, an improved sync session is refused (503). A device is trusted only through a personal registration code; a group entry code admits a user but does not trust them. A closed group takes uploads only from trusted users and syncs records only to trusted users. Claim-by-field admits only a profile an administrator has minted a code for.
- A registration code is read only from the server's own trust record, never from a `registrationToken` field on the user-profile; the roster-guard refuses a device that sets one on any record.
- The roster-guard refuses a device that adds or changes `sisId`, `rosterTeacher`, `rosterStudentCore`, `rosterClass` or `rosterServiceAccount` on any record. Relaying an unchanged value or dropping the field is still allowed.
- Editor writes that go through the server with its own database credential (Data section saves and archive, `PUT`/`POST /api/:groupId/:docId`) are held to the roster-guard's rules: no change to who created a record (`createdBy`), no server-owned records, no change to roster-owned records, no roster selectors or registration tokens, and `/api/:groupId/:docId` cannot delete. A refusal is 403 with the reason. Functional change.
- Releases: a group's APK or online survey is built with a server-owned webpack config that refuses any webpack loader (functional change: the group's own `build` script and webpack config are no longer used). The release also refuses a client file holding an inline webpack loader request (a string such as `'!!./x.js!./y.js'`) or a `node_modules` folder inside `client/`, installs the group's packages without running their install scripts, and builds without the server's environment (no admin database credentials). Before, a user who could edit a group's client files could run their own code on the server at release time.
- Releases: the group build also refuses any client file that uses `import.meta`, which would put the server's build path into the released app (functional change: a group file using `import.meta` now fails the release).
- Per-user lock and block, on every group. A locked user cannot sync, upload or sign in on the tablet, online or offline: the tablet replaces their local password and keeps their account and records; once unlocked they connect and tap "Already have an account? Sign in on this device". A blocked user is logged out and their account and records are removed from the tablet, unsynced ones included (if media is still waiting to upload, their password is scrambled instead). Neither gets a final upload. A lock or block made while the user is registering a device wins.
- Registration, credential refresh, sign-in and improved sync answer 503 ("try again") when the database cannot be read or written, instead of treating the user as new, trusted or saved. A one-time code is spent only once the registration is saved.
- Tablets ask for the password once a day: the first time the app is opened or brought back on a new day, never while a form is open. Functional change, all groups.
- A local account belongs to the group app that made it. Tablet search no longer runs a synced record id as code when a form has no search template.

*Uploads and the group document route*

- The media link route (CSV exports link to it) serves a file only when the input name and record id stay inside the group's uploads folder (an input name is device data); the CSV caps a recording at 100 part columns.
- The upload token reaches only groups listed on the site, is checked in one place and compared in constant time. It can no longer read documents: `/api/<group>/<doc>` needs a session of a group member. Functional change: a group with no entry in `groups` can no longer upload or register through it, and an app that pulls its centrally managed profile on the upload token gets 401.
- Legacy upload (`/api/<group>/upload`, `/upload/<group>`) and online surveys accept only form responses (`TangyFormResponse` with a form id), never design documents, server-owned or roster-owned documents; refused uploads get 403 `refused_document`. An upload that unpacks past 1 GB (`T_UPLOAD_INFLATED_LIMIT_BYTES`) is refused; media uploads over the size limit, with more than 2 files or more than 10 fields get 413. Functional change: any other document type sent to these routes is refused.
- Upload token: an upload can no longer change a stored record's form id (403 `refused_document`). In a legacy-sync group it can no longer delete a stored record that has no `createdBy` (403 `unstamped_record_delete`) or add one to it (403 `created_by_changed`); re-uploading it unchanged still works.
- The group document route (`/api/<group>/<doc>`) refuses `_`-prefixed ids, and ids with a `/`, a `..` or a character outside letters, digits and `_ . : + -`. A new user profile that names another group is refused.
- Removed `/api/<group>/responsesByUserProfileId`, `/responsesByUserProfileShortCode` and `/userProfileByShortCode` in favour of Upload + own records (improved sync). Functional change: old APKs that import a profile by short code stop working; install the new APK and turn on Upload + own records.
- Unused routes are switched off: `/sync-custom/push`, `/bulk-sync/start`, `/bulk-sync/getDbDump`. `POST /nest/group/delete` is removed.

*Editor and server*

- Reading a group's form responses (the Responses list, by form, a single value from a CSV link, one document) needs `can_access_data` in that group; the dashboard's by-month read needs `can_access_data` or `can_access_dashboard`. All of them are served from one place (`/group-responses/*`, `/group-dashboard/*`); the old membership-only `/api/:groupId/responses*` routes and `GET /api/:groupId/:docId` are removed, and old CSV value links and existing group dashboards redirect to the new routes (functional: a missing media value answers 404, and the Responses list shows form responses only).
- A form's alternative template (tablet and editor Data > Uploads) now shows the response's answers as text: markup typed into an answer is escaped before the template sees it, as in search results. A template that relied on an answer being inserted as HTML now shows it as text (functional).
- The editor's groups listing shows who is editing, only in the groups you belong to (super admin: all groups).
- One group-membership rule (super admin, or the group is in the session's memberships or its group permissions) is used by every group gate, the editor's groups listing and the CSV dataset detail. Functional change: a CSV dataset's detail now opens for a member of its group whatever group their session is set to (it needed the session set to that group).
- Rate limiting (table below), a password policy, `helmet` (the editor, login and API refuse framing; sites in `T_CORS_ALLOWED_ORIGINS` can still show a released app under `/releases/` in an iframe), and an httpOnly JWT cookie for the editor. The session JWT secret persists across restarts (`T_SESSION_JWT_SECRET`, else generated once at `/tangerine/groups/.session-jwt-secret`); set it explicitly when running more than one server process.
- Group-scoped routes are bound to the caller's membership of that group. Group details and the group list carry only id, name, creation date and sync mode; sync settings, the sync entry code, release history and roles each need their own permission, and saving Sync Setup changes only sync settings.
- A link on another website can no longer use a signed-in admin's session to call the editor API (functional change: such a link answers 403). Device delete and reset accept only POST, and response archive only PATCH; the unused response delete route is removed.
- A request carrying only the editor session cookie must show it comes from this site: an allowed `Origin`, or `Sec-Fetch-Site` of `same-origin` or `none`; a sibling subdomain (`same-site`) is refused too. A browser too old to send either (e.g. Safari before 16.4) can still open and read pages (GET/HEAD) but not save. Every editor route now answers only its real verb (reads GET; saves POST/PUT/DELETE): CSV template create is POST and delete is DELETE, unreleasing an online survey is POST (functional: a GET to a save route answers 404).
- Editor pages send a Content-Security-Policy that blocks inline scripts and handlers (tablets are unaffected). Text written by other users or tablets shows as text everywhere it was rendered as markup: editor lists and dialogs, CSV links, case-management screens, search results, the Data Dashboard and the on-device report (its pie-chart tooltips included; a field name containing a quote no longer stops the whole report, and functional change: a field takes its own label, never that of a field whose name contains it). The print screens show a form without running its logic, hooks or scripts.
- A user editor can change only accounts with no site-wide permission they lack, never the superuser. `/users/isAdminUser/<username>` answers only for the caller, a user editor, or groups the caller manages. Adding a user to a group refuses a role the group does not define; a holder of `can_manage_group_users` is a delegated group admin and may grant any defined role, themselves included. Only users who may edit a group's forms register presence there.
- Publishing routes (APK, PWA, online survey, CSV data sets) never pass user values through a shell. Publishing a survey needs `can_access_releases`. An APK release is refused when the server runs over http (except localhost); set `T_PROTOCOL=https`. Functional change: a form id other than letters, digits, `-` and `_` cannot be released as a survey.
- Online surveys: submissions are checked against the survey's upload key (re-release a survey app whose `app-config.json` still has the `UPLOAD_KEY` placeholder); a survey login cannot act as an editor session; a survey saves only a new response to its published form and no longer stores `accessUserIds` or `createdBy`. Functional change: a survey that requires sign-in must be submitted within 1 hour of signing in (`T_JWT_EXPIRES_IN`, default `1h`).
- Downloading a CSV export needs `can_access_download_csv` in the owning group; an all-groups export needs the site administrator (the upgrade gives it to every group's Admin and Member roles). CSV exports write an answer starting with `= + - @` as text, array and object cells and the header row included, the OneRoster and registration-codes files too; roster imports refuse a cell starting with `=` (`FORMULA_CELL`), and read back the apostrophe an export adds. CSV templates refuse CouchDB's own ids.
- The editor's database tools stay inside the group's own databases; the MySQL export modules quote table names. Files under `client-uploads` are sandboxed whatever the letter case of the path. The online-survey sign-in and module gates no longer create a CouchDB database named in the request.

*Modules*

- Legacy `mysql` module: the converter binds every document value as a query parameter and writes a form only when its id is a safe table name, so a synced document can no longer change the SQL it runs (functional: a form whose id has other characters is skipped and logged).
- Form Library: a library's title keeps only `<t-lang>` and simple formatting and its description is stored as text; a copied form whose attribute values carry markup is refused; the print-out lists code in `tangy-location` content and `tangy-template` markup. Outbound requests (Form Library, integrations) refuse private and loopback addresses, whether written in the URL or resolved from a hostname. The module page loads only a plain group and module id.

__Rate limits and lockouts__

Optional; read at boot, so a change needs `./start.sh`. Set them in `config.sh`.

| Variable | Default | What it limits |
|---|---|---|
| `T_RATE_LIMIT_WINDOW_MS` | 15 min | The window for the login and password-reset limits |
| `T_RATE_LIMIT_MAX` | 20 | Login attempts per window, per IP |
| `T_RATE_LIMIT_RESET_MAX` | 10 | Password-reset attempts per window, per IP |
| `T_RATE_LIMIT_REGISTRATION_WINDOW_MS` | 5 min | The window for the registration doors only |
| `T_RATE_LIMIT_REGISTRATION_MAX` | 5000 | Registration-door attempts per registration window, per IP |
| `T_RATE_LIMIT_ROSTER_WRITE_MAX` | 90 | Roster imports per window, per user |
| `T_RATE_LIMIT_ROSTER_READ_MAX` | 900 | Roster reads per window, per user |
| `T_CLAIM_ATTEMPT_MAX` | 3 | Failed code claims before that user's door closes |
| `T_CLAIM_ATTEMPT_WINDOW_MS` | 5 min | How long that user's door stays closed |
| `T_RATE_LIMIT_DISABLED` | unset | `true` turns rate limiting off. For a load test, never a live site |

The registration limit is per IP and high on purpose: the wizard checks the code on every keystroke, and a training room shares one address. The claim lockout is per user profile; raise `T_CLAIM_ATTEMPT_MAX` where staff numbers are often mistyped.

__Performance__

- Upgrade: `push-all-groups-views` writes only views whose code changed and builds the index of each one it writes; `align-lockfiles` runs npm once per distinct `package.json` and copies the lock file to the others (functional change).
- Registration code, claim field and record-count lookups use indexes (8.8x and 60x faster on a 7,577-document group).
- The sync proxy relays only ids and revisions in the changes feed (5,631 to 266 bytes per row).
- The `createdBy` backfill at sync start reads only unstamped records (3,702 ms to 9 ms).
- A sync session asks for a smaller first page, so poor connections make progress.
- A device's first sync is seeded from a server manifest (`GET /api/:groupId/sync/manifest`) instead of scanning the whole group.

__Fixes__

- **Reporting:** a group created while the server runs now gets its reporting data and CSV rows without a server restart. Before, its records reached the reporting database only after the next restart.
- **Editor, new group:** opening a group right after creating it (or after being added to it) no longer hangs on "App starting...". The editor renews the session's group access first, and closes that message even when a read fails.
- **Teach behaviour form:** new groups get the English behaviour form (Never / Occasionally / Sometimes / Frequently) instead of the Spanish one. Same questions, values and scoring.
- Exports, grids (scoring change): CSV and MySQL count a grid item marked incorrect with a row marker as incorrect in `tangy-untimed-grid` too (before, only `tangy-timed` read the row mark), and both grids count correct items only up to the last item attempted. Before, an untimed grid counted every item after the last attempted one as correct, and a timed row marked and then cleared still counted as incorrect. Re-exporting an old response gives the corrected figures.
- Editor, saving a form (functional change): a `form.html` containing an HTML comment (`<!-- -->`) is refused with `html_comment_not_allowed` and the editor shows "not saved", because the form parser drops a comment and everything after it. Teach and attendance `student-registration` forms still carry comments and must have them removed before they can be saved.
- PWA release of a custom app (functional change): a group with `client/index.js` is now built on a PWA release, as on an APK release, so the PWA ships this release's `custom-scripts.js`; a build failure stops the release and the previous one stays. Core groups are unchanged.
- Exports (functional change): every readable date column (CSV `startDatetime`/`endDatetime`, logstash, dat-output, MySQL `startDatetime`/`uploadDatetime`) is now written in one format, ISO 8601 in UTC (`2026-11-26T15:04:05.000Z`), by one shared function. The CSV used a local 12-hour time with no AM/PM, so 3 pm read as 3 am, and a row with no start time showed the time of the export; it now shows an empty cell. Logstash `startDatetime` was always empty and is now filled. The millisecond columns (`startUnixtime`, `endUnixtime`, `lastSaveUnixtime`) are unchanged.
- Editor, Text Editor: a long save message (such as "Your changes were not saved...") now sits on its own line under the top bar. It used to squeeze the heading and push the Save texts button off the screen.
- Teach attendance: opening a register no longer saves it. An old register no longer gains learners who enrolled later (they were added as present), and saving a register no longer drops the row of a learner who has since left the class.
- Audio and video recordings are saved every 5 seconds while they record (tablet and PWA), so a crash, a killed app or leaving the screen loses at most the last 5 seconds; pieces left by a crash are joined into the file on the next sync. Before, a recording stayed in memory until Stop, and about 5% of recordings were reported lost. Audio is now Opus `.weba` only.
- Consent (tangy-form 4.52.1): tapping No now ends and submits the form like Submit, so an online survey saves the refused-consent response. Functional change on the tablet: after-submit actions now also run after No.
- Online survey releases: a group with custom code (`client/index.js`) is built before its `custom-scripts.js` is copied, so the survey ships the new build, not the previous one. A group without `index.js` ships the `custom-scripts.js` it has.
- PWA releases: one release per group at a time, with the same stale-lock check (20 minutes) as the APK, and each group builds in its own folder, so two groups releasing together no longer swap files. A busy group now shows "Another PWA release for this group is already in progress" instead of "Release took too long".
- Editor: on the location list Levels tab, levels are picked from a list beside their metadata, and the CSV column mapping screen maps each level in its own card.
- Chrome's password manager now fills in a saved password at login, not only saves it: the password field is marked as the current password and the username (also when picked from the dropdown) is passed to Chrome as the username. Teachers may need to save their password once more.
- Editor: a failed save, delete, archive, copy, form-sync toggle, password policy, location-list import or user role change now shows an error instead of a success message; the form editor shows a banner while its changes are not saved.
- Tablet: sync shows a failure (and retries) when downloaded records fail to save, media uploads fail or the pending-media count cannot be read, instead of Sync Successful; the record download point no longer moves past records that did not save; a rebuild never runs while unsent media cannot be checked. A failed form autosave, profile save, class switch, student archive or behaviour score now shows an error and stays on the screen; autosave no longer stops for good after one failure.
- Tablet: a download that keeps failing stops after 5 attempts instead of retrying until the user cancels; records that failed to save are skipped so the rest still arrive, and are fetched again at the next sync.
- Server: a database error no longer reads as "username free", "no account", "no code" or "user exists"; uploads, account renames, opt-outs and reporting clean-up answer an error (500/503) instead of ok when the save fails.
- Releases: a failed PWA or APK release keeps the previous release and is reported as failed; a failed online-survey release leaves no release and no link and is reported as failed, so it is released again (the editor's APK screen stops with the failed step instead of showing Download).
- Editor: publishing an online survey whose release fails now shows an error and leaves the survey unpublished. It used to say "Survey Published Successfully" and list the survey as published with a link to nothing. A failed un-publish is reported the same way.
- Editor: when the server cannot check whether a username is free, Add New User now says "Could not check the username. Please try again." and keeps REGISTER disabled until a check succeeds. It used to say "Username Unavailable".
- Sign-in: when the server cannot read its users or groups database, login, session extend and the group permission check answer 503 instead of "Invalid Credentials" or a session with no permissions, and the editor keeps the user signed in (showing "Could Not Contact Server.") instead of logging them out.
- Importing a location list from JSON keeps non-English characters.
- Saving a location node works for a group with no `locations` folder yet.
- Print Stimuli prints untimed grids.
- Request Spreadsheets lists the group's forms, and the device Password Policy screen shows and saves the policy, at any editor address.
- Publishing or unpublishing a survey, recording a release and editing a role retry on a concurrent save and report a failure instead of false success.
- Report and Data Dashboard maps show OpenStreetMap tiles again.
- Existing groups get the ECharts Data Dashboard and on-device report at upgrade; their Plotly report rendered blank. The group's editor Data Dashboard page is always replaced (functional change: an old roster-only page is replaced too); its on-device report form only where it still uses Plotly.
- Editor user forms accept modern email addresses; Add New User applies the username rule and password policy as you type.
- Tablet, improved sync: the first sync after a user is confirmed no longer clears the records on the tablet. With no sync scope saved before, the app took it for a changed scope and rebuilt its database, so finished and unfinished records disappeared from the tablet (they were on the server). Now the tablet keeps its records, saves the scope and downloads from the start. A real change of the user's scope still rebuilds.
- Tablet, closed group: the code step after sign-in also accepts the group's entry code, not only a personal code. A user from before the update who had never synced was stuck: every upload was refused and the administrator could not see them. With the group's code they now appear on Improved Devices as Not confirmed; their records upload after you press Confirm.
- Closed group: Improved Devices, Sync scope, Sync Setup and the tablet's code step now say that nothing uploads or downloads until the user is confirmed. They said "upload only", which is true only in an open group.
- Improved Devices: the Records column counts the records the user created. It left out records uploaded after the user was confirmed.
- Sync scope page: the Revoke question says that uploads and downloads both stop and the records stay on the tablet. It named only downloads.
- A class or Teach report with an unknown curriculum opens instead of crashing.
- The summary and response tabs and the Open/Close All Items buttons of a completed form are translated.

## v3.50.2

__New__

- Roster import (OneRoster CSV), per-subject teaching, class placement, and period close.
- Personal registration codes with QR: a device is trusted by a personal code only. A group entry code admits a user to a group but no longer confers trust.
- Active/archived record status, mapped onto the existing `doc.archive` flag.

__Server upgrade instructions__

Follow the v3.50.3 list above; it covers v3.50.1 and v3.50.2 too. The v3.50.1 and v3.50.2 upgrade scripts run by themselves at server start, before v3.50.3's.

## v3.32.2

__General Updates__

- Tangy Audio Recording with Visualization and min-duration setting in edit input
- Tangy Audio Recording NLP: Input to send an audio recording to a natrual language processing (NLP) API endpoint
- Enable setting of tangy-radio-block bg color with --tangy-radio-block-label-bg [tangy-form v4.49.4](https://github.com/Tangerine-Community/tangy-form/releases/tag/v4.49.4)
- Fixes for tangy-prompt-box
- Introduce `autoStopMode` config and UI for both TangyTimedWidget and TangyUntimedGridWidget, allowing selection between "first" and "consecutive" modes for auto-stop behavior.
- Add the Myanmar language translations
- [#3854](https://github.com/Tangerine-Community/Tangerine/issues/3854) - Apply the csv replacement and disabled field handling in csv generation
- Lock file creation on release-apk.sh script to prevent simultaneous APKS.

__Maintenance__

- Load legacy debian apt repo to install archived packages
- Workaround issue on ubuntu24 by rebuilding jdk8

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).


## v3.32.1

__General Updates__

- [#3776](https://github.com/Tangerine-Community/Tangerine/issues/3776) Add platform config variable T_USER_SHORT_CODE_LENGTH to set the length of the user short code

Enables configuration of the length of the user profile short code, which are used in Tangerine Sync Protocol 1 to import existing responses into a device. The default length in 6 characters. Tangerine users with custom userProfileIds should consider increasing the value to avoid duplicate ids. To change the value, set `T_USER_SHORT_CODE_LENGTH` in the `config.sh` file to set the length of the user short code, then run `docker exec -it tangerine push-all-groups-views`.

- Add shared csv template parameter to generate csv data sets script and API

The `/api/create/csvDataSets/` API and script called [generate-csv-data-sets](./server/src/scripts/generate-csv-data-sets/bin.js) are useful to generate CSV Data Sets (Spreadsheets) across all forms in all groups. This change adds a second parameter called `sharedCsvTemplateId` which is the CouchDB Id of a Spreadsheet Template stored in the groups database named `group-<id>-csv-templates`. When the parameter is provided to the script or API, the CSV Template will be applied to control the headers on the CSV datasets produced by the process. Only CSVs will be produced for groups that have the `sharedCsvTemplateId` template in the `group-<id>-csv-templates` database.

- Format Form Titles in Tangerine Web UI to show the form title or form id with translations
  - Fixes [#3735](https://github.com/Tangerine-Community/Tangerine/issues/3735)
  - Closes [#3751](https://github.com/Tangerine-Community/Tangerine/issues/3751)

Form Titles will now appear in more places in the Tangerine Web UI for improved readability. If the form title doesn't contain `t-lang` tag, return the text. Otherwise, it will use the English translation if it exists or the first translation if there's no English version of the title. Use the same heuristic in the pipe when creating and naming csv files.

- Tangy Audio Recording and Audio Playback Inputs

Two new inputs are available for recording and playing back audio.

```html
<tangy-audio-recording name="test-audio" label="Record Audio"></tangy-audio-recording>
<tangy-audio-playback name="test-playback" label="Audio Playback" src="assets/sounds/fewtimes_Eng.mp3"></tangy-audio-playback>
```

- Add Modern Standard Arabic (MSA) to the list of supported languages

Users can set the language of the tablet to Modern Standard Arabic (MSA) by selecting the 'Arabic' in the client and add `t-lang ar` tags to text labels in forms

- [3811](https://github.com/Tangerine-Community/Tangerine/pull/3811) Documentation Overhaul

__Libraries and Dependencies__
- [translation-web-component](https://github.com/Tangerine-Community/translation-web-component): Update `t-select` with a `currentLanguageDirection` property to enable RTL support.
- tangy-form: Updates and fixes for Audio Recording and Playback inputs
- tangy-form-editor: Updates and fixes for Audio Recording and Playback widgets

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).

*Special Instructions for this release:* 

Once the Tangerine and CouchDB are running, run the upgrade script for v3.32.1:

`docker exec -it tangerine /tangerine/server/src/upgrade/v3.32.1.js`

## v3.32.0

Tangerine v3.32.0 contains a major update to the deployment and fuctionality of Online Surveys including the introduction of authentication and case association. 

__Online Survey Authentication__

Online Surveys can now be released for public access or require authentication. When authentication is required, data collectors will be required to provide a device user Access Code to access the survey. The survey will be associated with the device user who provided the short code. 

To deploy an Online Survey and require authentication:
1. Create the form
2. Add the `"requireAccessCode": true` property to the `app-config.json` file
3. Navigate to Deploy > Release Online Survey for the group
4. In the Unpublished Surveys list, click the <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="rgb(255, 149, 34)"><path d="M240-80q-33 0-56.5-23.5T160-160v-400q0-33 23.5-56.5T240-640h40v-80q0-83 58.5-141.5T480-920q83 0 141.5 58.5T680-720v80h40q33 0 56.5 23.5T800-560v400q0 33-23.5 56.5T720-80H240Zm0-80h480v-400H240v400Zm240-120q33 0 56.5-23.5T560-360q0-33-23.5-56.5T480-440q-33 0-56.5 23.5T400-360q0 33 23.5 56.5T480-280ZM360-640h240v-80q0-50-35-85t-85-35q-50 0-85 35t-35 85v80ZM240-160v-400 400Z"/></svg> icon to deploy a survey and require an access code.

__Custom Markdown for Online Survey Login Page__

Custom styling (text, logos, formatting etc.) can be added to the login page for Online Surveys. In the content set repository, create a file called `client/custom-login-markup.html`. The file can contain any valid html. Any images can be added to the `media` folder and used in the html. Example [Custom Login Markup](content-sets/case-module/client/custom-login-markup.html).

__Online Survey Case Form Authentication__

Online Surveys with authentication can also be configured when using the Case Module. This is useful for studies who want to deploy secure forms without needing to install a full PWA or APK for one form associated with the case. For example, a mother-child cohort study deploys Tangerine to track the health of the mother and child after birth. Labs are collected in the field and sent for analysis. Instead of requiring the lab to install a tablet or PWA with the Tangerine app, the lab forms can be deployed online to simplify the completion process.

To configure forms for secure deployment online in Case, add the `"allowOnline": true` property to the `eventFormDefinitions` section in the case definition file. See the form definition for `form-allowed-online-survey` in [case-type-1](./content-sets/case-module/client/case-type-1.json).

__Online Survey Help Link__

A help link can be added to the web pages for Online Surveys and will appear with the <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="#5f6368"><path d="M478-240q21 0 35.5-14.5T528-290q0-21-14.5-35.5T478-340q-21 0-35.5 14.5T428-290q0 21 14.5 35.5T478-240Zm-36-154h74q0-33 7.5-52t42.5-52q26-26 41-49.5t15-56.5q0-56-41-86t-97-30q-57 0-92.5 30T342-618l66 26q5-18 22.5-39t53.5-21q32 0 48 17.5t16 38.5q0 20-12 37.5T506-526q-44 39-54 59t-10 73Zm38 314q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z"/></svg> icon in the header. Define the link url by adding the `"helpLink": "https://www.tangerinecentral.org"` property to the `app-config.json` file. When clicked, the link will open in a new browser window.

__Tangerine Case APIs__

- `/userProfile/createUserProfile/:groupId`
    - Creates a user-profile document in the group
    - Additional body data in json format will add properties to the user-profile: `{ "age": "7", "dob": "1/1/2018"}`
- `/case/createCase/:groupId/:caseDefinitionId`
    - Creates a case in the group with the case type defined by the case definition id
    - Additional body data in json format will add properties to the case: `{ "age": "7", "dob": "1/1/2018"}`
- `/case/readCase/:groupId/:caseId`
    - Read a case from the group with the case id
- `/case/createCaseEvent/:groupId/:caseId/:caseDefinitionId/:caseEventDefinitionId`
    - Creates an event with the event type as defined in the case definition
- `/case/createParticipant/:groupId/:caseId/:caseDefinitionId/:caseRoleId`
    - Creates a participant with the case role as defined in the case definition
- `/case/getCaseEventFormSurveyLinks/:groupId/:caseId/`
    Returns a JSON document with the urls for all case forms with active online surveys in the format:
    ```json
    {
      "eventDefinitionId": event.caseEventDefinitionId,
      "eventFormDefinitionId": eventForm.eventFormDefinitionId,
      "formId": formId,
      "url": url
    }
    ```

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).

*Special Instructions for this release:* N/A


## v3.31.2

__General Updates__

- Add APIs to access MySQL tables
Data Managers who have been granted the `can_access_mysql_api` permission can now access Tangerine MySQL data through the web interface. This is useful for building reporting dashboards within Tangerine or through other tools like PowerBI, R, Stata or Tableau. 

See the [Custom Dashboard Example](docs/editor/custom-dashboard.md) for instructions.

- Scoring: Add scoring percent and denominator values
When Tangerine form scoring is turned on, each section will now output the score, percent, and denominator values. The values will be output in csv and mysql data as:
- `<section_name>_score_denominator`
- `<section_name>_score_percent`

Projects who want this functionality to run on existing uploads can use a Tangerine Wedge script: 
[Add Scoring Percent and Denominator](https://github.com/ICTatRTI/couchdb-subscribe-and-action-example/tree/unicef-bangla-section-score-count-and-percent)

- Add server scripts: New server administration scripts

__Fixes__
- After adding a user to a group, navigate back to the user table
- Run 'npm install' during APK and PWA builds to ensure installation of dependencies and build for custom code

__Libs and Dependencies__
- Bump tangy-form to v4.46.1 to add scoring percent and denominator values
- Bump tangy-form-editor to v7.18.2

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).

*Special Instructions for this release:* N/A

## v3.31.1

__General Updates__

- Allow mysql outputs of TANGY-TIMED and TANGY-UNTIMED-GRID data

__Administration__

- The `reporting-cache-clear` script will honor the environmnt variable `T_ONLY_PROCESS_THESE_GROUPS` to limit the groups processed
  * Set `T_ONLY_PROCESS_THESE_GROUPS` to a comma-separated list of group names to limit the groups cleared and then processed by the script

__Fixes__
- Fixes for editing of Form Responses in the server web UI
  * Edits of Attendence, Behavior, and Scoring are currently prohibited in the server web UI
  * Verified and Archived Form Responses must be Unverified and Unarchived before editing is available
- Teacher Dashboard Scoring: Fix issues with custom scoring
- Fix output of Case Participants to mysql
- Fix online survey release

__Libs and Dependencies__
- Bump version of `tangy-form` to v4.54.4
  * Fix check for 'readOnly' input metadata
  * Fix undefined access of input without tagName
  * Fix missing function parens

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).

*Special Instructions for this release:* N/A



## v3.31.0

__New Features__

- **Audio and Visual Feedback**: A new Prompt Box widget available in form authoring allows a form designer to add audio and visual feedback connected to Radio Block widgets. This feature provides a toolset for creating self-guided assessments. See the example in [tangy-forms](https://github.com/Tangerine-Community/tangy-form/blob/master/CHANGELOG.md#v4430). [#3473](https://github.com/Tangerine-Community/Tangerine/issues/3473)

- Client Login Screen Custom HTML: A new app-config.json setting, `customLoginMarkup`, allows for custom HTML to be added to the login screen. This feature is useful for adding custom branding or additional information to the login screen. As an example:
```json
"customLoginMarkup": "<div style='text-align: center;'><img src='assets/media/logo.png' alt='logo' style='max-width: 100%;'></div>"
```

- **Improved Data Management**: 
  * Data Managers now have access to a full workflow to review, edit, and verify data in the Tangerine web server. The Data Manager can click on a record and enter a new screen that allows them to perform actions align with a data collection supervision process.
  * Searching has been improved to allow seaqrching for a specific ID in the imported data. This feature is useful for finding specific records synced to the server when reviewing or editing completed form responses. [#3681](https://github.com/Tangerine-Community/Tangerine/issues/3681)

__Fixes__
- Client Search Service: exclude archived cases from recent activity
- Media library cannot upload photos [#3583](https://github.com/Tangerine-Community/Tangerine/issues/3583)
- User Profile Import: The process of importing an existing device user now allows for retries and an asynchronous process to download existing records. This fixes an issue cause by timeouts when trying to import a user with a large number of records. [#3696](https://github.com/Tangerine-Community/Tangerine/issues/3696)
- When `T_ONLY_PROCESS_THESE_GROUPS` has a list of one or more groups, running `reporting-cache-clear` will only process the groups in the list

__Tangerine Teach__

- Add toggle in Attendence Check for 'late'. A teacher can click through the status of 'present', 'late', or 'absent' for each student.
- Use `studentRegistrationFields` to control showing name and surname of student in the student dashboard

__Libs and Dependencies__
- Bump version of `tangy-form` to v4.31.1 and `tangy-form-editor` to v7.18.0 for the new Prompt Box widget
- Bump version of `tangy-form` to v4.45.1 for disabling of `tangy-gps` in server edits

__Server upgrade instructions__

See the [Server Upgrade Instructions](https://docs.tangerinecentral.org/system-administrator/upgrade-instructions).

*Special Instructions for this release:* 

Once the Tangerine and CouchDB are running, run the upgrade script for v3.31.0:

`docker exec -it tangerine /tangerine/server/src/upgrade/v3.31.0.js`



## v3.30.2

__New Features__

- Customizable 'About' Page on client [#3677](https://github.com/Tangerine-Community/Tangerine/pull/3677)
-- Form developers can create or update a form with the id 'about'. There is an example form in the [Content Sets](https://github.com/Tangerine-Community/Tangerine/tree/release/v3.30.2/content-sets/default/client/about)
-- The form will appear in the 'About' page on the client

__General Updates__
- Password Visibility -- the login and register screen on the client shows an 'eye' icon used to hide or show passwords
- Re-organization of the client app menu
- Reintroduce `registrationRequiresServerUser` app config setting to make managing central user more flexible
   - use `registrationRequiresServerUser` to require an import code when registering users on the client
   - use `centrallyManagedUserProfile` to require an import code AND only allow changes to the user profile on the server
   - use `hideProfile` to hide the manage user profile page from on the client

__Teach Module Updates__
- Behavior screen show a link instead of a checkbox to access the Behavior form
- Hint text added to attendance, behavior, and scoring tables
- Improved save messaging for attendance and scoring
- In Attendance Reports:
  - add start and end dates to view a custom date range report
  - Fix the names not displaying in the tables

__Fixes__
- Get Media Uploads working in Editor [#3583](https://github.com/Tangerine-Community/Tangerine/issues/3583)
- CSV Generation broken with 'doLocalWorkaround is undefined' error


__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. 
df -h
# If there is not more than 12 GB plus the size of the data folder, create more space before proceeding. 
# Good candidates to remove are: data back-up folders and older versions of the Tangerine image
# rm -rf ../data-backup-<date>
# docker rmi tangerine/tangerine:<version>
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.30.1 v3.30.1
./start.sh v3.30.2
# Run the update to copy the new About page to all groups on your site.
docker exec -it tangerine /tangerine/server/src/upgrade/v3.30.2.js
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:<previous_version>
```



## v3.30.1

__New Features__
- Multiple Location Lists can be configured using the Tangerine server web interface
-- Create and manage location lists for use in Tangerine forms
-- The default location list is used for device and device user assignment.
- The app-config.json teachProperties has new properties, `"unitDates"` and `"studentRegistrationFields"`:
  ```    
  "unitDates": [{"name": "Unidad 1","start": "2023-02-15", "end": "2023-04-23"}, {"name": "Unidad 2","start": "2023-04-24", "end": "2023-06-30"}], 
  "studentRegistrationFields": ["student_name", "student_surname", "phone", "classId"]
  ```
  The `unitDates` property is used to configure the dates for each unit in the Class module. 
  The `studentRegistrationFields` property is used to configure the fields from the Student Registration form to be saved in the class attendance, behavior, and score register and CSV's.
- The app-config.json teachProperties has a new property, `"showAttendanceCalendar"`, which enables the Attendance Calendar in the Class module when set to true.
- Intl/locale support in Class: The class module currently supports the es-gt locale. Add additional locales in class/module.ts:
  ```js
  import { registerLocaleData } from '@angular/common';
  import localeEsGt from '@angular/common/locales/es-GT';
  registerLocaleData(localeEsGt);
  ```
- The "Request spreadsheets" CSV output form now has three new forms to view if `useAttendanceFeature` is set to true in app-config.json: Attendance, Behavior, and Score

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. 
df -h
# If there is not more than 12 GB plus the size of the data folder, create more space before proceeding. 
# Good candidates to remove are: data back-up folders and older versions of the Tangerine image
# rm -rf ../data-backup-<date>
# docker rmi tangerine/tangerine:<version>
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.30.1 v3.30.1
./start.sh v3.30.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:<previous_version>
```

## v3.30.0

__New Features__

- The 'teach' content-set now supports an optional 'Attendance' feature, enabled by adding `"useAttendanceFeature": true` and `"homeUrl": "attendance-dashboard"`
 to app-config.json. It also has a new Class/Attendance menu which enables collection of those values per student, and an 'Attendance' report. 
- The Attendance records generate _id's based on the grade, curriculum, user, and date and time of the record, so that they can be sorted chronologically.
  See dashboard.service generateSearchableId for details.
- Class now supports `eventFormRedirect` to redirect to different url after submit: `on-submit="window.eventFormRedirect = `/attendance-check`"`
- New app-config.json configuration for teach properties:
  ```js
  "teachProperties": {
    "units": ["Unidad 1", "Unidad 2"],
    "attendancePrimaryThreshold": 80,
    "attendanceSecondaryThreshold": 70,
    "scoringPrimaryThreshold": 70,
    "scoringSecondaryThreshold": 60,
    "behaviorPrimaryThreshold": 90,
    "behaviorSecondaryThreshold": 80,
    "useAttendanceFeature": true
  }
  The PrimaryThreshold and SecondaryThreshold values are used to determine the color of the cell in the reports.

- Updated docker-tangerine-base-image to v3.8.0, which adds the cordova-plugin-x-socialsharing plugin and enables sharing to WhatsApp.

__Fixes__
- Fixed PWA assets (sound,video) only work when online [#1905](https://github.com/Tangerine-Community/Tangerine/issues/1905)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade. 
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.30.0 v3.30.0
./start.sh v3.30.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.29.1
```

## v3.29.1

__Fixes__

- Fix undefined referencein markQualifyingEventsAsComplete

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. 
df -h
# If there is not more than 12 GB plus the size of the data folder, create more space before proceeding. 
# Good candidates to remove are: data back-up folders and older versions of the Tangerine image
# rm -rf ../data-backup-<date>
# docker rmi tangerine/tangerine:<version>
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.29.1 v3.29.1
./start.sh v3.29.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:<previous_version>
```

## v3.29.0

__New Features__
- Case, Event and Form Archive and Unarchive

We have released an update to Tangerine which allows for the archiving and un-archiving of both events, and forms within events. This is an extension of the already existing functionality by which an entire case can be archived. The purpose of this is to empower data management teams using Tangerine to "clean up" messy cases where extraneous data has been added to a case in error, or by a conflict situation. The purpose of this document is to summarize both the configuration to enable this, and to demonstrate the use of these functions. This functionality will only apply to the web-based version of Tangerine, and will not be available on tablets.

__Package Updates__
- Updated tangy-form to v4.40.0

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. 
df -h
# If there is not more than 12 GB plus the size of the data folder, create more space before proceeding. 
# Good candidates to remove are: data back-up folders and older versions of the Tangerine image
# rm -rf ../data-backup-<date>
# docker rmi tangerine/tangerine:<version>
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.29.0 v3.29.0
./start.sh v3.29.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:<previous_version>
```

## v3.28

- This became v4

## v3.27.8

__New Features__
- New server configuration setting for output value of optionally not answered questions
  - The value set in the config variable `T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH` in `config.sh` will be the value of questions that are optional and not answered by the respondent.
  - The default value is "SKIPPED" for consistency with previous outputs
- CSV outputs now include the metadata variables `startDateTime` and `endDateTime`  auto-calculated from the `startUnixTime` and `endUnixTime` variables
- Additional parameter for the csv data set generation process to ignore `user-profile` and `reports` from the output csv files

__Fixes__
- Copy all media directories from the client form directories to ensure assets are available in online surveys
- Allows form developers to publish images and sounds in online surveys
- Fix the language dropdown in online surveys
- Outputs will no longer try to process outputs for `TANGY-TEMPLTE` inputs

__Breaking Changes__
- Removes build dependencies for legacy python `mysql` output module
  - For those using the legacy module, [see the documentation move to the new `mysql-js` module](https://docs.tangerinecentral.org/system-administrator/mysql-js/)

__Package Updates__
- Lock @ts-stack/markdown to 1.4.0 to prevent breaking of builds

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade. 
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.27.8 v3.27.8
./start.sh v3.27.8
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.7
```


## v3.27.7

__Fixes__
- Enable mysql-js module outputs for online-survey app data

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout -b v3.27.7 v3.27.7
./start.sh v3.27.7
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.6
```


## v3.27.6

__Fixes__
- Address issues using the CaseService `createCaseEvent` API in `on-submit` logic by making the function synchronous

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.6
./start.sh v3.27.6
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.5
```


## v3.27.5

__Fixes__
- CSV Generation: Fix permissions on generate csv batch script

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.5
./start.sh v3.27.5
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.4
```


## v3.27.4

__Fixes__
- Synchronization: Update Reduce Batch Size button to apply during normal sync for pull and push

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.4
./start.sh v3.27.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.3
```

## v3.27.3

__Fixes__
- Fix running the `reporting-cache-clear` command on the `mysql-js` module
- Extend the particpantID key to 80 chars to handle long keys for T_MYSQL_MULTI_PARTICIPANT_SCHEMA
    - For those using `mysql-js`: This change requires running `reporting-cache-clear` to take effect.
- Fix missing groupId in user-profile PR: [#3494](https://github.com/Tangerine-Community/Tangerine/pull/3494)
  - This bugfix added groupId to the user-profile.
  - In mysql-js, it also throws an error when groupId is missing. [Relevant commit](https://github.com/Tangerine-Community/Tangerine/pull/3494/files#diff-84876aa37057bd8bf558b8f60d01b30821e3dbfd53ba442d5a74432822ceb11bR779). This is different from earlier behavior, which lets the document pass without an error. All docs should have a groupId. 


__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.2
./start.sh v3.27.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.2
```

## v3.27.2

__Fixes__
- Tangerine on Android APK ignore requestFullscreen() [#3539](https://github.com/Tangerine-Community/Tangerine/issues/3539)
- This fix above also adds a new app-config.json property - `exitClicks` - enables admin  to set number of clicks to exit kioskMode.
- Fixed: Tangy-radio button and tangy keyboard do not render on Online survey [#3551](https://github.com/Tangerine-Community/Tangerine/issues/3551)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.2
./start.sh v3.27.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.1
```

## v3.27.1

__Fixes__
- Limit debugging logs in csv generation to prevent exec from hitting max_buffer issue
- Add protection to use of onEventOpen and onEventClose API

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.1
./start.sh v3.27.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.27.0
```

## v3.27.0

__NEW Features__
- Update triggers for Case API hooks

The Case Service API has a set of functions that are triggered on events. An implementer of Tangerine using the Case module can add these triggers to their case definition json in order to hook into these actions. The variable name to add is the trigger, e.g. `onCaseOpen` and the value is valid javascript that will run when the trigger is fired. The following changes were made to the hooks:

-- `onCaseClose` hook will fire when the case is closed by the user by clicking the 'X' in the upper-left corner
-- `onCaseOpen` hook will fire when the case is opened (no change)
-- `onEventOpen` has been changed to fire when a Case Event is clicked on the Case Summary page
-- `onEventClose` has been changed to fire when the Event page is closed
-- `onEventCreate` has been added and will fire when the user creates a new event using the dropdown in the Case Summary page
-- `onEventFormOpen` has been added and will fire when the user opens a form from the Event page
-- `onEventFormClose` has been added and will fire when the user closes a form

__Fixes__
- Check for custom search js when creating user dbs (Tangerine Preview)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.27.0
./start.sh v3.27.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.26.2
```

## v3.26.2

__DEPRECATION NOTICE AND UPCOMING MODULE DELETION__

The mysql module is deprecated; it will be removed *soon* from this source code in the v3.28.0 release. 
We have been using the mysql-js in production for a few months and it is more performant 
and reliable than the output of the mysql module. We recommend switching to the mysql-js module. 
See the [MySQL-JS Module doc](./docs/system-administrator/mysql-js.md) for upgrade and configuration information.

__New Features__
- New group content-set dropdown: PR 3275 - https://github.com/Tangerine-Community/Tangerine/pull/3275 - enables a content-set dropdown and is already in main. Modify the template (content-sets-example.json) and rename to content-sets.json to enable the dropdown.

__Fixes__
- Created Feedback dialog to resolve layout issue on mobile devices PR: [#3533](https://github.com/Tangerine-Community/Tangerine/pull/3533)
- Fix for Class listing breaks if you archive all classes in Teach; unable to add new classes. Issue: [#3491](https://github.com/Tangerine-Community/Tangerine/issues/3491)
- Fix for Mysql tables not populating; ER_TOO_BIG_ROWSIZE error in Tangerine logs. Issue: [#3488](https://github.com/Tangerine-Community/Tangerine/issues/3488)
- Changed location of mysql-js config file to point to the mysql-js directory. Also increased memory parameters in conf.d/config-file.cnf. 
- If you are using the mysql container and are having errors with very large forms, the new settings in ./server/src/mysql-js/conf.d/config-file.js
  should help. You will need to completely rebuild the mysql database. See the "Resetting MySQL databases" section in the [MySQL-JS Module docs](./docs/systems-administrator/mysql-js.md).
- Important: If you already have a mysql instance running and don't want to rebuild the mysql database, delete the `innodb-page-size=64K`
  line from ./server/src/mysql-js/conf.d/config-file.js; otherwise, your mysql instance will not start. 
- Fix for CSV Download fails with larger forms. Issue: [#3483](https://github.com/Tangerine-Community/Tangerine/issues/3483)

__Backports__

The following feature was backported from v3.24.6 patch release:

- T_UPLOAD_WITHOUT_UPDATING_REV : A new config.sh setting for use in high-load instances using sync-protocol-1.
  *** Using this setting COULD CAUSE DATA LOSS. ***
  This setting uses a different function to process uploads that does not do a GET before the PUT in order to upload a document.
  Please note that if there is a conflict it try to POST the doc which will create a new id and copy the _id to originalId.
  If that fails, it will log the error and not upload the document to the server, but still send an 'OK' status to client.
  The failure would result in data loss.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.26.2
./start.sh v3.26.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.26.1
```

## v3.26.1

__NEW Features__
- New configuration parameter: `T_LIMIT_NUMBER_OF_CHANGES` - Number of change docs from the Couchdb changes feed queried 
  by reporting-worker (i.e. use as the limit parameter). Default: 200.
- Added volume mapping for translations dir in start script. 
- A new `mysql-js` module replaces the old `mysql` module. Documentation is [here](https://docs.tangerinecentral.org/system-administrator/mysql-js/). 
  The new `mysql-js` module is faster and more accurate than the old `mysql` module. It no longer uses an intermediate 
  "group-uuid-mysql" couchdb; instead, it reads from the _changes feed and writes directly to a 
  MySql database. To use the new module, add `mysql-js` to the T_MODULES list of modules and configure the following settings:
  - T_MYSQL_CONTAINER_NAME="mysql" # Either the name of the mysql Docker container or the hostname of a mysql server or AWS RDS Mysql instance.
  - T_MYSQL_USER="admin" # Username for mysql credentials
  - T_MYSQL_PASSWORD="password" # Password for mysql credentials
  - T_USE_MYSQL_CONTAINER="true" # If using a Docker container, set to true. This will automatically start a mysql container 
    when using a Tangerine launch script.

__Fixes__
- Student subtest report incorrect for custom logic inputs [#3464](https://github.com/Tangerine-Community/Tangerine/issues/3464)
- Init paid-worker file when server restarted. 
- Fix bug in start.sh script for --link option
- Rename T_REBUILD_MYSQL_DBS to T_ONLY_PROCESS_THESE_GROUPS. Configure T_REBUILD_MYSQL_DBS to list group databases to be 
  skipped when processing data through modules such as mysql and csv.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.26.1
./start.sh v3.26.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.26.0
```

## v3.26.0

__NEW Features__

- MySQL JS Module: 
-- Track and output changes through the CouchDB Changes Feed
-- Connect to a MySQL Server of your choice via a url and credentials
- Add app-config flag to force confirmation of each form response created on the client
- Update to tangy-form and tangy-form-editor which enables configuration of automatic scoring in Editor for groups using Class. Issue: [#1021](https://github.com/Tangerine-Community/Tangerine/issues/1021)
- Documented a list of  [Reserved words in Tangerine](./docs/editor/reserved-words.md)
- Bump docker-tangerine-base-image to v3.7.4 (enables RECORD_AUDIO permission for APK's), tangy-form to 4.38.3, tangy-form-editor to 7.15.4.

__Fixes__

- Add protection when using Case APIs that load other cases than the currently active case
- feat(custom-scoring): If customScore exists, use it [#3450](https://github.com/Tangerine-Community/Tangerine/pull/3450
- fix(record-audio): Request audio permissions [#3451](https://github.com/Tangerine-Community/Tangerine/pull/3451)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.26.0
./start.sh v3.26.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.26.0
```

## v3.25.1

__Fixes__

- Fix logic in has merge change permissions

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.25.1
./start.sh v3.25.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.25.1
```


## v3.25.0

__NEW Features__

- Improvements to Issues on the Client and Server [3413](https://github.com/Tangerine-Community/Tangerine/pull/3413)
-- Add app-config flag to allow client users to Commit changes to Issues
-- Add user-role permissions to select which events or forms Issue changes can be commited on the client
-- Pull form responses changed in Issues on the server down to the client
- Add parameter to CSV Dataset Generation that allows exclusion of archived form definitions

__Fixes__

- Apply isIssueContext correctly on the client

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.25.0
./start.sh v3.25.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.25.0
```

## v3.24.6

__NEW Features__

- T_UPLOAD_WITHOUT_UPDATING_REV : A new config.sh setting for use in high-load instances using sync-protocol-1. 
  *** Using this setting COULD CAUSE DATA LOSS. ***
  This setting uses a different function to process uploads that does not do a GET before the PUT in order to upload a document. 
  Please note that if there is a conflict it will copy the _id to originalId and POST the doc, which will create a new id. 
  If that fails, it will log the error and not upload the document to the server, but still send an 'OK' status to client. 
  The failure would result in data loss.

## v3.24.4

__NEW Features__

- Ability to add scoring from the interface (24 hours) [#1021](https://github.com/Tangerine-Community/Tangerine/issues/1021)


__Fixes__

- User is forced to stay on form until submission [#3215] - changed current-form-id to incomplete-response-id
- Bumped tangy-form to 4.37.0 and tangy-form-editor to 7.14.11.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.24.4
./start.sh v3.24.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.24.3-final
```
## v3.24.3-final

Please note that this release is tagged v3.24.3-final, not v3.24.3. This is a deviation from our usual format; we will resume the previous format in the next release.

__New Feature__
- To force user to stay on form until submission, set `"forceCompleteForms":true' in the group app-config.json. Issue: [#3215](https://github.com/Tangerine-Community/Tangerine/issues/3215)

__Fixes__
- Separate Archived and Active forms in Request Spreadsheet screen [#3222](https://github.com/Tangerine-Community/Tangerine/issues/3222)
- When incomplete results upload is enabled on a group, do not save empty record when using sync-protocol 1. [#3360](https://github.com/Tangerine-Community/Tangerine/issues/3360)
- Enable editing the "No" confirmation alert for tangy-consent [#3025](https://github.com/Tangerine-Community/Tangerine/issues/3025)
- Fix Sync error caused by async directory error when creating media directories [#3374](https://github.com/Tangerine-Community/Tangerine/issues/3374)
- Exclude client-uploads folder from APK and PWA releases [#3371](https://github.com/Tangerine-Community/Tangerine/issues/3371)
- Remove ordering of inputs when creating spreadsheets [#3252](https://github.com/Tangerine-Community/Tangerine/issues/3252)
- Bumped tangy-form-editor to v7.14.8 to add Video Capture input warning text [#3376](https://github.com/Tangerine-Community/Tangerine/issues/3376)
- Bumped tangy-form to [4.36.3](https://github.com/Tangerine-Community/tangy-form/releases/tag/v4.36.3).
- Updated the online-survey-app routing to route to a specific form, and also adds an optional routing option. PR:[#3387](https://github.com/Tangerine-Community/Tangerine/pull/3387)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.24.3-final
./start.sh v3.24.3-final
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.24.2
```

## v3.24.2

__Fixes__
- Hide Case Events form the Schedule View that are 'inactive'
- Add the 'endUnixTimestamp' to mysql outputs generated by the python module
- Remove unnecessary and expensive query for conflicts during synchronization on the client PR: [#3365](https://github.com/Tangerine-Community/Tangerine/pull/3365/files)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.24.2
./start.sh v3.24.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.24.1
```

## v3.24.1

__New Features__

- Feature: New version of mysql module, called mysql-js, which is coded in javascript instead of python. This module exports records much faster than previous version. It should also use much less memory and provide more flexibility in terms of column data types and (eventually) support of different types of databases. Issue: [#3047](https://github.com/Tangerine-Community/Tangerine/issues/3047)
- Feature: Enable upload of files created by the tangy-photo-capture and tangy-video-capture inputs. PR: [#3354](https://github.com/Tangerine-Community/Tangerine/pull/3354)
  Note:  In order to cause minimal negative impact upon current projects, the default behavior will be to save image files created by the tangy-photo-capture input to the database, instead of saving to a file and uploading. That being said, it is preferable to save as a file and upload. To over-ride this default, set the new `mediaFileStorageLocation` property to 'file' in the group's app-config.json. The default is 'database'. If this property is not defined, it will save to the database. New groups will be created with
  `mediaFileStorageLocation` set to 'file'. Videos created using the tangy-video-capture input will always be uploaded to the server due to their large file size. 

__Fixes__
- The default password policy (T_PASSWORD_POLICY in config.sh) has been improved to support most special characters and the T_PASSWORD_RECIPE description has been updated to list the permitted special characters. Issue: https://github.com/Tangerine-Community/Tangerine/issues/3299

  Example:

```shell
(\` ~ ! @ # $ % ^ & * ( ) \ - _ = + < > , . ; : \ | [ ] { } )
```

- Enable forms without location to be viewed in visits listing. PR: [#3347](https://github.com/Tangerine-Community/Tangerine/pull/3347)
- Fix results with cycle sequences that do not generate a CSV file. Issue: [#3249](https://github.com/Tangerine-Community/Tangerine/issues/3249) PR: [3345](https://github.com/Tangerine-Community/Tangerine/pull/3345)
- Enable grids to be hidden based on skip logic [#1391](https://github.com/Tangerine-Community/Tangerine/issues/1391)
- Add confirmation to consent form if 'No' selected before the form is closed [#3025](https://github.com/Tangerine-Community/Tangerine/issues/3025). Activate this feature using the new property: `confirm-no="true"`.
- Fix app config doNotOptimize logic PR: [#3358](https://github.com/Tangerine-Community/Tangerine/pull/3358)
- Those using the `doNotOptimize` flag **must** reverse the logic in the `appConfig.sh` file when updating to this version


__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.24.1
./start.sh v3.24.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.24.0
```

## v3.24.0

__New Features__

- App user can reduce the batch size as a workaround when experiencing 'out-of-memory' errors with Rewind Sync
  - On occasion Rewind Sync will fail to complete due to 'out-of-memory' issues. The Advanced Sync section of the Sync page now shows a checkbox that when checked will reduce the batch sizes used to perform the Rewind Sync. As noted in the UI, the Rewind Sync will take longer to process however in most cases it will be able to complete the process. The batch size reduction will be reverted once the Rewind Sync is complete or the user unchecks the box.
- System Admin can scan a QR code to download an APK or PWA release
  - When deploying Tangerine, it can be a long process to download and install the APK or PWA on multiple devices. To improve the deployment process, the Release tables now show a QR code that when scanned will download the release directly to a new device without the need to type in the URL.
- Improvements to Sync: In case of false positives on push, keep pushing until nothing is pushed
- Client Case Service API:
  - Case Event and Event Form (De)activation [3334](https://github.com/Tangerine-Community/Tangerine/pull/3334)
    - activateCaseEvent:  Marks a Case Event as 'active' and shows it in the Case Event list
    - deactivateCaseEvent: Marks a Case Event as 'inactive' and hides it in the Case Event list
    - activateEventForm:  Marks an Event Form as 'active' and shows it in the Event Form list
    - deactivateEventForm: Marks an Event Form as 'inactive' and hides it in the Event Form list
- Editor Case Service API:
  - Add useful APIs used in the client Case Service API to the editor Case Service API [3325](https://github.com/Tangerine-Community/Tangerine/pull/3325/files)
- Option to sync a case before viewing it [3237](https://github.com/Tangerine-Community/Tangerine/pull/3237)
- Support for showing photo and signatures in Issues

__Fixes__

- Fix after update messaging and async issues

__Translations__
- Include Vietnamese translations

__Deprecations__
- Comparison Sync has been removed from this release to reduce confusion reported by Tangerine users. The Rewind Sync functionality out-performs Comparison Sync and is recommended for use when needed on all deployments.

## v3.23.1

__Fixes__

- Fixed bug in sync on PWA's. Also, do note that video file upload using the new tangy-form input `<tangy-video-capture>` only works for APKs Issue: [#3338] https://github.com/Tangerine-Community/Tangerine/issues/3338
- Fixed tangy-form-editor to 7.14.2 to fix bug with input widget for tangy-keyboard-input (postfix field).

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.23.1
./start.sh v3.23.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.23.0
```

## v3.23.0

__New Features__

- Enabled video upload feature which uses the new tangy-form input `<tangy-video-capture>`. There is a new video file upload section in the sync feature for both sync-protocol 1 and 2. implementation details in this PR: [3327](https://github.com/Tangerine-Community/Tangerine/pull/3327/files). Issue: [#3212](https://github.com/Tangerine-Community/Tangerine/issues/3212) The new tangy-form input `<tangy-video-capture>` takes the following properties:
  - frontCamera: Boolean. Whether to use the front camera or the back camera. Default is `true`.
  - noVideoConstraints: Boolean. Whether to force use of front or back camera. If true, chooses the first available source.  Default is `true`.
  - codec: String. The codec to use. Default is 'video/webm;codecs=vp9,opus' - AKA webm vp9. It is possible the device may not support all of these codecs. Other potential codecs include `video/webm;codecs=vp8,opus` and `video/webm;codecs=h264,opus`.
  - videoWidth: Number. The width of the video. Default is `1280` and videoHeight: Number. The height of the video. Default is `720`.
- Bump tangy-form lib to 4.34.3, tangy-form-editor to 7.14.1. 

__Fixes__

- Add postfix property to tangy-keyboard-input. Also add highlight to value entered. Issue: [3321](https://github.com/Tangerine-Community/Tangerine/issues/3321)

## v3.22.4

__New Features__

- Feature: Tangerine CLI for dropping mysql tables and resetting mysql .ini files. PR: [#3281](https://github.com/Tangerine-Community/Tangerine/issues/3281)
  Usage: `docker exec tangerine module-cache-clear mysql`

__Fixes__

- Error when mysql module creates a table with duplicate participantId PR: [#3279](https://github.com/Tangerine-Community/Tangerine/pull/3280) 
- New languages - Bengali, Dari, Hindi, Pashto, Portuguese, Updated Russian, Swahili, Urdu [#3263](https://github.com/Tangerine-Community/Tangerine/pull/3263)
- Filter archived case events out of Schedule View [#3267](https://github.com/Tangerine-Community/Tangerine/pull/3267)
- Many fixes to Teach:
  - Add Current Date to Teach Subtest Report [#3273](https://github.com/Tangerine-Community/Tangerine/pull/3273)
  - Remove some appended Teach CSV columns [#3271](https://github.com/Tangerine-Community/Tangerine/pull/3271)
  - Fix student subtest report failing by transforming data only for related curriculum [#3272](https://github.com/Tangerine-Community/Tangerine/pull/3272)
  - Student subtask report is failing with error [#3270](https://github.com/Tangerine-Community/Tangerine/issues/3270)
  - CSV file contains tangy-input metadata and displaces all inputs [#3227](https://github.com/Tangerine-Community/Tangerine/issues/3227)
  - Fix summary upload [#3265](https://github.com/Tangerine-Community/Tangerine/pull/3265)
  - Records should be one doc per Student per Curriculum per Class. Not per Student per Curriculum per Class per Item. [#3264](https://github.com/Tangerine-Community/Tangerine/pull/3264)
  - Provide Bengali number translation in Student Grouping Report [#3255](https://github.com/Tangerine-Community/Tangerine/pull/3255)
  - Bengali numbers are not being replaced in Class Grouping report [#3228](https://github.com/Tangerine-Community/Tangerine/issues/3228)


__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.22.4
./start.sh v3.22.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.22.3
```


## v3.22.3

__Fixes__

- Fix all Tangy Templates are missing when reviewing completed form responses.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.22.3
./start.sh v3.22.3
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.22.2
```

## v3.22.2

__Fixes__

- Download All button on Spreadsheet Request info page does not download [#3232](https://github.com/Tangerine-Community/Tangerine/issues/3232)
- Spreadsheet Requests page does not load for new groups [#3233](https://github.com/Tangerine-Community/Tangerine/issues/3233)
- Fix use of window.eventFormRedirect [#3211](https://github.com/Tangerine-Community/Tangerine/pull/3211)
- Spreadsheet Request will fail to generate Download All zip if one form has specific characters in the title [#3217](https://github.com/Tangerine-Community/Tangerine/issues/3217)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.22.2
./start.sh v3.22.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.22.1
```

## v3.22.1

__Fixes__

- Fix: Tangy Template elements all say "false" if using environment variables like caseService and T [#3203](https://github.com/Tangerine-Community/Tangerine/issues/3203)
- Make issue diffs less crash prone [#3200](https://github.com/Tangerine-Community/Tangerine/pull/3200)
- Fix: Case fails to open after selecting Case in search behind a "load more" button [#3194](https://github.com/Tangerine-Community/Tangerine/issues/3194)
- Fix: Unable to scroll to last item in search list if there is not more button [#3195](https://github.com/Tangerine-Community/Tangerine/issues/3195)
- Fix: After typing a search, "load more" button appears with no search results for a few seconds [#3196](https://github.com/Tangerine-Community/Tangerine/issues/3196)
- On a Spreadsheet Request page, style the download all button's icon as white.
- Unify and fix the exclude pii label on spreadsheet requests.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server. 
docker logs --since=60m tangerine
# Fetch the updates.
git fetch origin
git checkout v3.22.1
./start.sh v3.22.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.22.0
```

## v3.22.0

__Fixes__

- Device User should not be able to register Device Account without username [#3162](https://github.com/Tangerine-Community/Tangerine/issues/3162)
- CSV Datasets are not filtering by month and year when a 'Month' and 'Year' is selected [#3181](https://github.com/Tangerine-Community/Tangerine/issues/3181)
- Make Loc and t available on Editor's window object for consistency with Client environment [#3161](https://github.com/Tangerine-Community/Tangerine/pull/3161)
- Fix messaging during data optimization and reduce number of view optimized that are never used [#3165](https://github.com/Tangerine-Community/Tangerine/pull/3165)
- Prevent menu items from jumping around on Deploy page [#3169](https://github.com/Tangerine-Community/Tangerine/pull/3169)
- Fix bug causing document updates to get skipped over in sync after a Comparison Sync [#3179](https://github.com/Tangerine-Community/Tangerine/pull/3179)

__Deprecate single csv download in favor of Spreadsheet Requests__

See [screenshots here](https://github.com/Tangerine-Community/Tangerine/pull/3182).

- Change terminology referring to "CSV" to more commonly recognized "Spreadsheet" term.
- "CSV Datasets" term changed to "Spreadsheet Requests".
- Fix "CSV Datasets are not filtering by month and year when a 'Month' and 'Year' is selected #3181"
- Request Spreadsheets page: Submit button now hovers and is sticky to bottom of page; "*" in Month/Year selection clarified as "All months"/"All years"; "Description" no longer required and given own line for better formatting; other formatting cleanup.
- Data page: Removed deprecated CSV Download button; updated language; added "Request Spreadsheets" button for quick access to making a request for spreadsheets.
- Spreadsheet Request Info page: Now dynamically updates as Spreadsheets are rendered with row counts and status; removed unnecessary filename to download all, instead it's a "download all" button; new types of status including "File removed", "Stopped", "Available", and "In progress"; Month and Year values of "*" now clarified as "All months" and "All years"; loading screen improvements; title of page now the date the spreadsheets were requested on.
- Spreadsheet Requests page: Updated language; fixed total Spreadsheet Requests calculation in pagination; if status of Spreadsheet Request is "Available" the status shows in green; if the status of the Spreadsheet Request is "In progress" a spinner is shown where the Download button will be; labels of "More Info" and "Download" added to corresponding buttons; loading overlay now shown on initial load and when changing pages.
- Spreadsheet Templates page: Updated terminology from CSV Templates to Spreadsheet Templates.

__New Features__

- Show recent activity as default search results [#3171](https://github.com/Tangerine-Community/Tangerine/pull/3171)
- Make a cached version of the Device information available to form logic on T.device.device [#3183](https://github.com/Tangerine-Community/Tangerine/pull/3183)
- Group Administrator configures Device Account password policy [#3172](https://github.com/Tangerine-Community/Tangerine/pull/3172)
- On search UI: limit initial results to 10 for fast load, add a "Load More" button for pagination, and style improvements [#3164](https://github.com/Tangerine-Community/Tangerine/pull/3164)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.22.0
./start.sh v3.22.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.21.0
```

## v3.21.0

__Developers:Good to Know__

- The master branch has been moved to the main branch. No development will happen on the master branch, which has been deleted. Also, please note the updates to the [Release Workflow](https://github.com/Tangerine-Community/Tangerine/blob/main/CONTRIBUTING.md#release-workflow)

__Fixes__

- Prevent unnecessary CaseService saves by comparing hashes [#3155](https://github.com/Tangerine-Community/Tangerine/pull/3155)
- Prevent loss of case changes when leaving incomplete form by always saving the case [#3156](https://github.com/Tangerine-Community/Tangerine/pull/3156)
- Prevent on-submit of a form running in one Case from being able to run in another case by navigating quickly to another Case. We inject `T` and `case` (caseService) variables into Tangy Form (formPlayer) from EventFormComponent. This will add `instanceFrom:  'EventFormComponent'` to the caseService (and also assigns `['instanceFrom'] = 'EventComponent'` in EventComponent). Note that if you have any use of `window.T` or `window.caseService`, you will need to make them `T` and `caseService` to take advantage of this fix. Commit: [716bc5e9](https://github.com/Tangerine-Community/Tangerine/commit/716bc5e90ec6fba59cbe55eb2bcf5ae244cf5fa8)
- Bump tangy-form to v4.29.1 and tangy-form-editor to v7.10.2 Commit: [a3f785310](https://github.com/Tangerine-Community/Tangerine/pull/3159/commits/a3f7853105882a7d0960c64f11816c6fea7b2163)

__New Features__

- Add support for running an SSL frontend. Issue: [#3147](https://github.com/Tangerine-Community/Tangerine/issues/3147)
- Make CORS settings configurable by T_CORS_ALLOWED_ORIGINS Commit: [1f448f7e](https://github.com/Tangerine-Community/Tangerine/pull/3159/commits/1f448f7efe8d55daeb6f63fa94cb29faaa0583c6)
- Add ability to generate CSV datasets for all groups and all forms. This feature provides the new generate-csv-datasets command and csvDataSets route. [#3149](https://github.com/Tangerine-Community/Tangerine/pull/3149)
- Add support for Tangy Form's useShrinker flag, implemented as AppConfig.saveLessFormData. This is an experimental mode in Tangy Form that only captures the properties of inputs that have changed from their original state in the form. This should lead to smaller formResponses and quicker sync data transfers. Commit: [35a05c2b](https://github.com/Tangerine-Community/Tangerine/commit/35a05c2b183b3df48e90073611d2631fac6eb8bd), Tangy-form pull: Add support for shrinking form responses [#209](https://github.com/Tangerine-Community/tangy-form/pull/209)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.21.0
./start.sh v3.21.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.20.4
```

## v3.20.4

__Fixes__

- Fixes resuming an unfinished Event Form. Commit [bf97492](https://github.com/Tangerine-Community/Tangerine/pull/3154/commits/bf9749247d4d0e8b7500bbd64433f6b5f9514426)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.20.4
./start.sh v3.20.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.20.3
```

## v3.20.3

__Fixes__

- Editing Timed Grids on Forms: Capture at item and Duration are compared as strings leading to unexpected validation scenarios [#3130](https://github.com/Tangerine-Community/Tangerine/issues/3130)
- Fix CORs usage in Tangerine APIs when outside applications are using credentials.  [#3132](https://github.com/Tangerine-Community/Tangerine/pull/3132)
- When Tangerine creates CouchDB users for Sync, DB Administration, and Reporting, restrict that users access to the databases for the group they are assigned. This is a tightening of security to support use cases where users of groups on the same server should be restricted from accessing other groups data on the same server when Sync Protocol 2 and Database Administrator features are being used. [#3118](https://github.com/Tangerine-Community/Tangerine/pull/3118)
- Data Manager views in CSV which cycle sequence was used in each form response [#3128](https://github.com/Tangerine-Community/Tangerine/pull/3128).
- Fix access denied message when using Tangerine APIs [#3133](https://github.com/Tangerine-Community/Tangerine/pull/3133)
- Make status translateable on Tangerine Teach Task Report. [#3089](https://github.com/Tangerine-Community/Tangerine/issues/3089)
- When editing Timed Grids on Forms, "Capture at Time" and "Duration" are compared as strings leading to unexpected validation scenarios. [#3130](https://github.com/Tangerine-Community/Tangerine/issues/3130)
- Fix database export when using Sync Protocol 1 by using the correct database names [#3120](https://github.com/Tangerine-Community/Tangerine/issues/3120)


__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.20.3
./start.sh v3.20.3
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.20.2
```


## v3.20.2

__Fixes__

- Improve listing of items in the Data menu. Issue: [#3125](https://github.com/Tangerine-Community/Tangerine/issues/3125)
- Fix issue where Group User on server with permission to access database would not have access. Commit: [a10162d9](https://github.com/Tangerine-Community/Tangerine/commit/a10162d92642cf83ae43aa3ad96033691e5b0a76)
- Add Amharic translation.
- Fix issue when backup has never run, the Clean backups command in Maintenance on client fails, and the process alert 
  does not go away. This PR also copies over a fix for clearing all progress messages from Editor. PR: [#3098](https://github.com/Tangerine-Community/Tangerine/pull/3098)
- Fix bad url for Print Content feature in Editor/Author. PR: [#3099](https://github.com/Tangerine-Community/Tangerine/pull/3099)
- Clicking on unavailable form in Case should not open it. Issue: [#3063](https://github.com/Tangerine-Community/Tangerine/issues/3063)
- The csv and mysql outputs must carry over the 'archived' property from the group db. PR: [#3104](https://github.com/Tangerine-Community/Tangerine/pull/3104)
- Bump tangy-form to v4.28.2 and tangy-form-editor to v7.9.5. Includes fix for tangy-input-groups change logic Issue: [#2728](https://github.com/Tangerine-Community/Tangerine/issues/2728)
- Users should enter dataset description when creating a dataset in Editor PR: [#3078](https://github.com/Tangerine-Community/Tangerine/pull/3078)
- Avoid crashes when properties on the markup are accessed before being available to the component [#3080](https://github.com/Tangerine-Community/Tangerine/pull/3080)
- Replace special chars with underscore in CSV output. PR: [#3003](https://github.com/Tangerine-Community/Tangerine/pull/3003/)
- Refresh global reference to T.case when using a case so most importantly the correct context is set PR: [#3108](https://github.com/Tangerine-Community/Tangerine/pull/3108)
- Link to download data set downloads a JSON file with headers and group config doc. Issue: [#3114](https://github.com/Tangerine-Community/Tangerine/issues/3114)
- CSV template creation fails. Issue: [#3115](https://github.com/Tangerine-Community/Tangerine/issues/3115)
- Restart couchdb container on failure. PR: [#3112](https://github.com/Tangerine-Community/Tangerine/pull/3112)
- APK and PWA Updates fail with User not logged in (every time) [#3111](https://github.com/Tangerine-Community/Tangerine/issues/3111)
- Fix error when looping through input values for data dictionary. PR: [#3124](https://github.com/Tangerine-Community/Tangerine/pull/3124)
- Add config to allow output of multiple participants in MySQL. Consult the PR for implementation details. If you wish to enable this feature, add `T_MYSQL_MULTI_PARTICIPANT_SCHEMA:true` to the config.sh script. PR: [#3110](https://github.com/Tangerine-Community/Tangerine/pull/3110/)

__Upgrade notice__

If your project was already using the Data Conflicts tools that were installed manually, you must remove those in order to 
prevent a conflict with the Database Conflicts tool that is now automatically installed in Tangerine -> Deploy -> Database 
Conflicts. Reset the group-uuid/editor directory with the content-sets/case-module/editor components or the content-sets/case-module-starter/editor/index.html file.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.20.2
./start.sh v3.20.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.20.1
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.20.1

__Fixes__

- Fix Form Editor removes manually added on-resubmit logic in tangy-form [#3017](https://github.com/Tangerine-Community/Tangerine/issues/3017)
- Support old PWAs that did not check for all permissions when installed in order to get permanent storage [#3084](https://github.com/Tangerine-Community/Tangerine/issues/3084)

__New Features__

- Add Maintenance page to client to enable app administration tasks (clear out old backups and fix permissions) and disk space statistics. [#3059](https://github.com/Tangerine-Community/Tangerine/pull/3059)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.20.1
./start.sh v3.20.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.20.0
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.20.0

__Fixes__

- Improve rendering of Device listing. PR: [#2924](https://github.com/Tangerine-Community/Tangerine/issues/2924) *Note* that you must run the update or else the Device view will fail.
- Converted print form view as a single table [#2927](https://github.com/Tangerine-Community/Tangerine/pull/2927)
- Improvements to restoring a database from a backup PR: [#2938](https://github.com/Tangerine-Community/Tangerine/pull/2938)
- On server group's security page, fix link to adding roles and show loading screen when saving role.
- Data outputs for CSV's now include the 'archived' property. [#2988](https://github.com/Tangerine-Community/Tangerine/pull/2988)
- This one goes out to the coders: Prevent CaseService singleton injection into Case related components [#2948](https://github.com/Tangerine-Community/Tangerine/pull/2948). This is an important change in how cases are handled - they are no longer singletons. 
  If you are developing scripts for a form and there are problems accessing T.case, see the comments in #2948 for a solution.

__New Features__

- New CSVs related to Cases now available for Case Participants, Case Events, and Case Event Forms. https://github.com/Tangerine-Community/Tangerine/pull/2908
- Online Survey user is warned if they are using an unsupported web browser (Internet Explorer). https://github.com/Tangerine-Community/Tangerine/pull/3001 
- Data Manager generates CSV with specific columns using CSV Templates.
- Data Manager restores Case Event stuck in Conflict Revision. Add the `can_restore_conflict_event` permission to the users' role(s) to enable. [#2949](https://github.com/Tangerine-Community/Tangerine/issues/2949)
- Enable Data Conflict Manager for groups. [2997](https://github.com/Tangerine-Community/Tangerine/pull/2997) This is based on the [couchdb-conflict-manager](https://github.com/ICTatRTI/couchdb-conflict-manager) web component.
- In Offline App, when submitting a form, opening a case, creating a case, etc., a new loading screen is shown. [#3000](https://github.com/Tangerine-Community/Tangerine/pull/3000)
- In Online Survey, new support for switching language without interrupting the survey. [#2643](https://github.com/Tangerine-Community/Tangerine/issues/2643)
- For PWA's, there is a new device permissions step in device setup to guarantee persistent storage [#3002](https://github.com/Tangerine-Community/Tangerine/pull/3002)
- The login screen may now have custom markup. [#2979](https://github.com/Tangerine-Community/Tangerine/pull/2979)
- Statistical files are now available in Stata .do format for corresponding forms [#2971](https://github.com/Tangerine-Community/Tangerine/pull/2971)
- The new `usePouchDbLastSequenceTracking` property in app-config.json and settings page enables the use of PouchDB's native last sequence tracking support when syncing. [#2999](https://github.com/Tangerine-Community/Tangerine/pull/2999)
- The new `encryptionPlugin:'CryptoPouch'` property in app-config.json enables testing of the CryptoPouch extension currently in development. [#2998](https://github.com/Tangerine-Community/Tangerine/pull/2998) Please note that this feature is not yet ready for deployment. There are now three different possible storage configurations for Tangerine:
  1. "encryptionPlugin":"CryptoPouch" - Configures the app to use CryptoPouch, which encrypts documents in the app's indexedb for storage.
  2. "turnOffAppLevelEncryption": true - Configures the app without encryption, using the app's indexedb for storage instead of sqlite/sqlCypher.
  3. "encryptionPlugin":"SqlCipher" - or without any additional configuration (SqlCipher is the default configuration.) - Configures the app to use SqlCipher, which encrypts documents in an external sqlLite database for storage.
- We have changed how we determine which storage engine is being used. In the past we exposed a window['turnOffAppLevelEncryption']
  global variable based on the same flag in app-config.json; however, now we are determining in app-init.ts which engine is running and exposing either `window['cryptoPouchRunning']` or `window['sqlCipherRunning']` to indicate which engine is running. It is important to note that even the app is configured with `encryptionPlugin:'CryptoPouch'` in app-config.json, the app may have been installed without that setting and is actually running sqlCypher. This is why it is important to observe if either `window['cryptoPouchRunning']` or `window['sqlCipherRunning']` is set. 

__Backports/Good to Know__

When we add new features or fix issues in patch releases of Tangerine, those code changes usually get added automatically to any new 
releases of Tangerine. To make sure users of new releases are aware of those changes, we will occasionally mention them in 
this section in case they have missed them in the Changelog for the corresponding earlier release. Please note that when you 
install or upgrade a new Tangerine release, please review the Changelog for any changes in minor or patch releases. 

- Server admin can configure regex-based password policy for Editor. Instructions in the PR: [#2858](https://github.com/Tangerine-Community/Tangerine/pull/2858) Issue: [#2844](https://github.com/Tangerine-Community/Tangerine/issues/2844)
- Show loading screen in more places that typically hang such as the Case loading screen, issue loading, issue commenting, and many other places when working with Issues on the sever. (demo: https://youtu.be/RkoUN41jqr4)
- Enhancements to support for archiving cases:
  - Added ability to search archived cases. Issue: [#2977](https://github.com/Tangerine-Community/Tangerine/issues/2977)
  *Important* : Run `docker exec -it tangerine /tangerine/server/src/upgrade/v3.19.3.js` to enable searching archived cases.
  - Added archive/unarchive Case functionality and permission for "can delete" [#2954](https://github.com/Tangerine-Community/Tangerine/pull/2954)
- Added backup and restore feature for Tangerine databases using device encryption. Increase the appConfig.json parameter `dbBackupSplitNumberFiles` (default: 200) to speed up the backup/restore process if your database is large. You may also change that parameter in the Export Backup user interface. Updated docs: [Restoring from a Backup](./docs/system-administrator/restore-from-backup.md) PR: [#2910](https://github.com/Tangerine-Community/Tangerine/pull/2910)
- Updates to tangy-form lib to 4.25.18 ([Changelog](https://github.com/Tangerine-Community/tangy-form/blob/master/CHANGELOG.md#v4280)), which provides:
  - Support for changing a page content's language and number system without reloading the page.
  - A fix for photo-capture so that it de-activates the camera when going to the next page or leaving a form. Also a new feature for configuring compression
  - Implemented a new 'before-submit' event to tangy-form in order to listen to events before the 'submit' event is dispatched.
  - A fix for User defined Cycle Sequences.
- *Important* If your site uses csvReplacementCharacters to support search and replace configuration for CSV output, which was released v3.18.2, you must change the configuration string. See issue [#2804](https://github.com/Tangerine-Community/Tangerine/issues/2804) for information about the new schema.
- Feature: Editor User downloads CSVs for multiple forms as a set Issue: [#2768](https://github.com/Tangerine-Community/Tangerine/issues/2768)  PR:[#2777](https://github.com/Tangerine-Community/Tangerine/pull/2777)
- Feature: Remove configurable characters from CSV output [#2787](https://github.com/Tangerine-Community/Tangerine/issues/2787).

__Server upgrade instructions__

Important upgrade: Please note that you must run update below (v3.20.0.js) to install the new listDevices view. If you don't the Devices listing will fail.

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.20.0
./start.sh v3.20.0
# Run the update to install the new listDevices view.
docker exec -it tangerine /tangerine/server/src/upgrade/v3.20.0.js
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.19.1
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.19.3

__Fixes__

- Fix issue where loading screen would not close after submitting a proposal on an Issue.
- Fixes from v3.18.8 incorporated.
- Fixes to how role based permission rules are applied on the schedule view. 
- Fix CaseService.rebaseIssue from failing due to accessing eventForms incorrectly.

__New Features__

- Show loading screen in more places that typically hang such as the Case loading screen, issue loading, issue commenting, and many other places when working with Issues on the sever. (demo: https://youtu.be/RkoUN41jqr4)
- Material design applied to loading indicator on the server. 
- New cancel button on loading indicator on the server. Will warn that this may cause data corruption and data loss. (demo: https://youtu.be/da9cxG5w8c0)
- Added ability to search archived cases. Issue: [#2977](https://github.com/Tangerine-Community/Tangerine/issues/2977)
  *Important* : Run `docker exec -it tangerine /tangerine/server/src/upgrade/v3.19.3.js` to enable searching archived cases.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.19.3
./start.sh v3.19.3
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.19.2
# Run the v3.19.3.js update to enable indexing of archived documents.
docker exec -it tangerine /tangerine/server/src/upgrade/v3.19.3.js
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.19.2

__Fixes__

- Added process indicator when archiving, un-archiving, or deleting a case. Issue: [#2974](https://github.com/Tangerine-Community/Tangerine/issues/2974)
- Add v3.19.2 update to recover if v3.19.0 search indexing failed

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.19.2
./start.sh v3.19.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.19.1
# Perform additional upgrades.
docker exec -it tangerine bash
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.19.1

__Fixes__

- Improved backup and restore file processing. Docs: [Restoring from a Backup](./docs/system-administrator/restore-from-backup.md) PR: [#2910](https://github.com/Tangerine-Community/Tangerine/pull/2910)
- Added archive/unarchive Case functionality and permission for "can delete" [#2954](https://github.com/Tangerine-Community/Tangerine/pull/2954)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.19.1
./start.sh v3.19.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.19.0
# Perform additional upgrades.
docker exec -it tangerine bash
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.19.0

__New Features__

1. __Data Manager requests and downloads CSVs for multiple forms as a set.__ When logged into the server and in a group, you will now find a "Download CSV Data Set" menu item under "Data". From there you can view all of the CSV Data Sets you have generated in the past, the status of wether or not they have finished generating, a link to download them, and other meta data. Click the "New Data Set" button and you will be able to select any number of forms to generate CSVs for, data for all time or a specific month, and wether or not to exclude PII. This is especially useful for generating CSVs that take longer to generate than the automatic logout built into the server. You may request a CSV Data Set, log out, and then log back in later to check in on the status and download it. A Server Administrator can also configure cron with a `generate-csv-data-set` command to generate a data set on a daily, weekly, or monthly basis, handy for situations where you want CSVs to automatically generate on the weekend and then download them on Monday. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2768) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2777)
2. __Data Manager archives a Case to remove it from reporting output and Devices.__ This adds an "archive" button on Cases that flags all related Form Responses as archived and removes them from CSV output and Search on Devices. This uses the new T.case.archive() API which adds an 'archived' flag for those docs and saves a minimal version of the doc with enough data to be indexed on the server. Search on client and server CSV output are modified to filter archived docs. When viewing cases in Editor, displays "Archived" when viewing an archived case. When client syncs, it deletes any docs with the 'archived' flag and sets deletedArchivedDocs In the replicationStatus log. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2843) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2776)
3. __Devices Manager reconfigures claimed Device sync settings and selects multiple Sync Locations for a Device.__ Details: To change a Device's sync settings currently requires a reinstall of the app on the Device and setting up all the accounts again. This PR will allow system admins to change the sync settings for a Device which then triggers on next sync a Rewind Push, database delete, then a first pull with the new sync settings. Subsequent syncs then use the new sync settings. This PR also refactors the Create and Edit forms for Devices on the server so that multiple sync locations can be added. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2867) (PR: [#2782](https://github.com/Tangerine-Community/Tangerine/pull/2782))
4. __Device Manager estimates how large an initial sync will be given selected sync settings.__ When setting up sync settings for a Device, it is useful to know how many documents will need to be downloaded given which forms are configured for syncing down and the locations assigned. There is now a "calculate down-sync size" button at the bottom of Device edit/creation forms that when pressed will tally up the documents needing to be down synced given the device sync settings. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2845) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2818)
5. __Devices Manager monitors for Devices close to filling up disk space.__ Devices now report how much free space they have to the server after a sync. This can be monitored on the `Deploy > Devices` list. When a Device reports having less than 1GB free storage, a warning is shown on the Devices list. (Ticket: [2779](https://github.com/Tangerine-Community/Tangerine/issues/2779)) (PR: [2795](https://github.com/Tangerine-Community/Tangerine/pull/2795))
6. __Server User views the version of Tangerine installed.__ Any user on the server can now view the version of Tangerine installed by going to Help menu in the left nav bar. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2846) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2794)
7. __Database Consumer accesses Tangerine MySQL databases via web browser.__ Users of Tangerine's MySQL database sometimes are not allowed to install tools such as MySQL Workbench on their work computers. This PR makes starting PHPmyAdmin (a mysql viewer) as a web service a configuration option in Tangerine so no one has to install software on their computer to access Tangerine MySQL. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2847) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2793)
8. __Data Collector creates Account on Device and associates with any User Profile in Group (ignoring Device assignment/sync settings).__  By default, when a Data Collector creates an Account on Device, they can only associate with User Profiles that are assigned to the same location as the Device's Assigned Location. Add `"disableDeviceUserFilteringByAssignment":true` to the app-config.json for the group and this restriction will be removed. Tablets will also sync all User Profiles, ignoring the Device's configured Sync Location(s). (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2848) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2792)
9. __Form Developer writes code that can access Case's related Location metadata without writing asynchronous code.__ When working synchronously in forms, we don't currently have access to the related Location Node data without loading the Location List async and using T.case.case.location to search the hierarchy for the node we want. This PR loads all related Location Nodes into memory at T.case.location when the context of a Case is set. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2849) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2791)
10. __Server Administrator configures substitutions for CSV output.__ This feature allows a Server Administrator to update the group's configuration in the app database to contains Regex string replacements for CSV output. This can be handy in situations where Data Analysts are having trouble parsing CSV data that contains line breaks and commas. An example configuration to remove line breaks and commas from data would be `"csvReplacementCharacters": [{"search": ",", "replace": "|"}, {"search": "\n", "replace": "___"}]`. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2787) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2788)
11. __Server Administrator configures Tangerine to not auto-commit in groups' data directories to preserver manually managed git content repositories.__ When using git to manage group content in a git flow like manner, the automatic commit can result in unnintentional commits. System Administrators can now turn off this auto-commit by configuring Tangerine's `config.sh` with `T_AUTO_COMMIT="false"`. If set to true also include the frequency `T_AUTO_COMMIT_FREQUENCY="60000"`  (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2614) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2748)
12. __Data Collector proposes change to a Form on a Case.__ The issues feature that has been available on the server is now optionally also available on Devices by `"allowCreationOfIssues": true` to `client/app-config.json` for the group you want this enabled. Most of the features of Issues you are familiar with from the server are there, except for merging proposals which is not allowed. Issues from Devices are uploaded to the server where proposals can be merged by a Data Manager. We also streamlined the Issue creation and proposal process by skipping the page to fill out an issue title/description, and then forward them directly to creating a proposal. To aid in issue titles/descriptions that make sense, Content Developers can now add `templateIssueTitle` and `templateIssueDescription` to Case Definition files.  (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2850) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2330) ([Demo Video](https://youtu.be/xWXKubQNLog))
13. __Data Manager updates Issue Title and Issue Description__ Data Managers will now find a metadata tab on an Issue where they can update the Title, Description, and new "Send to" settings. (Issue: https://github.com/Tangerine-Community/Tangerine/issues/2851) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2330)
14. __Data Manager sends an Issue to all Devices in Sync Area or specific Device__ When create/configuring an Issue, Data Managers now have the option to send an Issue to a specific location in a Sync Area, or send it to a specific Device by Device ID. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2854) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2330)
15. __Forms Developer defines custom logic for Device's search of Cases and Forms__ In some cases there are situations where the standard variables for searching do not cover all things we want searched, or there is a compound field we want to be searched. Adding a client/custom-search.js file allows the Forms Developer to hook into the map function used to generate the search index. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2852) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2740)
16. __Data Manager views list of Issues related to Case__ When viewing a Case on the server, the first screen when opened will now show a list of related Issues. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2723) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2573)
17. __Form Developer uses API to override Device User based access to Event Forms on a per Case Event basis__ Currently we can configure in a Case Definition the operation permissions on all instances of an Event Form. This change allows a Form Developer to write logic that would control those permissions on a per Event Form basis by setting the same `permissions` property on the Event Form itself. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2624) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2660)
18. __Form Developer configures Devices to skip optimization of database views not in use on Device.__ Some projects relying heavily on a custom app will find they do not use all of the standard Tangerine database views, thus they can be skipped during the data optimization phase after a sync. In `app-config.json`, you can add a new `doNotOptimize` property with a value as an array of views to skip. To discover what views your app is indexing, see the console logs from a device during the optimization phase. You may discover some views you can add to `doNotOptimize` to speed up that optmization process. (Commit: https://github.com/Tangerine-Community/Tangerine/commit/4b8864470c1cad98e43152dd6bb3c91ee3e576a6)
19. __System Administrator batch imports all forms from a Tangerine v2 group into a Tangerine v3 group__ Tangerine v3 now has a script that will import all v2 group forms into a v3 group without having to do each form individually. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2857) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2584)

__Fixes__

1. __Issue created programatically in on-submit says we must rebase but no button to rebase #2785__ Cases that have used the `T.case.createIssue()` API in forms to create Issues on the current form have recently found the resulting issues are broken. This is due to a change in when the Form Response is associated with the case (later than when T.case.createIssue() is called in a form's on-submit). To remedy this, we've added a new `T.case.queueIssueForCreation("Some label", "Some comment")` API. __If you are using T.case.createIssue(), immediately upgrade and replace its usage with T.case.queueIssueForCreation()__. (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2785) (Example: https://github.com/Tangerine-Community/Tangerine/blob/next/content-sets/case-module/client/test-issues-created-programatically-on-client/form.html#L5)
2. __Using a simpler reverse sort for device status__ (PR: https://github.com/Tangerine-Community/Tangerine/pull/2775)
3. __Increase likelihood that migration of data to mysql will recover where it left off if server restarts.__ (PR: https://github.com/Tangerine-Community/Tangerine/pull/2773)
4. __From Case Definitions, the `onCaseOpen` and `onCaseClose` now also run in the server context.__ (PR: https://github.com/Tangerine-Community/Tangerine/pull/2696)
5. __"openEvent is not defined" when accessing a case in Editor__ (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2800)
6. __Synclog date/time header is incorrect and sort is broken__ (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2762)
7. __Synchronization UX Improvements - remove error state after retries when retry is successful__ (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2808) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2826)
8. __Fix missing 'form_' from id for v2 import__ (Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2856) (PR: https://github.com/Tangerine-Community/Tangerine/pull/2726)
9. __Minor tweak to tangerine-preview README__ (PR: https://github.com/Tangerine-Community/Tangerine/pull/2735)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.19.0
./start.sh v3.19.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.18.3
# Perform additional upgrades.
docker exec -it tangerine bash
push-all-groups-views
update-down-sync-doc-count-by-location-id-index '*'
# This will index all database views in all groups. It may take many hours if 
# the project has a lot of data.
wedge pre-warm-views --target $T_COUCHDB_ENDPOINT
```

## v3.18.10

__Fixes__

- Backport: Make status translateable on Tangerine Teach Task Report. [#3089](https://github.com/Tangerine-Community/Tangerine/issues/3089)
- Backport: When editing Timed Grids on Forms, "Capture at Time" and "Duration" are compared as strings leading to unexpected validation scenarios. [#3130](https://github.com/Tangerine-Community/Tangerine/issues/3130)


## v3.18.9

__Fixes__

- Backport: Restrict access to events by permissions when query by date on schedule view.
- Fix issue where logging in as a different user shows the previously logged in users data (Multiuser/Tablet sharing https://github.com/Tangerine-Community/Tangerine/issues/2060)
- Add additional translateables to Tangerine Teach components (Translatable feedback status text: https://github.com/Tangerine-Community/Tangerine/issues/2693) (Missing translatable strings: https://github.com/Tangerine-Community/Tangerine/issues/2987)
- Allow class title to be anywhere on form [#2994](https://github.com/Tangerine-Community/Tangerine/pull/2994)

## v3.18.8
- Add support for skipping indexes in form's cycle sequences.
- Fix radio button scoring in Teach by only adding the final value of max to the totalMax variable. https://github.com/Tangerine-Community/Tangerine/issues/2947
- On Tangerine Teach reports, fix calculating of "percentile", AKA percent correct grouping. https://github.com/Tangerine-Community/Tangerine/issues/2941

## v3.18.7

__Fixes__

- Back-ported some fixes to the backup and restore feature from the v3.19.1 branch.
- Fixed issue with Teach where third subtask would not open correctly.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.18.7
./start.sh v3.18.7
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.18.6
```


## v3.18.6

__Updates__

- Updated tangy-form lib from 4.25.11 to 4.25.14 ([Changelog](https://github.com/Tangerine-Community/tangy-form/blob/master/CHANGELOG.md#v42514)), which provides:
  - A fix for photo-capture so that it de-activates the camera when going to the next page or leaving a form. 
  - Implemented a new 'before-submit' event to tangy-form in order to listen to events before the 'submit' event is dispatched.
  - A fix for User defined Cycle Sequences.

__Fixes__

- Remove incorrect exception classes for changes processing #2883 PR: [#2883](https://github.com/Tangerine-Community/Tangerine/pull/2883) Issue: [#2882](https://github.com/Tangerine-Community/Tangerine/issues/2882)
- Added backup and restore feature for Tangerine databases using device encryption. Increase the appConfig.json parameter `dbBackupSplitNumberFiles` (default: 200) to speed up the backup/restore process if your database is large. You may also change that parameter in the Export Backup user interface. Updated docs: [Restoring from a Backup](./docs/system-administrator/restore-from-backup.md) PR: [#2910](https://github.com/Tangerine-Community/Tangerine/pull/2910)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.18.6
./start.sh v3.18.6
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.18.5
```

## v3.18.5

__Fixes__

- Server admin can configure regex-based password policy for Editor. Instructions in the PR: [#2858](https://github.com/Tangerine-Community/Tangerine/pull/2858) Issue: [#2844](https://github.com/Tangerine-Community/Tangerine/issues/2844)

## v3.18.4

__Fixes__

- Backported a fix from the v3.19.0 branch for "Save the lastSequence number after each change is processed in the tangerine-mysql connector" Issue [#2772](https://github.com/Tangerine-Community/Tangerine/issues/2772)
- Address crashes when importing data using the mysql module [#2820](https://github.com/Tangerine-Community/Tangerine/issues/2820)

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.18.4
./start.sh v3.18.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.18.3
```

## v3.18.3

__Fixes__

- *Important* If your site uses csvReplacementCharacters to support search and replace configuration for CSV output, which was released v3.18.2, you must change the configuration string. See issue [#2804](https://github.com/Tangerine-Community/Tangerine/issues/2804) for information about the new schema.
- Backported a fix from the v3.19.0 branch for "Issue created programmatically in on-submit says we must rebase but no button to rebase #2785"
  - Description: Cases that have used the `T.case.createIssue()` API in forms to create Issues on the current form have recently found the resulting issues are broken. This is due to a change in when the Form Response is associated with the case (later than when T.case.createIssue() is called in a form's on-submit). To remedy this, we've added a new `T.case.queueIssueForCreation("Some label", "Some comment")` API. __If you are using T.case.createIssue(), immediately upgrade and replace its usage with T.case.queueIssueForCreation()__.
  - Ticket: https://github.com/Tangerine-Community/Tangerine/issues/2785
  - Example: https://github.com/Tangerine-Community/Tangerine/blob/next/content-sets/case-module/client/test-issues-created-programatically-on-client/form.html#L5

## v3.18.2
- Feature: Editor User downloads CSVs for multiple forms as a set Issue: [#2768](https://github.com/Tangerine-Community/Tangerine/issues/2768)  PR:[#2777](https://github.com/Tangerine-Community/Tangerine/pull/2777)
- Feature: Remove configurable characters from CSV output [#2787](https://github.com/Tangerine-Community/Tangerine/issues/2787).
- Documentation updates for backup/restore and fixes to image paths
- Fix default user profile so it doesn't assume use of roles or location
- Disabled "Print form backup" in Editor
- Improvements to display of "Print metadata" in Editor
- Update and fix for Cycle Sequences to enable numbering of sequences starting from 1. PR's: [#231](https://github.com/Tangerine-Community/tangy-form-editor/pull/231), [#269](https://github.com/Tangerine-Community/tangy-form/pull/269)
- Bump tangy-form to 4.25.11 and tangy-form-editor to 7.8.8.

## v3.18.1
- Fix backup when using os encryption and sync protocol 2 and cordova. (PR: [#2767](https://github.com/Tangerine-Community/Tangerine/pull/2767))
- Fix creating of new Device Users when using Sync Protocol 2. (PR: [#2769](https://github.com/Tangerine-Community/Tangerine/pull/2769))
- Fix default user profile form for Sync Protocol 1 users. We should not assume they are using roles or location.

## v3.18.0

### New Features
- Enable configurable image capture in client [#2695](https://github.com/Tangerine-Community/Tangerine/issues/2695) 
  - Makes image capture work with a max size attribute - PR: [#218](https://github.com/Tangerine-Community/tangy-form/pull/218)
  - Add photo capture widget [#203](https://github.com/Tangerine-Community/tangy-form-editor/pull/203)
- Serve base64 image data as image files [#2706](https://github.com/Tangerine-Community/Tangerine/issues/2706) PR: [#2725](https://github.com/Tangerine-Community/Tangerine/pull/2725)
- Add Cycle sequences [1603](https://github.com/Tangerine-Community/Tangerine/issues/1603)
- Sort by lastModified in the client case search [#2692](https://github.com/Tangerine-Community/Tangerine/pull/2692)
- Enable assigning multiple roles in forCaseRole in the eventFormDefinition [#2694](https://github.com/Tangerine-Community/Tangerine/pull/2694/)
- Enable defining custom functions or valid JavaScript expressions that will be called when an event is opened and when an event is closed. On open and close events for case and case-events: [#2696](https://github.com/Tangerine-Community/Tangerine/pull/2696/files)
- Teach-specific strings in Russian for default content-set [#2676](https://github.com/Tangerine-Community/Tangerine/pull/2676)
- Uploads status such as app version when updating the app [#2756](https://github.com/Tangerine-Community/Tangerine/issues/2756)

### Bugfixes
- Initialize `git` in content repository before running `git` commands [#2667](https://github.com/Tangerine-Community/Tangerine/pull/2667)
- Only show the links to historical releases when T_ARCHIVE_PWAS_TO_DISK and T_ARCHIVE_APKS_TO_DISK in the config.sh are set to true [#2608](https://github.com/Tangerine-Community/Tangerine/issues/2608)
- Fix form breaking when form name has single quote [#2489](https://github.com/Tangerine-Community/Tangerine/issues/2489)
- Add print options to archived forms [#1987](https://github.com/Tangerine-Community/Tangerine/issues/1987)
- Fix Grid having negative values [#2294](https://github.com/Tangerine-Community/Tangerine/issues/2294)
- Fix to allow for running on m1 Macs #2631 [#2631](https://github.com/Tangerine-Community/Tangerine/pull/2631) Thanks @fmoko and @evansdianga!
- For projects using the Case Reporting screen but don't have anything in reports.js but do have markup in reports.html, avoid crash due to empty file [#2657](https://github.com/Tangerine-Community/Tangerine/issues/2657)
- V2 import script fixes [#2675](https://github.com/Tangerine-Community/Tangerine/pull/2675)
- Allow HTML markup in option labels [2453](https://github.com/Tangerine-Community/Tangerine/issues/2453)
- Reset grid values when grid is restarted [#](https://github.com/Tangerine-Community/Tangerine/issues/2559)
- Mark last attempted automatically when grid is auto-stopped [#2467](https://github.com/Tangerine-Community/Tangerine/issues/2467)

### New Documentation
- [Deleting Records](./docs/developer/deletion-strategy.md)
- [Bullet points for Tangerine Development](./docs/developer/development-bullet-points.md)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.


```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.18.0
./start.sh v3.18.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.11
```

## v3.17.12

- Feature: Remove configurable characters from CSV output [#2787](https://github.com/Tangerine-Community/Tangerine/issues/2787).

This release also has bugfixes specific to the Class module, which now uses updated API's for form rendering. 

- Feature for Class/Teach: Archive or enable a class. Issue: [#2580](https://github.com/Tangerine-Community/Tangerine/issues/2580)
- Bugfix for Class/Teach: Teach loses data and blocks app if Class form is not submited [#2783](https://github.com/Tangerine-Community/Tangerine/issues/2783)
- Bugfix for Class/Teach: App should return user to previous Curriculum when resuming app. Issue: [#2648](https://github.com/Tangerine-Community/Tangerine/issues/2648)
- Refactor Class to handle changes in tangy-form; Bug in CSV rendering for Tangerine Teach. Issue: [#2635](https://github.com/Tangerine-Community/Tangerine/issues/2635)

## v3.17.11
- Added support for custom update scripts for each group. Add either a before-custom-updates.js or after-custom-updates.js to the root of your content depending on when you wish the script to run. Script needs to return a Promise. See Issue [2741](https://github.com/Tangerine-Community/Tangerine/issues/2741) for script example. PR: [#2742](https://github.com/Tangerine-Community/Tangerine/pull/2742)
- Add support for filtering PII variables on Case Participant data and Event Form data in Synapse caches. List the variable names in your group's content folder `reporting-config.json`. For example: `{ "pii": ["foo_variable"] }`. This config was previously stored in the groups database.
- Fixed bug that prevented rewind sync from working.
  
  __Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.11
./start.sh v3.17.11
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.10
```

## v3.17.10
- Skip optimizing sync-queue, sync-conflicts, and tangy-form views after Sync Protocol 2 sync completes.
- Using `T.case.load()` in a form? This release fixes a bug where EventForm.formResponseId would be not set when submitting forms in cases where a form has loaded a different case and then the save case back again thus detaching the memory reference being previously set.
- Remove trailing whitespace from variables for mysql outputs to avoid illegal column names.
- Add response-variable-value API with support for returning jpeg and png base64 values as files.
- Refactor TANGY-SIGNATURE and TANGY-PHOTO-CAPTURE output in CSVs to be URLs of the image files.
- Creates work-around for deployments that are unable to use custom-scripts. [Issue #2711](https://github.com/Tangerine-Community/Tangerine/issues/2711) [PR #2712](https://github.com/Tangerine-Community/Tangerine/pull/2712) 

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.10
./start.sh v3.17.10
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.9
```

## v3.17.9

### New Features and Buffixes
- Prevent failed calls to `T.case.save()` in forms by avoiding any saves to a case when a form is active. [PR](https://github.com/Tangerine-Community/Tangerine/pull/2704/), [Issue](https://github.com/Tangerine-Community/Tangerine/issues/2700)
- Enable assigning multiple roles in forCaseRole in the eventDefinition [#2694](https://github.com/Tangerine-Community/Tangerine/pull/2694/) - Cherry-picked commit [3e4938a0a80c57](https://github.com/Tangerine-Community/Tangerine/pull/2694/commits/3e4938a0a80c57c66aa8f4b0eda32b84c85ebe99) only.
- Enable defining custom functions or valid JavaScript expressions that will be called when an event is opened and when an event is closed. On open and close events for case and case-events: [#2702](https://github.com/Tangerine-Community/Tangerine/pull/2702)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.9
./start.sh v3.17.9
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.8
```

## v3.17.8
- Fix use of initial batch size [#2685](https://github.com/Tangerine-Community/Tangerine/pull/2685)
- Created `generate-form-json` script that generates the form json for a group from its form.html file. Usage:
  `docker exec tangerine generate-form-json group-uuid`
  The script loops through a group's forms.json and creates a form.json file in each form directory, next to its forms.html.
  Before using this script, run `npm install`. Issue: [#2686](https://github.com/Tangerine-Community/Tangerine/issues/2686)
- The synapse module now uses the json from `generate-form-json` to exclude PII. Also, the synapse module takes substitution and pii fields to accommodate schema changes and pii fields not identified in forms. PR: [#2697](https://github.com/Tangerine-Community/Tangerine/pull/2697/) 
  
   Place these properties in the groups Couchdb:
  
```json

  "substitutions": {
    "mnh_screening_and_enrollment_v2": "mnh01_screening_and_enrollment"
  },
  "pii": [
    "firstname",
    "middlename",
    "surname",
    "mother_dob"
  ]
  

```
  
__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.8
./start.sh v3.17.8
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.7
```


## v3.17.7
- fix CSV generation issue: [#2681](https://github.com/Tangerine-Community/Tangerine/issues/2681)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.7
./start.sh v3.17.7
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.6
```


## v3.17.6
- fix issue w/ empty replicationStatus?.userAgent
- Switched from just-snake-case to @queso/snake-case - better Typescript compatability.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.6
./start.sh v3.17.6
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.5
```

## v3.17.5
- Bumps tangy-form to 4.23.3, editor to 4.23.3. Issue: [2620](https://github.com/Tangerine-Community/Tangerine/issues/2620)
- Update date carousel to 5.2.1 with fix for clicking the today button. PR: [#2677](https://github.com/Tangerine-Community/Tangerine/pull/2677)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.5
./start.sh v3.17.5
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.4
```

## v3.17.4
- Enables support for reducing the number of documents processed in the changed feed when syncing using the 'changes_batch_size' property in app-config.json. This new setting will help sites that experience crashes when syncing or indexing documents. Using this setting *will* slow sync times. Default is 50. During recent tests, the following settings have been successful in syncing a location with over 12,700 docs that was experiencing crashes:
  - "batchSize": 50
  - "writeBatchSize": 50
  - "changes_batch_size": 20
  
  Please do note that these particular settings do make sync very slow - especially for initial device sync. 
- Removed selector from push sync - was causing a crash on large databases. Using a filter instead in the push syncOptions 
  to exclude '_design' docs from being pushed from the client.
- Adds "Encryption Level" column to the Devices Listing, which shows if the device is running 'OS' encryption or 'in-app' encryption.
  - 'OS' encryption: Encryption provided by the device operating system; typically this is File-based (Android 10) or Full-disk encryption (Android 5 - 9).
  - 'in-app' encryption: Database is encrypted by Tangerine.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.4
./start.sh v3.17.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.3
```

## v3.17.3
- Automatically retry after failed sync. (https://github.com/Tangerine-Community/Tangerine/pull/2663)
- Do not associate form response with Event Form if only opened and no data entered.
- Fix issue causing Android Tablets using OS level encryption to spontaneously start using in-app encryption.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.3
./start.sh v3.17.3
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.2
```

## v3.17.2
- Add support for depending on Android Disk encryption as opposed to App Level encryption. Set `turnOffAppLevelEncryption` to `true` in `client/app-config.json`. Note that enabling this will not turn off App Level encryption for devices already installed, only new installations.
- Fix race condition data conflict on EventFormComponent that is triggered when opening and submitting a form quickly. Prevent data entry until Case is loaded to avoid conflicting Case save of a fast submit. 
- Fix bug causing Device ID to not show up on About page on Devices.
- When syncing, push before pull to avoid having to analyze changes pulled down for push.
- Fix download links for archived APKs on Live channel.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.17.2
./start.sh v3.17.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.1
```

## v3.17.1
- Add support for Form Versions when it hasn't been used before by defaulting the first entry in formVersions when a form version isn't defined on a Form Response.
- Fix issue causing Device Admin user log in to fail.
- Restore missing `sectionDisable` function in skip logic for forms.

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders.
docker start couchdb
docker start tangerine
# Fetch the updates.
git fetch origin
git checkout v3.17.1
./start.sh v3.17.1
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.17.0
```

## v3.17.0

__New Features and Fixes__

- Device User Role access to Case Events and Event Forms [#2598](https://github.com/Tangerine-Community/Tangerine/pull/2598)
  - [Getting started with using Device User Roles](https://youtu.be/ntL-i8MVpew)
  - [Demo: Device User role based access to Event Forms](https://youtu.be/T0GfYHw6t6k)
  - [Demo: Device user role based permissions for Case Events](https://www.youtube.com/watch?v=5okk6XrrfaA&feature=youtu.be)
- Deactivate Case Participant API [#2594](https://github.com/Tangerine-Community/Tangerine/pull/2594)
  - [Demo: https://youtu.be/Ulh-yCqfbFA](https://youtu.be/Ulh-yCqfbFA)
- Data Collector with a single click opens all pages of a completed form response [#2596](https://github.com/Tangerine-Community/Tangerine/issues/2596)
- `skip()` and `unskip()` functions are now available in `tangy-form` level `on-change` logic for skipping and unskipping sections, not inputs.
- Fix print form as table for some forms. (https://github.com/Tangerine-Community/Tangerine/pull/2568)
- Update the group icon on server [#2355](https://github.com/Tangerine-Community/Tangerine/pull/2355)
- Add window.uuid() API [#2595](https://github.com/Tangerine-Community/Tangerine/pull/2595)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders.
docker start couchdb
docker start tangerine
# Fetch the updates.
git fetch origin
git checkout v3.17.0
./start.sh v3.17.0
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.4
```

## v3.16.5

__Fixes__

- T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK setting have no effect. Issue: [#2608](https://github.com/Tangerine-Community/Tangerine/issues/2608)
- Bug in CSV rendering for Tangerine Teach. Issue: [#2635](https://github.com/Tangerine-Community/Tangerine/issues/2635) new setting outputDisabledFieldsToCSV in groups doc

__Developer Interest__

There is now a content set for developing projects with the Class module enabled in content-sets/teach. Sets the following properties in app-config.json:

- "homeUrl": "dashboard"
- "uploadUnlockedFormReponses": true

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders. 
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.5
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.5
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.4
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`
```  

## v3.16.4

__New Features__

- Warning about data sync: Any site that upgraded to v3.16.2 is at risk of having records stay on the tablet unless they upgrade to v3.16.3 or v3.16.4. After upgrading to v3.16.4, go to the Online Sync feature and click the new 'Advanced Options' panel. There are two new options for sync - Comparison Sync and Rewind Sync. Comparison sync enables the Sync feature to compare all document id's on the local device with the server and uploads any missing documents. Rewind Sync resets the sync "placeholder" to the beginning, ensuring that all docs are synced. It doesn't actually re-upload all docs; it instead checks that all docs have been uploaded.  It is more thorough than Comparison Sync. Both of the features are for special cases and should not be used routinely. Issue: [#2623](https://github.com/Tangerine-Community/Tangerine/issues/2623)

  There are two settings that can be configured for Comparison sync:
   - compareLimit (default: 150) - Document id's must be collected from both the tablet and server in order to calculate what documents need to be sync'd to the server. This setting limits the number of docs queried in each batch. 
   - batchSize (default: 200) - Number of docs per batch when pushing documents to the server. This same configuration setting is used for normal sync, so please take care when making changes to it.
  
  This new "Comparison" option is very new and may have rough edges. In our experience, if the app crashes while using it, re-open the app and try again; chances are that it will work. If it consistently fails, lower the value for app-config.json's compareLimit property. 

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders.
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.4
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.3
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.3
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`

```

## v3.16.3

__New Features__

- Warning about data sync: Any site that upgraded to v3.16.2 is at risk of having records stay on the tablet unless they upgrade to v3.16.3. After upgrading to v3.16.3, run the new "Push all docs to the server" feature available from the Admin Configuration menu item. This feature resets push sync to the beginning, ensuring that all docs are pushed. It doesn't actually re-upload all docs; it instead checks that all docs have been uploaded.

- Added "Push all docs to the server" feature to the Admin Configuration menu item.
- Added Operating System and Browser Version to Device listing.

__Fixes__
- Data collected after first registering and after updates fails to upload. Issue: [#2623](https://github.com/Tangerine-Community/Tangerine/issues/2623)

__Server upgrade instructions__

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders. 
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.3
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.3
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.2
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`
```  

## v3.16.2

__New Features__

- Enables filtering of Case Event Schedule by Device's Assigned Location PR: [#2591](https://github.com/Tangerine-Community/Tangerine/pull/2591)

__Fixes__
- Enables editing of device description. Commit: [#2613](https://github.com/Tangerine-Community/Tangerine/issues/2613)

__Server upgrade instructions__

If you want to enable filtered Case Event Schedule by Device's Assigned Location, add `filterCaseEventScheduleByDeviceAssignedLocation` to your groups' `app-config.json` set to a value of `true`.

Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders. 
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.2
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.2
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.1
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`
```  

## v3.16.1

__New Features__

- Improves sync stats and add "Export Device List" feature PR: [#2610](https://github.com/Tangerine-Community/Tangerine/pull/2610)

__Fixes__
- Fixes Editor form creation issue [#2605](https://github.com/Tangerine-Community/Tangerine/issues/2605) and form copy issue [#2604](https://github.com/Tangerine-Community/Tangerine/issues/2604)
- Adds check for calculateLocalDocsForLocation before running update to index an index it depends upon.
- Update tangy-form to 4.21.3, tangy-form-editor to 7.6.5 to fix dynamically set level tangy location not resuming correctly [#202](https://github.com/Tangerine-Community/tangy-form/pull/202)


__Server upgrade instructions__
Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders. 
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.1
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.1
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.16.0
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`
```

## v3.16.0

__New Features__

- Warning about data sync: If you have implementations that have multiple tablets syncing from the same location, some docs may not be on all tablets due to issues with earlier versions of sync. This release resolves that particular issue and provides ways to ensure that all tablets share the same data. We have implemented several ways to rectify and understand potential data inconsistencies across tablets in the field:
  - After updating the server to 3.16.0 *and* after updating and syncing the clients, the Device dashboard will now display the number of docs on each tablet ("All Docs on Tablet") and the number of docs according to the device's Location configuration ("Form Responses on Tablet for Location"). 
    - Depending on the Configure/Sync settings, the "All Docs on Tablet" count may be close, but not exactly the same, since not all forms may be synced to the tablets.
    - The "Form Responses on Tablet for Location" count should be the same for all tablets that share the same location configuration. Please note that "Form Responses on Tablet for Location" count needs to be activated by adding `"calculateLocalDocsForLocation": true` to app-config.json; also note that it has not been widely tested and may be unstable. (If you activate this feature, you may also add `"findSelectorLimit"` to modify how many batches are used to calculate this value. Default is 200. Lower is safer but slower.) 
      
    These data points may help in identifying data  inconsistencies. Remember - only after updating *and syncing* the tablets, will these new doc counts be populated with data in the Devices listing. Making a note of the document counts per tablet will help establish a baseline.
  - Next step would be to run the new "Force Full Sync" feature, which is implemented in two ways: 
    - If you add the new `"forceFullSync" : true` setting in the group's app-config.json, the client will perform a full sync upon the next update. Since this takes time and Internet bandwidth, you may wish to notify users before enabling this feature.
    - When logging in as "admin" user on the client tablet, a new menu item called "Admin Configuration" will be visible below the "Settings" item. This new item enables manual operation of the "Force Full Sync" feature. It is labeled "Pull all docs from the server" in the user interface.
  - You may adjust the settings for how many documents "Force Full Sync" downloads at a time by adjusting the `initialBatchSize` property in app-config.json. The default is 1000 documents per batch. This setting is also used when performing the initial load of documents on a tablet.
- Tangerine Release Archives: Every Tangerine APK or PWA release is saved and tagged. If your site is configured for archives (which is the default), you may download previous Android releases. PR: [#2567](https://github.com/Tangerine-Community/Tangerine/pull/2567)
- A "Description" field has been added to the Devices listing to faciliate identification of devices or groups of devices.   
- *Beta Release* Mysql module: Data sync'd to Tangerine can be output to a MySQL database. Warning: This should not yet be deployed on a production server; the code for this feature is still in development. We recommend creating a separate server for the Tangerine/MySQL installation and replicate data from the production server to the Tangerine server that would provide the MySQL service.
  Docs: `docs/system-administrator/mysql-module.md` PR: [#2531](https://github.com/Tangerine-Community/Tangerine/pull/2531)
- Devices listing offers more information about the sync process, including version, errors, and sync duration.

__Fixes__
- Changes to the sync code should improve sync stability and speed. [#2592](https://github.com/Tangerine-Community/Tangerine/issues/2592) You may configure certain sync properties:
  - initialBatchSize = (default: 1000) Number of documents downloaded in the first sync when setting up a device.
  - batchSize (default: 200) - Number of documents downloaded upon each subsequent sync.
  - writeBatchSize = (default: 50) - Number of documents written to the tablet during each sync batch.
- Updated tangy-form-editor to v7.6.4, which improves functionality of `duplicate entire section`. PR: [#173](https://github.com/Tangerine-Community/tangy-form-editor/pull/173)
- Updates the Schedule View to use date-carousel 5.2.0 which provides unix timestamps instead of date strings. [#2589](https://github.com/Tangerine-Community/Tangerine/pull/2589)
- Upgrade tangy-form to fix issue causing `on-open` of first items to not run when proposing changes in an Issue.
- Deactivate App.checkStorageUsage if using Sync Protocol 2. This was not compatible and should not run.
- Allow projects to disable GPS warming to save on battery with `disableGpsWarming` in `app-config.json`.
- Add missing import of `editor/custom-scripts.js` when using editor so Data Dashboards can have imported JS files.

__Server upgrade instructions__
Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.


```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Ensure git is initialized in all group folders. 
docker start couchdb
docker start tangerine
docker exec tangerine sh -c "cd /tangerine/groups && ls -q | xargs -i sh -c 'cd {} && git init && cd ..'"
# Fetch the updates.
git fetch origin
git checkout v3.16.0
# If you are enabling the new mysql module, follow the instructions in `docs/system-administrator/mysql-module.md` to update the config.sh file (steps 1 through 3)
# If you do not wish APK and PWA archives to be saved, set T_ARCHIVE_APKS_TO_DISK and/or T_ARCHIVE_PWAS_TO_DISK to false.
# Then return here before starting tangerine
# Now you are ready to start the server.
./start.sh v3.16.0
docker exec tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.6
# If setting up mysql return to step 5 in `docs/system-administrator/mysql-module.md`
```  

## v3.15.8
- New Sync code reduces the number of network requests by disabling server checkpoints. It also supports three new app-config.json options to configure sync parameters that adjust data download size, how much data is written to the local database each batch, and initial data download:
  - batchSize: Number of docs to pull from the server per batch. Increasing this setting will decrease the number of network requests to the server when doing a sync pull. Default: 200
  - writeBatchSize: How many docs to write to the database at a time. If the database crashes, decreasing this option could be helpful. Default: 50
  - useCachedDbDumps: Enables caching of the group database to a file for a single download to the client upon initial device setup. This is an experimental feature therefore it is not enabled by default. (Some server code is also currently disabled.) Those files are stored at data/groups/groupName/client/dbDumpFiles. At this point, you must delete the dbDumpFiles if you wish to update the data in the initial device load. [2560](https://github.com/Tangerine-Community/Tangerine/issues/2560)
- Disable the v3.15.0 update from groups that use sync-protocol 1. 
- Added `2021` to the report year.
- Added simple network statistics to the device replicationStatus, which is posted after every sync.

__Server upgrade instructions__
Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.15.8
# Now you are ready to start the server.
./start.sh v3.15.8
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.7
```

## v3.15.7
__New Features and Fixes__
- Fixes a bug in the CSV generation code that caused sections of rows in the CSV to output improperly. PR:[#2558](https://github.com/Tangerine-Community/Tangerine/pull/2558)
- Adds a server config that allows the user to control the string used for variables that are `undefined`: `T_REPORTING_MARK_UNDEFINED_WITH="UNDEFINED"`
- The default value of the new config file is set to "ORIGINAL_VALUE" so existing Tangerine instances will not be effected.

__Server upgrade instructions__
Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

Please add the below line into your config.sh to preserve current behavior (as a workaround for #2564)
```
T_REPORTING_MARK_UNDEFINED_WITH=""
```

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.15.7
# Now you are ready to start the server.
./start.sh v3.15.7
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.6
```

## v3.15.6

__New Features and Fixes__
- New 'wakelock' feature for sync: When using the sync feature, the screen should not go to sleep or dim, enabling the sync process to proceed. This is especially useful during long sync processes. When you navigate to another page once Sync is complete, the wakeLock feature is disabled. 
- The Devices listing has a new option, "View Sync Log", which enables viewing status of the most recent replication, when available.  
- Added error messages when internet access drops during a sync. [#2540](https://github.com/Tangerine-Community/Tangerine/issues/2540)
- Batch size for sync is configurable via `pullSyncOptions` and `pushSyncOptions` variable in a group's app-config.json. Default is 200. If the value is set too high, the application will crash.

__Server upgrade instructions__
Reminder: Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.15.6
# Now you are ready to start the server.
./start.sh v3.15.6
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.5
```  

## v3.15.5

__Fixes__
- In CSV output, if a section on a form is opened and then the later skipped, inputs on that skipped section will appear in CSV output as skipped. However, if the section is never opened, the inputs would show up in the CSV as blank values. This fix ensures that these remaining inputs are marked as skipped in CSV output.
- Fix sync from breaking when syncing with a group with no data yet.
- Improve messaging during sync by removing floating change counts and showing the total number of docs in the database after sync.

__Server upgrade instructions__
Consider using the [Tangerine Upgrade Checklist](https://docs.tangerinecentral.org/system-administrator/upgrade-checklist.html) for making sure you test the upgrade safely.

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.15.5
# Now you are ready to start the server.
./start.sh v3.15.5
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.4
```  


## v3.15.4

__Fixes__
- Sync: Sites with large datasets were crashing; therefore, we implemented a new sync function that syncs batches of documents to the server. PR: [#2532](https://github.com/Tangerine-Community/Tangerine/pull/2532)

__Server upgrade instructions__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.15.4
# Now you are ready to start the server.
./start.sh v3.15.4
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.3
```

## v3.15.3
__Fixes__
- After a large sync in sync protocol 2, improve overall app performance by indexing database queries. Because this may cause a long sync for projects not using this, you can set `indexViewsOnlyOnFirstSync` in `app-config.json` to `true` if you want to allow existing tables to avoid this long sync to catch up on views.
- Add missing `custom-scripts.js` and `custom-styles.css` files to Editor app. We also add `editor` and `client` ID's to the body tag of the two app respectively.
- Reduce database merge conflicts by preventing form responses from saving after completed. Prior to this version, on two tablets (or on a tablet and the server) if you opened the same form response and opened an item to inspect, it would cause a save on both tablets resulting in an unnesessary merge conflict.
- New `T.case.getCaseHistory(caseId)` function for getting the history of save for a Case. Returns an array of JSON patches in RFC6902 format.  Open a Case and run `await T.case.getCaseHistory()` in the console and it will pick up on the context.
- New `T.case.getEventFormHistory(caseId, caseEventId, eventFormId)` function for getting the history of save for a form response in a Case. Returns an array of JSON patches in RFC6902 format.  Open a Case, a Case Event, then an Event Form and run `await T.case.getEventFormHistory()` in the console and it will pick up on the context.
- New opt-in `app-config.json` setting `attachHistoryToDocs` for enabling upload all history of Case and Event Form edits on a Tablet up to the Server. Without this setting on, the server only sees the history starting from time of upload. Note this has an impact on upload size of at least doubling it when turned on.

__Important configuration notice__
- Set `indexViewsOnlyOnFirstSync` in `app-config.json` to `true` if you want to allow existing tables to avoid this long sync to catch up on views.

__Server upgrade instructions__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.15.3
# Now you are ready to start the server.
./start.sh v3.15.3
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.2
```

## v3.15.2

__Fixes__

- Rshiny module: Replaces hard-coded underscore separator with the configurable `sep` variable. 
- Error when processing CSV's: [2517](https://github.com/Tangerine-Community/Tangerine/issues/2517)

__Important configuration notice__

The v3.15.0 release included an update to the Editor Search feature [#2416](https://github.com/Tangerine-Community/Tangerine/issues/2416) that requires adding a `searchSettings` property to forms.json. In addition to running the upgrade script for v3.15.0; you must also make sure that *all* forms in a group's forms.json have `searchSettings` configured, especially the `shouldIndex` property. Examples are in the [Case Module README](./docs/editor/case-module/README.md#configuring-text-search) "Configuring Text Search" section.

__Server upgrade instructions__

```
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space. Ensure there is at least 10GB + size of the data folder amount of free space in order to perform the upgrade.
df -h
# Turn off tangerine and database.
docker stop tangerine couchdb
# Create a backup of the data folder.
cp -r data ../data-backup-$(date "+%F-%T")
# Fetch the updates.
git fetch origin
git checkout v3.15.2
# Now you are ready to start the server.
./start.sh v3.15.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.1
```  

## v3.15.1

__Fixes__

- Prevent opening of Event Forms on Editor when there is no corresponding Form Response available. 
- Fix Issue type detection when deciding what is going to be in the 'current' tab. 
- Update CSV output for signatures to be 'signature captured' and ''.
- Fix Issues view causing Issue search result to appear once per event such as comment or proposal. 
- Integrate fixes in v3.14.6 including `T.case.isIssueContext()` API, and better API partity between being in an Event Form in a Case and being in an Event Form in an Issue.

__Server upgrade instructions__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.15.1
# Now you are ready to start the server.
./start.sh v3.15.1
docker exec -it tangerine push-all-groups-views  
docker exec -it tangerine reporting-cache-clear  
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.15.0
```  

## v3.15.0

- __New Features and fixes__
  - Editor User searches Cases by keyword [#2416](https://github.com/Tangerine-Community/Tangerine/issues/2416) - This feature enables searching by any of the variables assigned in searchSettings/variablesToIndex in forms.json. 
  - Transfer Participant between Cases [#2419](https://github.com/Tangerine-Community/Tangerine/issues/2419). Find Participant UI: [#2439](https://github.com/Tangerine-Community/Tangerine/pull/2439).
  - Update to [Content Set 2.1](https://github.com/Tangerine-Community/Tangerine/blob/release/v3.15.0/docs/editor/content-sets.md) adds a package.json and build step to pin lib versions and add a build step for custom-scripts.
  - Added error message to Updates error alert. [ccc1864
](https://github.com/Tangerine-Community/Tangerine/commit/ccc186425bcdce0d596da34781ca36a3cf6dfbc2)
  - New "Release Online Survey" menu on Server allows you to release a single form for data collection online. Note the original "Deploy -> Release" menu item has been moved to "Deploy -> Release Offline App".
  - Fixed issue where "Tangy Gate" form element could be added in Editor but would not appear on Tablets.
  - Support for new "<tangy-ethio-date>" element that brings a Partial Date style form element with support for the Ethiopian Calendar.
  - If using Sync Protocol 2, the first sync when registering a Device is now faster in cases where there is a lot of data already collected. Also the blank User Profile created for the Admin user on a device is no longer uploaded resulting in less noise in the Device Users list.


- __Important deprecation notice__
  - The groupName property, once used in app-config.json, is no longer supported in recent releases of Tangerine. The groupId property is used in its place. Groups that use groupName will not be able to sync; they must migrate to groupId. This issue affects groups using sync-protocol-1. [#2447](https://github.com/Tangerine-Community/Tangerine/issues/2447)
   - When form responses are unlocked in a Data Issue, the `on-submit` hook no longer runs. If you need logic to run, use the new `on-resubmit` hook.
   - If using Sync Protocol 2, the "Auto Merge" feature that tries to fix database conflicts is now off by default and database conflicts will not be logged as Issues. If you would like to keep it on, set `"autoMergeConflicts": true` in your group's `client/app-config.json` file. However be aware that turning this on will result in inconsistent results (https://github.com/Tangerine-Community/Tangerine/issues/2484). Monitoring for database conflicts can now be done by monitoring the `syncConflicts` view via CouchDB Fauxton.
   
__Server upgrade instructions:__
```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.15.0
# Now you are ready to start the server.
./start.sh v3.15.0
# Update the views - there are new views for Searches and Participant Transfers.
docker exec -it tangerine reporting-cache-clear 
docker exec -it tangerine /tangerine/server/src/upgrade/v3.15.0.js
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.14.6
```  

## v3.14.6
Changes in v3.14.4 were abandoned, changes in v3.14.5 have been rolled into v3.15.0. The following are changes for v3.14.6.

- Improve first sync performance: On first sync, skip push but set the last push variable to whatever we left on after the first pull.
- Improve in-form API parity between context of a Case and context of an Issue proposal. Sets case context in more scenarious inside of Issue Form proposals.
- Prevent form crashes and unintentional logic by adding the new `T.case.isIssueContext()` API for detecting if in the Issue context in a form.
  
__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.14.6
# Now you are ready to start the server.
./start.sh v3.14.6
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.14.3
```

## v3.14.3
- __Bugfix__
  - Auto-merged conflicts overwrite "canonical" change made on Editor server [#2441](https://github.com/Tangerine-Community/Tangerine/issues/2441) - Prevents tablets from overwriting documents from Editor in special cases. After modifying the case record, add canonicalTimestamp to the document: `"canonicalTimestamp":1603854576785`
- __New Features and fixes for all Tangerine__
  - Reduce number of unnecessary saves in Editor [#2444](https://github.com/Tangerine-Community/Tangerine/issues/2444)
  - Improvements to Issues Listing [#2398](https://github.com/Tangerine-Community/Tangerine/issues/2398) Please update the group views (noted in the Server upgrade instructions below) in order to use the Issues Listing.
- __Upgrades in the Developers' Interest__
  - Removed webpack from the Docker image. Custom apps should build their apps using their own webpack; the APK service will no longer perform that task. 
  
__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.14.3
# Now you are ready to start the server.
./start.sh v3.14.3
# Update the views - there is a new view used for Issues.
docker exec -it tangerine push-all-groups-views
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.14.2
```
  
## v3.14.2
- __Bugfix__
  - Fixes file path issue when bundling custom scripts in APK's.

__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.14.2
# Now you are ready to start the server.
./start.sh v3.14.2
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.14.1
```

## v3.14.1
This is identical to v3.14.0 but was released to fix a problem with tangerine-preview v3.14.0 on npm.

## v3.14.0
- __New Features and fixes for all Tangerine__
  - __Usability Improvement for Device Registration__: Added "Number of devices to generate" field to Device Registration. Submitting a single form to add multiple devices to a group should simplify large deployments. [#2402](https://github.com/Tangerine-Community/Tangerine/issues/2402)
  - __Important bugfix for sync issue in poor network situations__: If you currently have an active 3.13 deployment, run the 3.14 update on client to make sure all data is sync'd to the server. [#2399](https://github.com/Tangerine-Community/Tangerine/issues/2399)
  - __Automatic conflict resolution on client__: Basic support for automatic merges of conflicts in EventForms. [#2272](https://github.com/Tangerine-Community/Tangerine/pull/2272) Documentation for [testing conflicts](https://github.com/Tangerine-Community/Tangerine/blob/master/docs/developer/testing-conflicts.md)
  - __Form version support__: Enables use of previous form versions for form display. [#2365](https://github.com/Tangerine-Community/Tangerine/issues/2365) Support for versioning is not yet implemented in the Editor; however, there is documentation on [how to implement form versions](https://github.com/Tangerine-Community/Tangerine/blob/master/docs/editor/form-versions.md) manually.
  - __User Interface updates__: The 4.19.0 tangy-form lib version features the following fixes:
    - Required Field Asterisk (*) does not align with the question text [#2363](https://github.com/Tangerine-Community/Tangerine/issues/2363)
    - Error Text and Warning Text have the same style - this is confusing for users [#2364](https://github.com/Tangerine-Community/Tangerine/issues/2364)
  - __Setting packageName in app-config.json causes app to crash__: The docker-tangerine-base-image update to 3.7.0 improves Android and Cordova lib dependencies, and the release-apk code now rebuilds the Android code whenever an APK is built. [#2366](https://github.com/Tangerine-Community/Tangerine/issues/2366)
  - __New module for rshiny development__: Adds option to csv module to change delimiter from '.' to '_'[#2314](https://github.com/Tangerine-Community/Tangerine/issues/2314)
  - __Documentation Update__:   Re-organization of some documentation and addition of missing image files. [#2401](https://github.com/Tangerine-Community/Tangerine/issues/2401)
- __Upgrades in the Developers' Interest__
  - __Upgraded docker-tangerine-base-image to v3.7.1__: Upgrade to Android API_LEVEL 30, Cordova 10, node:14.12.0-stretch. [#1890](https://github.com/Tangerine-Community/Tangerine/issues/1890) Caching cordova-android platform to avoid network issues when customizing packageName. [#7](https://github.com/Tangerine-Community/docker-tangerine-base-image/issues/7)
- __Important note for users of tangerine-preview__
There was a problem with v3.14.0 on npm; therefore, please use tangerine-preview v3.14.1.

## v3.13.1
- Fix: Issues on Editor always ask us to rebase [#2376](https://github.com/Tangerine-Community/Tangerine/issues/2376)
- Fix: Issues screen will not load after upgrading from v3.10.0 to v3.13.0 [#2378](https://github.com/Tangerine-Community/Tangerine/issues/2378)
- Fix: Issues go missing after upgrading to v3.13.0 from v3.12.x [#2377](https://github.com/Tangerine-Community/Tangerine/issues/2377)
* Please be aware: this release was made in the release/v3.13.1-alt branch and to date has only been built as the v3.13.1-rc-2 image.

__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.13.1
# Now you are ready to start the server.
./start.sh v3.13.1
# Run upgrade
docker exec -it tangerine /tangerine/server/src/upgrade/v3.13.1.js
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.13.0
```

## v3.13.0
- __New Features and fixes for all Tangerine__
  - __Download Location List as CSV__: You can now download a location list as a CSV. If you prefer editing a Location List via something like Excel, this makes editing an existing location list easier, which can then be imported when done editing in Excel. *Note:* Advise careful use of this export feature until [#2336](https://github.com/Tangerine-Community/Tangerine/issues/2336) is fixed. [#2107](https://github.com/Tangerine-Community/Tangerine/issues/2107)
  - __Duplicate a Section__:When editing a form, you can now easily duplicate an entire section with the "duplicate section" button. [#2109](https://github.com/Tangerine-Community/Tangerine/issues/2109). Warning - this feature does not handle complex objects such as tangy checkbox groups well; be sure to check the code it generates. This issue will be addressed in the next 3.13 point release.
  - __Group Data Dashboard in Editor__: "Dashboard" is now a menu item available in a Group under the Data menu. This link can be enabled by group role (disabled by default). When on the Dashboard page, it displays a customizable dashboard for that specific group. Customizing Dashboards currently requires HTML and Javascript knowledge but in the future we may build a configurator for Dashboards.
  - __More Menu Permissions in Editor__:Add additional Editor permissions to completely cover menu level access in a group
  - __Automatic conflict resolution__: After a sync pull on client, detects type of conflict and resolves it. View status of merges in the Issues feature. [#1763](https://github.com/Tangerine-Community/Tangerine/issues/1763)
  - __Fix extending session in Editor__ - When prompted to extend session shows up session is not really extended. [#2266](https://github.com/Tangerine-Community/Tangerine/issues/2266)
- __New Features and Fixes for Case Module__
  - __Client "Issues" feature__: "Issues" previously could only be viewed using Editor. With this release, Issues can now be accessed from Client in a Case module enabled Group via the top level "Issues" tab. This tab can be disabled adding or modifying `"showIssues": false,` to app-config.json. Note that only issues created targeting the "CLIENT" context (See CaseService API documentation) will show up in the Client "Issues" tab.
  - __Easier searching on Client__: Previously on Client when searching for "Facility 8" you would need to type exactly "Facility 8". Now search is case insensitive and you may type "facility 8" to match against "Facility 8".
  - __T.case.setEventWindow API fix__: Previously when setting an Event window, the end time for the window was mistakenly ignored and set to the start time. This is now fixed. [#2304](https://github.com/Tangerine-Community/Tangerine/issues/2304)
- __New Features for Sync Protocol 2 Module__
  - __Export device sheets__: When registering Devices, we now offer an option to print "Device Sheets". Device Sheets include the registration codes for a Device and also some human readable metadata. Each row can also be used as a label for each device that can be fastened to a device using affordable clear packing tape. [#2269](https://github.com/Tangerine-Community/Tangerine/issues/2269)
  - __Restore Backup on Android Tablet__: Backups can now be restored. Restore is an option when first opening a freshly installed APK. [#2127](https://github.com/Tangerine-Community/Tangerine/issues/2127)
  - __Better support for working on the same Case on two devices__: When working offline on the same Case on two Devices, after a sync, it may seem like the changes on one Tablet have gone missing for some time until the "database conflicts" are resolved using the CouchDB Futon interface on the server. Starting in v3.13.0 we'll start to employ algorithms for automatically merging to speed up the process of resolving these database conflicts.
- __Notes for System Administrators__
  - After upgrade, you will no longer find group content directories in `./data/client/content/groups/`, they will be in `./data/groups/`. Inside each group's directory you will also find they have been split into a `client` and `editor` directory. All previous content will now be in the `client` directory while you may place content for the Group's Data Dashboard in the `editor` folder.
 
__Server upgrade instructions:__

This update changes the path to group content to `/tangerine/groups/${groupId}/client`. If your group is managing content 
via a Github/cron integration, you will need to change the path to content in its cron job. Change `GROUP-UUID` to your 
group id in the following command:

```
cd /home/ubuntu/tangerine/data/groups/GROUP-UUID/client && GIT_SSH_COMMAND='ssh -i /root/.ssh/arc-forms-dev' git pull origin master && git add . && git commit -m 'auto-commit' && GIT_SSH_COMMAND='ssh -i /root/.ssh/arc-forms-dev' git push origin master
```

The update:

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.13.0
# Now you are ready to start the server.
./start.sh v3.13.0
# Run upgrade
docker exec -it tangerine /tangerine/server/src/upgrade/v3.13.0.js
# Add or modify `"showIssues": false,` to the group's app-config.json if you do not want to display the Issues tab in client.
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.12.0
```


## v3.12.5
- Fixed issue with black screen when moving from p2p tab to home
  
## v3.12.4
- Fixed issue with QR code boundary boxes in tangy-form [#158](https://github.com/Tangerine-Community/tangy-form/issues/158).  Bumped tangy-form v4.17.10 and tangy-form-editor to 7.2.5

## v3.12.3
- Fixed issue with mutually exclusive checkboxes in tangy-form [#154](https://github.com/Tangerine-Community/tangy-form/issues/154).  Bumped tangy-form v4.17.9 and tangy-form-editor to 7.2.3

## v3.12.2
- When saving edits to a form, "Show if" logic has been written as `tangy-if` logic in the HTML. Form now on it will be written as `show-if` logic for consistency.
- `tangy-if` logic in has in the past in just showing/hiding an question on a form. It will now also reset the value if there is input and it is then hidden.
- In v3.12.0, `caseService.getCurrentCaseEventId()` was incorrectly removed. It has been added back, and an additional `caseService.getCurrentEventFormId()` function has been added for consistency.
- Fix Android 10 compatibility issue with P2P Sync mechanism causing tablets to crash.

## v3.12.1
- Change behavior of `show-if` logic so that when a question hides, the value is reset.
- Adjust behavior of how Event Forms are added: If `EventForm.autoPopulate` is left undefined and required is true, then the form should be added.

## v3.12.0
- New Features for Case Module
  - Data Collector finds Event Forms are automatically created on Case Event creation and after adding a Participant [#2147](https://github.com/Tangerine-Community/Tangerine/issues/2147) [[Demo](https://youtu.be/cNZhLNEKq0A)]
  - Data Collector has found a non required form has become required [#2233](https://github.com/Tangerine-Community/Tangerine/issues/2233)
    - Demo Part 1: https://youtu.be/dnJk4LaGuQw
    - Demo Part 2: https://youtu.be/I0JOZounZc4
  - Data Collector finds Case Event is automatically marked as complete [#2235](https://github.com/Tangerine-Community/Tangerine/issues/2235) [[Demo](https://youtu.be/AsWox69W9vY)]
  - Data Collector sees indicator on Event Form when corresponding Form Response has not been synced to a device [#2232](https://github.com/Tangerine-Community/Tangerine/issues/2232) [[Demo](https://youtu.be/0nEHvO6Wdy0)]
  - Data Collector views a dedicated page for a Participant's Event Forms for a specific Case Event [#2236](https://github.com/Tangerine-Community/Tangerine/issues/2236) [[Demo](https://youtu.be/0qrpnRM43gg)]
  - Data Collector is redirected to custom route after Event Form is submitted [#2237](https://github.com/Tangerine-Community/Tangerine/issues/2237) [[Demo](https://youtu.be/AoowqmZzMOM)]
- Fixes for Case Module
  - Device User registering only sees user profiles they can associate with restricted by location the Device is assigned [#2248](https://github.com/Tangerine-Community/Tangerine/issues/2248)
  - When all optional and incomplete forms are removed (no required forms in the event) from an event on the client the + button is not shown to re-add any of them [#2113](https://github.com/Tangerine-Community/Tangerine/issues/2113)
  - Delete an incomplete form from a case does not refresh the screen [#2114](https://github.com/Tangerine-Community/Tangerine/issues/2114)
- Fixes for all of Tangerine
  - Autostop is not triggered when marking the entire lineas incorrect [#1869](https://github.com/Tangerine-Community/Tangerine/issues/1869)
  - Mark entire line of grid as incorrect cannot be undone [#1651](https://github.com/Tangerine-Community/Tangerine/issues/1651)
  - Meta data print screen Prompt and Hint are not displayed for Radio Buttons (single type) [#1748](https://github.com/Tangerine-Community/Tangerine/issues/1748)
  - Form Metadata view of Checkboxes with one option is missing [#2239](https://github.com/Tangerine-Community/Tangerine/issues/2239)
- New features for Sync Protocol 2
  - Restore encrypted backup on Device [#2127](https://github.com/Tangerine-Community/Tangerine/issues/2127)

- API Changes for Case Module
  - `caseEvent.status` is now `caseEvent.complete` which has a value of `true` or `false` as opposed to the status strings.
  - `caseService.startEventForm(...)` is now `caseService.createEventForm(...)`.
  - `caseService.deleteEventFormInstance(...)` is now `caseService.deleteEventForm(...)`.
  - `caseService.getCaseEventFormsData(...)` is now `caseService.getEventFormData(...)`.
  - `caseService.setCaseEventFormsData(...)` is now `caseService.setEventFormData(...)`.

  
__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.12.0
# Now you are ready to start the server.
./start.sh v3.12.0
# Run upgrade
docker exec -it tangerine reporting-cache-clear 
# Remove Tangerine's previous version Docker Image.
docker rmi tangerine/tangerine:v3.11.0
```
Note that after running the upgrade script, your reporting caches may take some time to finish rebuilding.

__Android upgrade instructions:__
If you are upgrading an Android device that was installed with Tangerine v3.8.0 or greater, you will need to regenerate your APK and reinstall, otherwise you may use the over the air updater.

## v3.11.0
- New Features in all Tangerine
  - Device Manager installs many Tangerine APKs on a single device [#2182](https://github.com/Tangerine-Community/Tangerine/issues/2182)
  - CSV output enhancements:
    - Editor User indicates whether to include PII in CSV export [#1771](https://github.com/Tangerine-Community/Tangerine/issues/1771)
    - User profile information available in CSV export [#2081](https://github.com/Tangerine-Community/Tangerine/issues/2081)
    - Editor User exports CSV file that contains the group and form name [#2108](https://github.com/Tangerine-Community/Tangerine/issues/2108)
  - New 'T' namespace for helper functions [#2198](https://github.com/Tangerine-Community/Tangerine/issues/2198)
- New Features in Tangerine with Case Module enabled
  - Data Collector changes location of Case [#2098](https://github.com/Tangerine-Community/Tangerine/issues/20980) [[demo](https://youtu.be/kqf63PGudwc)]
  - Data Collector views an alert [#2020](https://github.com/Tangerine-Community/Tangerine/issues/2020) [[demo](https://youtu.be/iw1emB9Ddis)]
  - Data Collector views custom report [#2143](https://github.com/Tangerine-Community/Tangerine/issues/2143) [docs](https://docs.tangerinecentral.org/editor/case-module/custom-case-reports.md)
- Developer notes
  - Group permissions [#2187](https://github.com/Tangerine-Community/Tangerine/pull/2187)

__Server upgrade instructions:__

```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.11.0
# Now you are ready to start the server.
./start.sh v3.11.0
# Run upgrade
docker exec -it tangerine /tangerine/server/src/upgrade/v3.11.0.js
```
Note that after running the upgrade script, your reporting caches may take some time to finish rebuilding.

__Android upgrade instructions:__
If your groups are using Sync Protocol 2 module, an APK reinstall is required. Release the APK and reinstall on all Android Devices. If your groups are not using Sync Protocol 2, you may upgrade Android tablets over the air using the usual release process.


## v3.10.0
- New Features in all Tangerine
  - Editor User updates own profile and/or password [#2166](https://github.com/Tangerine-Community/Tangerine/issues/2166) [[demo](https://github.com/Tangerine-Community/Tangerine/issues/2166#issue-630070570)]
  - Editor User with appropriate permission manages site level permissions of users and edits details and password of user [#2155](https://github.com/Tangerine-Community/Tangerine/issues/2155) [[demo](https://youtu.be/Nz8Cu--Ek1E)]
  - Editor User views question configuration by category (as opposed to long list) [#2097](https://github.com/Tangerine-Community/Tangerine/issues/2097) [[demo](https://github.com/Tangerine-Community/Tangerine/issues/2097#issue-611877603)]
  - Server Admin creates group on command line with local or remote content set [#2174](https://github.com/Tangerine-Community/Tangerine/issues/2174)
    - [Demo: Server Admin creates group on command line from local or remote content set](https://youtu.be/dGo4C90aAto)
    - [Demo: Server Admin creates group on command line from content set in a private repository on Github](https://youtu.be/OhyCse2jT4M)
- New Features in Tangerine with Case Module enabled
  - Tangerine User views form response in alternative templates [#2176](https://github.com/Tangerine-Community/Tangerine/issues/2176) [[demo](https://youtu.be/f9gGjXDeiuw)]
  - Data Manager manages Data Issues [#1982](https://github.com/Tangerine-Community/Tangerine/issues/1982) [[demo](https://youtu.be/vJRd_MIE2yo)]
  - Data Manager rebases proposed changes in Issue [#2179](https://github.com/Tangerine-Community/Tangerine/issues/2179) [[demo](https://youtu.be/hChZgxOko2k)]
  - Data Manager creates Data Issue [#2144](https://github.com/Tangerine-Community/Tangerine/issues/2144) [[demo](https://youtu.be/1yQBI5iPYS0)]
  - Data Collector causes Issue to be created due to use of API in the form [#2145](https://github.com/Tangerine-Community/Tangerine/issues/2145) [[demo](https://youtu.be/sgGRS110qq4)]
  - Data Collector causes Issue to be created due to `discrepancy-if` logic in form [#2171](https://github.com/Tangerine-Community/Tangerine/issues/2171) [[demo](https://youtu.be/GSQfP-6HBiY)]
  - Synapse consumes structured outputs based on Case ER Diagram [#2051](https://github.com/Tangerine-Community/Tangerine/issues/2051)
- New features in Tangerine with Sync Protocol 2 Enabled
  - Improve two-way sync efficiency in PouchDB by using `doc_ids` filter as opposed to mango query [#2040](https://github.com/Tangerine-Community/Tangerine/issues/2040)
- Developer notes
  - Resolve problems with client compilation in Angular [#2091](https://github.com/Tangerine-Community/Tangerine/issues/2091)

__Upgrade instructions:__
```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.10.0
# Now you are ready to start the server.
./start.sh v3.10.0
# Run upgrade
docker exec -it tangerine /tangerine/server/src/upgrade/v3.10.0.js
```

## v3.9.1
- Fixes
  - Database views are missing when running `tangerine-preview` or `npm start` [#2096](https://github.com/Tangerine-Community/Tangerine/issues/2096)
  - Event Schedule day view duplicates day event and show it in previous day as well [#2103](https://github.com/Tangerine-Community/Tangerine/issues/2103)
  - According to date carousel, events appear off by one week [#2094](https://github.com/Tangerine-Community/Tangerine/issues/2094)
  - Event Schedule templates are failing [#2085](https://github.com/Tangerine-Community/Tangerine/issues/2085)
  - Reports form is not added to forms.json [#2088](https://github.com/Tangerine-Community/Tangerine/issues/2088)
  - Events appear off by one day in Schedule List [#2101](https://github.com/Tangerine-Community/Tangerine/issues/2101)
  - CouchDB port should be configurable in config.sh [#2092](https://github.com/Tangerine-Community/Tangerine/issues/2092)
  - When opening the schedule view the first page is missing the header dates [#2082](https://github.com/Tangerine-Community/Tangerine/issues/2082)
  - Data Collector unable to open an Event from the Event Schedule [#2102](https://github.com/Tangerine-Community/Tangerine/issues/2102)
  - When editing a radio button options in editor, options should be in one column, not two [#2090](https://github.com/Tangerine-Community/Tangerine/issues/2090)

## v3.9.0
- Features
  - Set and get properties for Case Event Forms [#2023](https://github.com/Tangerine-Community/Tangerine/issues/2023)
  - Data Manager reviews Cases [PR](https://github.com/Tangerine-Community/Tangerine/pull/2011)
  - Data Collector removes Event Form. [PR](https://github.com/Tangerine-Community/Tangerine/pull/2026)
- Fixes
  - Fix additional memory leaks in Case module causing tablets to slow down. [PR](https://github.com/Tangerine-Community/Tangerine/pull/2025)
  - Make `getValue()` function in Event Form List Item related templates less likely to crash. [change](https://github.com/Tangerine-Community/Tangerine/pull/2018/files#diff-c26fa38f2c0963295bb906bd95baf8b0L50)
  - Fixed incompatibilities with 2-way sync and P2P Sync. 
  - Fixed issue causing tablets to crash when syncing with a database with tens of thousands of records.
- Developer notes
  - Editor and Clients upgraded to Angular 8.
- Changes
  - Due to current limitations of two way sync, two changes have been made to the Device form in Tangerine Editor. First, changing a Device's assigned location and sync settings after the Device record has been claimed will no longer be allowed. Second, devices will now always be required to be assigned to the last level in your location hierarchy.

__Upgrade instructions:__

When you run the upgrade script, if you are using sync protocol 2 and have enabled, forms configured for 2 way sync will now be configured to use CouchDB sync to push documents up as opposed to "custom sync". 
```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.9.0
# If you did not upgrade your config.sh in v3.8.1, migrate it now.
# Move custom variables from config.sh_backup to config.sh. Note that T_ADMIN and T_PASS are no longer needed. 
mv config.sh config.sh_backup
cp config.defaults.sh config.sh
# To edit both files in vim you would run...
vim -O config.sh config.sh_backup
# Now you are ready to start the server.
./start.sh v3.9.0
# Run upgrade
docker exec -it tangerine /tangerine/server/src/upgrade/v3.9.0.js
```

## v3.8.1
- Client app performance improvements
  - Improved caching of files. We are caching important configuration files for faster page loads (app-config.json, forms.json, location-list.json) and the Roboto font and have reduced redundant rendering calls. [1991](https://github.com/Tangerine-Community/Tangerine/pull/1991)
  - Loading spinner when opening an Event Form in a Case. [#1992](https://github.com/Tangerine-Community/Tangerine/pull/1992)
  - Fixed a memory leak when viewing a Case which was causing tablets to crash if spending too much time on a Case screen. [#2000](https://github.com/Tangerine-Community/Tangerine/issues/2000)
  - Radiobuttons now load faster on forms.
- Editor fixes
  - Fixed an issue causing editor content region to be untouchable when window was narrow. [#1940](https://github.com/Tangerine-Community/Tangerine/issues/1940)
  - Improved CSV output so it now contains Release ID, Device ID, and Build Channel on every row [#349](https://github.com/Tangerine-Community/Tangerine/issues/349)
- Developer notes
  - We focused on issues with slow performance on tablets when viewing forms. We are caching important configuration files (app-config.json, forms.json, location-list.json) and the Roboto font and have reduced redundant rendering calls. More information in the [Globals doc](./docs/developer/tangerine-globals.md).  
- Server Admin notes
  - We cleaned up config variables in `config.sh`, deprecated `T_ADMIN` and `T_PASS` [#1986](https://github.com/Tangerine-Community/Tangerine/pull/1986)
  - New `generate-cases` command for load testing a large number of Cases based on your custom content in a group. [#1993](https://github.com/Tangerine-Community/Tangerine/pull/1993) 
  - New `reset-all-devices` command for reseting the server token and database keys for all devices. Note that after running this command you will need to reinstall on all devices and reregister with new QR codes. This command is useful if you are migrating a large amount of devices to a new group or a new server and you want to maintain Device ID consistency with the Device Serial numbers you are tracking.

__Upgrade instructions:__
```
# Fetch the updates.
cd tangerine
git fetch origin
git checkout v3.8.1
# Now migrate custom variables from config.sh_backup to config.sh. Note that T_ADMIN and T_PASS are no longer needed. 
mv config.sh config.sh_backup
cp config.defaults.sh config.sh
# To edit both files in vim you would run...
vim -O config.sh config.sh_backup
# Now you are ready to start the server.
./start.sh v3.8.1
```
## v3.8.0
v3.8.0 is a big and exciting release! To accomodate the long list of changes, we split up this round of release notes into sections: General, Sync Protocol 2 Module, and Case Module, and Developer notes.

### General 
The following are features and fixes that are coming to all Tangerine installs. With this release comes an improved Editor UI experience, a faster device setup process, new form features, and much more.

| Group tabs are now in 4 sections          | Breadcrumbs allows you to navigate back up deeply nested areas   |
| ----------------------------------------- | --------------------------------------------- |
| ![group page](screenshots/group-page.png) | ![form editing](screenshots/form-editing.png) |

- Editor User browses Group UI by nested categories (as opposed to flat list) [#1880](https://github.com/Tangerine-Community/Tangerine/issues/1880)
- Device Administrator is prompted to authorize permissions on first app load [#1896](https://github.com/Tangerine-Community/Tangerine/issues/1896)
- Data Collector defines password according to policy [#1867](https://github.com/Tangerine-Community/Tangerine/issues/1867)
- Data Collector views device info such as Device ID, Assigned Location, Server URL, Group Name, and Release Channel. [#1834](https://github.com/Tangerine-Community/Tangerine/issues/1834)
- Data Collector in checkboxes chooses "none of the above", then other options are unselected [#1822](https://github.com/Tangerine-Community/Tangerine/issues/1822)
- Editor distinguishes between inputs that are hidden and skipped [#1800](https://github.com/Tangerine-Community/Tangerine/issues/1800)
- Minor tweaks to the menu (now there is a single "Sync" item) and added tab bars to some pages for consistency.

### Sync Protocol 2 Module
Sync Protocol 2 is a new module that can be enabled on a Tangerine installation that adds Device management, the ability for form responses to sync to the server and back down to tablets, the ablity for two tablets to sync form responses with each other offline, and much more.

| Manage which devices have access to sync, when they last synced, when they last updated and which version | Define which form responses are synced up and back down to tablets   |
| ------------------------------------------------------- | ----------------------------------------------- |
| ![device management](screenshots/device-management.png) | ![sync settings](screenshots/sync-settings.png) |
    

- Data Collector generates encrypted backup of Device [#1909](https://github.com/Tangerine-Community/Tangerine/issues/1909)
- Data Collector conducts a two-way sync with server only getting data from server relevant to their location [#1755](https://github.com/Tangerine-Community/Tangerine/issues/1755)
  - Device sync by Location: Sync Protocol 2: Enables a "Device Setup" process on first boot of the client application. This requires you set up a "Device" record on the server. When setting up a Device record on the server, it will give you a QR code to use to scan from the tablet in order to receive it's device ID and token.
- Data Collector syncs to server with large dataset [#1757](https://github.com/Tangerine-Community/Tangerine/issues/1755)
- Data collector synchronizes data between devices using an Offline P2P mechanism [#279](https://github.com/Tangerine-Community/Tangerine/issues/279)
- Editor User configures two-way sync for form responses from specific forms [#1753](https://github.com/Tangerine-Community/Tangerine/issues/1753)
- Editor revokes access to syncing with server for a lost Device [#1894](https://github.com/Tangerine-Community/Tangerine/issues/1894)

### Case Module
- Data Collector views Case Events in Schedule with Estimated Day, Scheduled Day, Window, and Occurred On Dates [#1737](https://github.com/Tangerine-Community/Tangerine/issues/1737)
- Data Collector creates (another) instance of a repeatable form for a specific participant in a specific event(8hrs) [#1786](https://github.com/Tangerine-Community/Tangerine/issues/1786)
- Data Collector views which Participant they are filling out a form for [#1820](https://github.com/Tangerine-Community/Tangerine/issues/1820)
- Data Collector searches for a Case in a large dataset [#1893](https://github.com/Tangerine-Community/Tangerine/issues/1893)
  - Improvements to Case Home search - limit docs to 25 when no phrase is entered: #1871. Added rule to delay search in Case Home until at least two characters have been entered. Search results now sorted by date record updated.
- Lazy loading tabs in Case Home - this helps resolve some of the slowness in loading Case Home. Also disabled animations on tabs to remove jankiness.
  
### Developer Updates
- Re-enabled git config in Dockerfile - still having git networking error even when off corp network. 
- Updated docker-tangerine-base-image to v3.4.0
- New load testing doc.
- Added random name generation to the script that generates new cases - useful for load testing and checking how well search listing works. If using the 'case-mother' switch, record templates are pulled from your group.

### Upgrade instructions
On the server, backup your data folder and then run the following commands.

```bash
git fetch origin
git checkout v3.8.0
./start.sh v3.8.0
docker exec -it tangerine /tangerine/server/src/upgrade/v3.8.0.js
```

Replace all ocurrences of `localStorage.getItem('currentUser')` with `window.currentUser`.

## v3.7.2
- More fixes for upgrade process from v3.1.0.

## v3.7.1
- Fix translations update script.
- Fix client update process when upgrading from v3.1.0.

__Upgrade instructions:__
On the server, backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.7.1
./start.sh v3.7.1
docker exec tangerine translations-update
```

## v3.7.0
- __Fixes__
  - When editing forms, they will only save back to the server after clicking the top level "save" button. There is also now messaging around when the save either completes successfully or fails.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1645
  - On `<tangy-timed>` when using auto stop, return the property instead of the instead of the truthfulness of the value which is always false.
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/110
  - When uploadUnlockedFormReponses is set to true only incomplete forms are Synced up.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1725
  - In editor, modifying allowed pattern on text and number inputs does not work.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1770
  - Fix spacing between checkboxes in client
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1690
  - Fix click target and style for Case Event Form list
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1681
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1702
  - Fix Partial Date validation
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1683
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/71
  - EF Touch changes
    - `<tangy-eftouch multi-select go-next-on-selection="2">` should become `<tangy-eftouch multi-select="2" go-next-on-selection>`. This allows for expanding functionality of being able to use multi-select without go-next-on-selection but still limit the number of choices the user can make minus the transition.
    - `no-corrections` has been deprecated for new `disable-after-selection` attribute. When used with `multi-select`, the number of selections are still limited by the setting on `multi-select`, but changing selection is not allowed.
    - The `required` attribute when used with `multi-select` will only require just one value selected. If you need form example 2 selections to be valid, you can combine `required-all multi-select="2"`. 
    - We have an API change where we used to have `TangyEftouch.value.selection` was sometimes a string when not using `multi-select` and then when using `multi-select`, is was an array of strings. Now `TangyEftouch.value.selection` will always be an array of strings.
- __Features__
  - When editing forms, the user will be warned of any duplicate variable names that exist in the form.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1793
  - Improve messaging when an APK update fails to download
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1743
    - PR: https://github.com/Tangerine-Community/Tangerine/commit/2ede9d3fb9d43dda234bfdcfc4849769b9b08e69
  - Data Collector sends SMS message from form
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1745
  - Data Collector views events in schedule with icons, estimated date info, and scheduled date info
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1686
  - Data Collector views Case Module screens in French
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1711
  - Data Collector confirms case when opened
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1695
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1741
  - Improved support for changing color scheme of client app using `custom-styles.css`, possible to have "dark mode".
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1742
  - Data Collector shares all data on Device with other Users on the same Device.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1712
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1709
  - Data Collector finds Case Event status has changed to "complete" when all required forms are submitted.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1693
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1719
  - Data Collector finds all required Event Form instances in a Case Event are created upon opening the Case Event.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1691
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1718
  - Data Collector registers a Participant in a Case and views Event Forms grouped by Participant
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1692
    - PR : https://github.com/Tangerine-Community/Tangerine/pull/1723

__Upgrade instructions:__
On the server, backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.7.0
./start.sh v3.7.0
docker exec tangerine translations-update
```

## v3.6.5
- Fix timed grid output to exclude item level variables in logstash output https://github.com/Tangerine-Community/Tangerine/pull/1806

__Upgrade instructions:__
After the usual upgrade commands, also clear reporting caches with `docker exec -it tangerine reporting-cache-clear`.

## v3.6.4
- Fix usage of `T_CSV_MARK_DISABLED_OR_HIDDEN_WITH` in some cases.

## v3.6.3
- Allow disabled or hidden inputs output in CSV to be overridden using CSV_MARK_DISABLED_OR_HIDDEN_WITH in `config.sh`. The default value in `config.defaults.sh` is `"999"` which is what it has been for a few releases. When upgrading, do nothing if you want this to stay the same, otherwise use `"ORIGINAL_VALUE"` if you want to turn off the feature or set to your own custom value such as `"SKIPPED"`.

## v3.6.2
- Fix import of location list from CSV https://github.com/Tangerine-Community/Tangerine/pull/1732/commits/05e57e8f1bb869dbd52b927d45fc223903e201db

## v3.6.1
- Fix form routing for archived and active forms.
  - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1722
  - PR: https://github.com/Tangerine-Community/Tangerine/pull/1724
- Fix "Mark entire line as incorrect in grids is not reflected in csv #1713"
  - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1713
  - PR: https://github.com/Tangerine-Community/tangy-form/pull/103
  
## v3.6.0
- __New Features__
  - Support for changing the order of forms.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1523
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1707
  - Support for archiving a form.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1526
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1675
  - Improvements and support on all inputs for `error-text`, `hint-text`, `question-number`, and  content translations.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1655
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/88, https://github.com/Tangerine-Community/tangy-form/pull/86
  - Add support to `<tangy-qr>` for scanning data matrix codes.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1653
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/87
  - New "Capture Item at N Seconds" feature for `<tangy-timed>` will prompt Data Collector to mark which item the child last read after a specific amount of time.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1586
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/95
  - New `goTo('itemID')` helper function to navigate users to a specific item given some item level `on-change` logic.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1652
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/92
  - New `<tangy-signature>` input for capturing signatures.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1656 
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/90
  - Visibility of labels and/or icons on item navigation now configurable with `<tangy-form-item hide-nav-icons>` and `<tangy-form-item hide-nav-labels>`. 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1682 
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/73
- __Fixes__
  - Fix Class tablets that are filling up their disk too fast.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1706 
  - Fix metadata print screen options 
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1703
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1670, https://github.com/Tangerine-Community/Tangerine/issues/1671
  - Fix missing camera permission blocking APK installs form using QR or Photo Capture
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1646, https://github.com/Tangerine-Community/Tangerine/issues/1578
  - Fix performance issues caused by needless TangyForm.on-change events from firing when they don't need to.
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1656
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/89
  - Fix data collector reviews completed fullscreen form 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1629
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/75
  - `<tangy-eftouch auto-progress>` now distinguishes between going next on the time limit and going next on a number of selections. The API is now `<tangy-eftouch go-next-on-selection=2>` for going next on 2 selection and `<tangy-eftouch go-next-on-time-limit>` for going next on the time limit. 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1597
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/84
  - `<tangy-eftouch>` content is now more likely to fit above the fold, not overlap with content above it, be more consistent on smaller screens, and also adapt to screen size changes. 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1591, https://github.com/Tangerine-Community/Tangerine/issues/1587
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/79
  - `<tangy-eftouch>` suffered from going to next item twice due to time limit and selection being made at in a close window. This is now fixed. 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1596
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/76
  - Fix Partial Date validation and for disabled attribute not reflecting 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1683
    - PR: https://github.com/Tangerine-Community/tangy-form/pull/71
  - Fix variable names in Editor to allow for only valid variable names. 2 or more characters, begin with alpha, no spaces, periods, allow _ no dash
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1566, https://github.com/Tangerine-Community/Tangerine/issues/1558, https://github.com/Tangerine-Community/Tangerine/issues/1461
    - PR: https://github.com/Tangerine-Community/tangy-form-editor/pull/77
  - Fix for Autostop for radio buttons - 
    - Issue: https://github.com/Tangerine-Community/Tangerine/issues/1519
    - PR's: 
      - https://github.com/Tangerine-Community/Tangerine/issues/1590
      - https://github.com/Tangerine-Community/tangy-form/pull/100
      - https://github.com/Tangerine-Community/tangy-form/pull/100
- __Experimental Features__
  - When using the experimental Case module, Editors can now program forms to trigger the creation of a "Data Query" when Data Collectors are entering data. Data queries are then shown later in a "Data Queries" tab where clarification on prior data entered is requested.
    - PR: https://github.com/Tangerine-Community/Tangerine/pull/1661
  
__Upgrade instructions:__

On the server, backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.6.0
./start.sh v3.6.0
```

Now you may publish a release to your Devices and run the "Check for Update" on each Device. Note that if you are looking to use the QR Code scanner and you have been using Android Installation, you will need to reinstall the App on Devices and make sure to note the additional permissions installation instructions noted in the README.md file for enabling the App to have Camera Access. If using the Web Browser Installation, there is no need to reinstall the app for Camera access.



## v3.5.0
- __New Features__
  - Forms with fullscreen enabled now have a toggle button for the user to enable/disable fullscreen mode. Form designers may specify the number of taps in order for fullscreen to disable. https://github.com/Tangerine-Community/tangy-form/pull/51, https://github.com/Tangerine-Community/tangy-form/pull/72, https://github.com/Tangerine-Community/tangy-form-editor/pull/73
  - An `inputs` object keyed by input name is now available for use in `valid-if` statements. https://github.com/Tangerine-Community/tangy-form/pull/65
  - A new Partial Date item is available https://github.com/Tangerine-Community/tangy-form/pull/57
  - Translations updates. [#1613](https://github.com/Tangerine-Community/Tangerine/pull/1613)
  - New `custom-styles.css` file which can be added by modifying a group's assets folder. You may define CSS classes and then utilize them in the editor by adding them under each widget's class attribute.
  - New "Copy form" feature added to to Editor and more descriptive icon for adding a database record [#1627](https://github.com/Tangerine-Community/Tangerine/pull/1627)
- __Fixes__
  - Helper functions for timed grids are now safer, will not crash if a grid was skipped and info is not availble. https://github.com/Tangerine-Community/tangy-form/pull/61
  - Print view for a form had a bug where only the first page was printable. This is now fixed so that all pages may be printed. https://github.com/Tangerine-Community/Tangerine/pull/1605
  - Fix tangy-select test regression and work on EFTouch transition sound plays only on auto-progress [#137](https://github.com/Tangerine-Community/Tangerine/issues/1371)
  - API change in tangy-select - use of secondaryLabel is supported but deprecated; Use optionSelectLabel instead. [#1602](https://github.com/Tangerine-Community/Tangerine/issues/1602)
  - Fix the display of uploaded docs [#1609](https://github.com/Tangerine-Community/Tangerine/pull/1609)
  - Enable auto-stop for untimed grids [#1522](https://github.com/Tangerine-Community/Tangerine/issues/1522)
  - Increased clickable target for forms list and visits tab [#1628](https://github.com/Tangerine-Community/Tangerine/pull/1628)

  
__Upgrade instructions:__

Backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.5.0
./start.sh v3.5.0
docker exec -it tangerine /tangerine/server/src/upgrade/v3.5.0.js 
```

If any of your on-change logic looks into a form item's contents using `tangyFormItemEl.shadowRoot.querySelector(...)` or 
`this.$.content.querySelector(...)`, you must change it. The contents of the form can now be accessed at `tangyFormItemEl.querySelector(...)`. 

Also, the `content` element is no longer available.

For example:

```
// replace
var el = this.$.content.querySelector('tangy-input[name=\'classId\']')
//with 
var el = this.querySelector('tangy-input[name=\'classId\']')
```

The advantage of moving this content out of the shadow DOM is that you can now style it directly from your app.

## v3.4.0
- __New Features__
  - __New groups now ordered by creation date__: Creating new groups will now order them by the date the were created in the group list. [#1584](https://github.com/Tangerine-Community/Tangerine/issues/1584)
  - __Configurable Web App Device Orientation__: You can now specify the Web App orientation (portrait, landscape, or any) on device [using the `T_ORIENTATION` variable in `config.sh`](https://github.com/Tangerine-Community/Tangerine/issues/1530). Add `T_ORIENTATION="any"` to config.sh to have more flexible orientations for PWA's. The options for T_ORIENTATION are at https://developer.mozilla.org/en-US/docs/Web/Manifest/orientation
  - __Media Library and Image support for Forms__: Each group now has a media library tab where they can uplaod images which can then be utilized when inserting the new "Image" item on forms. [#1138](https://github.com/Tangerine-Community/Tangerine/issues/1138)
   - __New ACASI widget__: The ACASI widget is braodly based on the EFTouch widget, but focused on a more static presentation of images and sounds. [#56](https://github.com/Tangerine-Community/tangy-form-editor/pull/56/commits/4f1d02d93ac0fc4637fb244b535b3411e35f131c)
   - __Configurable font size in grids__: You may now configure the font size in tangy-timed and tangy-untimed grids using the Option Font Size input. In tangy-form, it is exposed as option-font-size. Example of generated code: `<tangy-timed required columns="3" duration=80 name="class1_term2" option-font-size="5">`
   - __Auto-stop for tangy-radio-buttons__: Add support for autostop in tangy-radio-buttons [#49](https://github.com/Tangerine-Community/tangy-form/pull/49). In Editor, set the Threshold to the number of incorrect answers: [screenshots](https://github.com/Tangerine-Community/Tangerine/releases/tag/v3.4.0-prerelease-15). Autostop is implemented by using the hideInputsUponThreshhold helper, which takes a tangy-form-item element and compares the number of correct radio button answers to the value in its incorrect-threshold attribute. Example of generated code: `<tangy-form-item id="item1" incorrect-threshold="2">`
   - __New "correct" attribute for radio button options__: A new "correct" attribute has been added to tangy-list-item to store the correct value. There is a "Correct" checkbox next to each option. Example of generated code: 
   ```
   <tangy-radio-buttons name="fruit_selection2" label="What is your favorite fruit?">
      <option name="tangerine">Tangerine</option>
      <option name="cherry" correct>Cherry</option>
    </tangy-radio-buttons>
    ```
- __Fixes__
  - __Critical Sync and "data loss" fix__: Some variants of v3.3.x saw cases where data seemed to be lost on the tablet and sync no longer worked. After this release is deployed to the server, release for your groups and instruct all tablets to upgrade. The upgrade process may take many minutes depending on the amount of data stored on the tablet due to a schema update in the database. For an in depth look at what this update does, see [the code here](https://github.com/Tangerine-Community/Tangerine/blob/next/client/src/app/core/update/update/updates.ts#L159). 
  - __Logstash Improvements__ [#1516](https://github.com/Tangerine-Community/Tangerine/issues/1516)
    - User profiles were in a nested object, now they have been merged to be flat in the logstash output doc. [See example here](https://github.com/Tangerine-Community/Tangerine/pull/1563#issuecomment-506490643).
    - If a form response uses a location element, it will now be extracted out into a top level `"geoip"` property whose value is an object with `"lat"` and `"lon"` properties. [See example here](https://github.com/Tangerine-Community/Tangerine/pull/1563#issuecomment-506490643).
    - When new forms are created in the editor, they will no longer have a `.` character in their ID. This was causing some uneccessary and confusing logic in logstash config files. [See PR here](https://github.com/Tangerine-Community/Tangerine/pull/1560).
  - __EFTouch__: A large number of fixes have been made for EFTouch. See recent issues [here](https://github.com/Tangerine-Community/Tangerine/issues?q=is%3Aopen+is%3Aissue+label%3ATAN-EFTOUCH-2018). 
  - Updated to tangy-form-editor ^5.18.0 for [Change grid variables in CSV starting with variable_0 to variable_1](https://github.com/Tangerine-Community/Tangerine/issues/1537). 
  - A previous update to tangy-form to 3.15.1, tangy-form-editor to 5.17.0 to fixed [Editing form level HTML requires two Save clicks](https://github.com/Tangerine-Community/Tangerine/issues/1041)
- __Beta Features__
  - __Two-way Sync__: Allows for two-way sync of form responses. Can be configured to two way sync form responses for specific forms and also by geographic region defined in the user profile. See `docs/feature-two-way-sync.md`.
  and [Add a tangy input inside a tangy box duplicates items](https://github.com/Tangerine-Community/Tangerine/issues/1364), 
  and enable [Adjustable letter size for grids](https://github.com/Tangerine-Community/Tangerine/issues/1525)
  - __Case Module__
    - Add the "case" module to `T_MODULES` in `config.sh` and the default landing page for a group will be the cases search page and new "Case Management Editor" tab will appear in groups for creating and editing Case Definitions. [#1517](https://github.com/Tangerine-Community/Tangerine/issues/1517)
    - Clientside search of Forms for Case Management Groups allows Cases to be found using the device camera to scan a QR code. See `docs/case-management-group.md`.
    - Add event time and scheduling to Case Mangement Groups [#1518](https://github.com/Tangerine-Community/Tangerine/pull/1518)
    - New layout for Case and Case Event pages.

Upgrade instructions:

Backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.4.0
```

```
./start.sh
```

## v3.3.1
This release fixes a feature that made it into v3.3.0 but had a bug and was disabled. This release fixes that bug and makes it available.

- As an Editor user I want to be able to do an initial import of my location structure. [#1117](https://github.com/Tangerine-Community/Tangerine/issues/1117)
  
## v3.3.0
- Features
  - Assessor reviews high level case variables, AKA "Case Manifest" [#1399](https://github.com/Tangerine-Community/Tangerine/issues/1399)
  - Assessor changes language setting to Russian [#1402](https://github.com/Tangerine-Community/Tangerine/issues/1402)
  - Untimed Grid subtest [#1366](https://github.com/Tangerine-Community/Tangerine/issues/1366)
  - Editor Style Upgrades (April 2019) [#1421](https://github.com/Tangerine-Community/Tangerine/issues/1421)
  - Group Names can now have spaces and special characters [#1424](https://github.com/Tangerine-Community/Tangerine/pull/1424)
  - Editor configures Timed Grid to show or hide labels on buttons [#1432](https://github.com/Tangerine-Community/Tangerine/issues/1432)
  - Server Admin tunes the reporting delay between when an upload occurs and it shows up in reporting outputs [#1441](https://github.com/Tangerine-Community/Tangerine/issues/1441)
  - CSV output for single checkboxes now show up as "0" and "1" as opposed to "" and "on" [#1367](https://github.com/Tangerine-Community/Tangerine/issues/1367)
  - CSV output for single radiobuttons now show up as "0" and "1" as opposed to "null" and "on" [#1433](https://github.com/Tangerine-Community/Tangerine/issues/1433)
  - You can now limit who can add/see sitewide users to only the USER1 account by setting `T_USER1_MANAGED_SERVER_USERS` to `"true"` in `config.sh` [#1381](https://github.com/Tangerine-Community/Tangerine/issues/1381).
  - Client now has an "About" page with details about what Tangerine is [#1465](https://github.com/Tangerine-Community/Tangerine/issues/1465).

Upgrade instructions:

Backup your data folder and then run the following commands.
```bash
git fetch origin
git checkout v3.3.0
./start.sh
docker exec -it tangerine /tangerine/server/src/upgrade/v3.3.0.js 
```

## v3.2.0
- Features
  - Assessor changes language of App [#1315](https://github.com/Tangerine-Community/Tangerine/issues/1315)
  - Editor provides feedback given data entered earlier in the form [#1384](https://github.com/Tangerine-Community/Tangerine/issues/1384)
  - Assessor starts new Case is immediately forwarded to first form [#1362](https://github.com/Tangerine-Community/Tangerine/issues/1362)
  - Assessor finds Form and Event in Case has been disabled/enabled due to custom logic [#1363](https://github.com/Tangerine-Community/Tangerine/issues/1363)
  - Assessor confirms participant info using data from another form [#1385](https://github.com/Tangerine-Community/Tangerine/issues/1385)
  - Server Admin restarts machine to find containers have automatically come back up [#1388](https://github.com/Tangerine-Community/Tangerine/issues/1388)
  - Server Admin sets up Tangerine outage alarm [#1389](https://github.com/Tangerine-Community/Tangerine/issues/1389)
- Developer Notes
    - Ability to define database views on a per module basis in Client Angular [#1419](https://github.com/Tangerine-Community/Tangerine/pull/1419)
    - Integrate test harness and TypeScript with server using NestJS [#1413](https://github.com/Tangerine-Community/Tangerine/pull/1413)
    - Fix client tests, organize shared services and guards into the shared module, move client/app/ to client/ [#1398](https://github.com/Tangerine-Community/Tangerine/pull/1398)

Upgrade instructions:
```bash
git fetch origin
git checkout v3.2.0
./start.sh
docker exec tangerine /tangerine/upgrades/v3.2.0.js 
```
- In each group's `app-config.json`, change `"direction"` to `"languageDirection"`.
- If using a translation other than English, change in each group's `app-config.json`, change `"languageCode"` to the corresponding language code. Current codes other than `en` for English is `JO_ar` for Jordanian and `KH_km` for Khmer.

## v3.1.0
- Features
  - Item Editor UX Improvements #810 
  - Assessor verifies correct location selected by reviewing metadata of location #1191
  - As an assessor I'd like to include a hint option to be displayed below the question text #1279
  - Grids: helper functions for grids #1183
  - Ability to mark an entire row as incorrect on grids #1333
  - Assessor's backed up form responses are archived when storage is filling up #1304
  - Assessor scans a QR Code into form #1309
  - All hidden inputs have reporting values of `"999"` #1349
  - Merge reporting output of radiobuttons into one column.
- Bug fixes
  - Editor not properly logging users out resulting in getting stuck every 24 hours #1314 
  - Min and Max for input number cannot be saved through the interface #1297
  - time on grids cannot be changes and is always 60 seconds #1301
  - Unclosed tags in html container can break form #1289
  - Tangy timed option values disappear #1302


Note that #1349 will bve optional in future releases and you may not want to upgrade until that time.

Upgrade instructions:
```bash
git fetch origin
git checkout v3.1.0
./start.sh
docker exec tangerine reporting-cache-clear
```


## v3.0.0-beta13

### Upgrade instructions from v3 betas
```bash
git fetch origin
git checkout v3.0.0
# Note the new T_UPLOAD_TOKEN variable which is a replacement for the old upload account variables.
mv config.sh config.sh_backup
cp config.defaults.sh config.sh
vim config.sh
./start.sh
docker exec tangerine push-all-groups-views
docker exec tangerine reporting-cache-clear
```

For existing groups, you need to edit their `app-config.json` files in the `./data/client/content/groups` folders. Replace them with the following template and make sure to update variables such as `groupName`, `uploadToken`, and `serverUrl`.
```json
{
   "listUsernamesOnLoginScreen" : true,
   "modules" : [ ],
   "groupName" : "pineapple",
   "securityQuestionText" : "What is your year of birth?",
   "hideProfile" : false,
   "direction" : "ltr",
   "columnsOnVisitsTab" : [],
   "hashSecurityQuestionResponse" : false,
   "uploadUnlockedFormReponses" : false,
   "uploadToken" : "change this to match T_UPLOAD_TOKEN in config.sh",
   "securityPolicy" : [
      "password"
   ],
   "homeUrl" : "case-management",
   "serverUrl" : "https://f571f419.ngrok.io/",
   "centrallyManagedUserProfile" : false,
   "registrationRequiresServerUser" : false
}
```

### New features since v3.0.0-beta12
- Server admin imports client archives into server #1166
  - After exporting data from clients, we now have an easy command line tool to import them. Place those exported files in `./data/archives` folder and then run `docker exec tangerine import-archives`.
- Consumers of reporting API find user profile data appended to form responses #1147
  - New `logstash` module for installations that want to use logstash to migrate data to an Elastic Search instance.
  - Enable by adding `logstash` to the list of modules in `config.sh`, then clear reporting caches `docker exec -it tangerine bash; cd /tangerine/server/src/scripts; ./clear-all-reporting-cache.js;`.  You will find new `<groupName>-logstash` databases in CouchDB that you can configure logstash to consume.
- Upload Tokens instead of upload usernames and passwords. 
  - In your `config.sh` change `T_UPLOAD_TOKEN` to a secret phrase and then in existing groups add that to `app-config.json` as an `"uploadToken"` property and `uploadUrl` to `serverUrl` but without the username and password and `upload/<groupName>`. For example, `"uploadUrl": "http://uploader:password@foo.tangerinecentral.org/upload/foo"` would become `"serverUrl":"http://foo.tangerinecentral.org", "groupName":"foo", "uploadToken":"secret_foo_passphrase"`.
  - If you not planning on updating clients right away, in `config.sh` set `T_LEGACY="true"` to support the older upload API that those clients expect. When all clients are upgraded, set that variable back to false.
- Editor edits location list for group #982
  - @TODO
- Editor creates, edits, and deletes form responses on the server #1047
- Editor exports CSV of a form for a month of their choosing #1143
- Editor sees user profile form related columns joined to CSV of all forms #1142
- On client, prevent users from editing their own profile.
  - To impact new groups, change `T_HIDE_PROFILE` to `"true"` in `config.sh` .
  - To modify existing groups, change `"hideProfile"` in group level `app-config.json` to `true`.
- Assessor registers on tablet, downloads form responses created on server #1129
  - On device registration, after user creates account, will force user to enter 6 character code that references online account.
  - To impact new groups, change `T_REGISTRATION_REQUIRES_SERVER_USER` to `"true"`.
  - To modify existing groups, change `"registrationRequiresServerUser"` in group level `app-config.json` to `true`.
- Editor updates client user profile on server, Assessor sees updated profile after next sync #1134
  -  On client sync, will result in any changes made to a user profile on the server to be downloaded and reflected on the client.
    - To impact new groups, change `T_CENTRALLY_MANAGED_USER_PROFILE` to `"true"` in `config.sh`.
    - To modify existing groups, change `"centrallyManagedUserProfile"` in group level `app-config.json` to `true`.
- Editor views tangy-timed items_per_minute calculation in the CSV #1100
- `<tangy-location>` can be filtered by entries in the profile by adding attribute `<tangy-location filter-by-global>`. In the editor when editing a `<tangy-location>` you will find a new option "Filter by locations in the user profile?" you can check.
- Advanced forms features (no GUI for these features)
  -  `<tangy-input-group>` can be used to create repeatable groups of inputs. See the demo [here](https://github.com/Tangerine-Community/Tangerine/issues/1055#issuecomment-427451539). 
  - Geofence for v3 #941
    - If you location list has `latitude` and `longitude` properties for each location, you can validate your `<tangy-location>` selection given a geofence in `<tangy-gps>`. See the screenshots [here](https://github.com/Tangerine-Community/Tangerine/issues/941#issuecomment-400778890) and a code example of how to build this in your form [here](https://github.com/rjsteinert/tangerine-forms-for-cyanobacteria-surveillance-at-burlington-vermont-beaches/blob/master/cyanobacteria-surveillance-form/item-1.html).
- Upload incomplete form responses (important for Class module)
  - To modify existing groups, set `"uploadUnlockedFormReponses"` to `true` in `app-config.json`.
- Server Admin clears reporting cache #1064
- Server Admin runs script to update views in databases #962
- Server Admin limits by site or by group the number of form responses uploaded end up in reporting outputs #1155
  - This feature brings two new settings to `config.sh`.
  - Set `T_PAID_MODE` to `"site"` to limit on a sitewide level, use `"group"` to limit on a per group level.
  - Set `T_PAID_ALLOWANCE` from `"umlimited"` to a specific number like `"1000"` to limit form responses that end up in reporting outputs to one thousand. 
  - This mechanism works by marking uploaded form responses as "paid". When you first upgrade to this release, none of your form responses will be marked as paid and will not end up in reporting outputs until they are marked as paid against the allowance. If you want to mark all current uploaded form responses as paid and only mark against their allowance for future uploads, set the allowance to unlimited and after the reporting caches have been built, set the allowance desired and run `./start.sh` again. 
- Optional Modules you can turn on and off in `config.sh` `T_MODULES` list.
  - Note that if you are going to override the default `T_MODULES` list with an additional module such as `class`, don't forget to add modules such as `csv` if you still need them! 
- Reporting outputs (inluding CSVs) include the information about the number of children a location has. #1174

### Known issues
- Memory leak results in `Error: spawn ENOMEM` #886
  - On the server command line run `crontab -e` and then add the following entry to restart the program every 24 hours `0 0 * * * docker stop tangerine; docker start tangerine`.

## 2.0.0 (pre-release)

### User Stories
- As a Tangerine Database admin, I want to control which users have the "Manager" role for creating new groups [#218](https://github.com/Tangerine-Community/Tangerine/issues/218)
- As a Tangerine Editor User, I expect to see timestamps on CSVs down to the second [#223](https://github.com/Tangerine-Community/Tangerine/issues/223)
- As a user, if I end up on a http:// URL I want to be redirected to the https:// version of that URL [#98](https://github.com/Tangerine-Community/Tangerine/issues/98)

### Bugs
- New groups default Client tabs are set up for workflow, should be vanilla tangerine [#230](https://github.com/Tangerine-Community/Tangerine/issues/230)
- When Tangerine is first installed, User1 does not have the required Manager role so groups cannot be created [#229](https://github.com/Tangerine-Community/Tangerine/issues/229)
- School Location Subtest does not render after upgrading from Tangerine 0.4.x to v2.0.0 [#189](https://github.com/Tangerine-Community/Tangerine/issues/189)
- If a group was upgraded from 0.x.x and does not have a media folder, APK generating fails [#186](https://github.com/Tangerine-Community/Tangerine/issues/186)
- Deleting group does not set security correctly on resulting "deleted" database [#227](https://github.com/Tangerine-Community/Tangerine/issues/227)
- Large CSVs fail to generate [#221](https://github.com/Tangerine-Community/Tangerine/issues/221)
- When a new Workflow is created it is missing retrictToRole, reporting, and authenticityParameters [#228](https://github.com/Tangerine-Community/Tangerine/issues/228)
- Ensure /var/log/couchdb exists so CouchDB does not crash [#216](https://github.com/Tangerine-Community/Tangerine/issues/216)

### Technical
- Document how to use SSL with Tangerine [#219](https://github.com/Tangerine-Community/Tangerine/issues/219)
- Things to add to .gitignore [#185](https://github.com/Tangerine-Community/Tangerine/issues/185)
- Clean up build process so client does not need to compile twice [#74](https://github.com/Tangerine-Community/Tangerine/issues/74)

### Upgrade directions
- This is the first release with upgrade scripts so you will need to run all upgrade scripts between the version you started at and this one. 

For example, if you are at Tangerine 0.4.6, then you must run...
```
docker exec -it tangerine-container /tangerine-server/upgrades/v1.0.0.sh
docker exec -it tangerine-container /tangerine-server/upgrades/v2.0.0.sh
```

If you are at Tangerine 1.7.8, then you must run...
```
docker exec -it tangerine-container /tangerine-server/upgrades/v2.0.0.sh
```

## v2.2.0

### User Stories
- As a Site Owner I want to know how many results have been uploaded given arbitrary time period #457

### Technical 
- Refactor start.sh and config.defaults.sh to allow configurable ports and tag #456

### Upgrade direcections
```
docker exec -it tangerine-container /tangerine-server/upgrades/v2.2.0.sh
```




