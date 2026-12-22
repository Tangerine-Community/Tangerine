# Improved Devices

The Improved Devices page lists the tablets and browsers registered in an improved group and the users who
signed in on each one. Use it to approve users, and to lock or block a user. Who may register, and with
which code, is set in [Sync settings](sync-configuration.md#registration-open-or-closed).

Open it from **Configure → Sync → Improved Devices** or **Deploy → Improved Devices**. Both open the same page.

<img src="../media/improved-devices-list.png" alt="Improved Devices: search, bulk actions and one card per device with its users" width="700">

## What the page shows

For each device:

- the device ID and its type (**Android**, **App**, **Browser** or **WebView**);
- **Last seen**: the last time the device reached the server;
- **Users on this device**: each user who signed in on it.

For each user:

- **Name** and **Status**;
- **Sync scope**: what the user's devices send and receive;
- **Last access** and the number of **Records**.

A user can use more than one device. Lock and Block apply to the user on every device they use. The device
stays usable for other users.

## Search

Type in **Search by device ID or user** to filter the list. **Show or hide users with no device** adds or
removes users who registered but have no device yet.

## User status

| Status | What it means on the tablet |
|---|---|
| **Not confirmed — upload only** | Open group: the user can collect data and upload it, but downloads nothing. |
| **Not confirmed — no upload or download** | Closed group: the user can collect data, but **nothing uploads or downloads until you confirm them**. |
| **Confirmed — upload only** | The user is confirmed, but their sync scope downloads nothing. |
| **Confirmed — upload + download own records** | The user uploads records and downloads only the records they collected. |
| **Confirmed — upload + download by location** | The user uploads records and downloads records at the locations in their sync scope. |
| **Locked — logged out, data kept** | The user is signed out on their next sync. The data on the device stays. |
| **Blocked — logged out, data wiped** | The user is signed out on their next sync and their data on the device is wiped. |

In an Open group, a user never shows **upload + download by location**: the group sends each user only
their own records, so the status reads **upload + download own records** (or **upload only** when own
records is off), whatever locations are saved.

!!! important "Closed group: confirm the user, or their records do not upload"
    In a Closed group the server refuses uploads from a user who is not confirmed, even after they enter
    the group's code (Generic QR). The status reads **no upload or download**. The records are not lost: they
    stay on the tablet, and the sync shows "Sync unsuccessful, please retry." Press **Confirm** on the
    user's row. The records upload on the tablet's next sync. A user who registers with a Personal QR
    code is confirmed at once.

    A user who is not on this page has not reached the server yet. Ask them to log out, log in again with
    internet, and enter the group's code or a personal code when the app asks. Then confirm them here.

## Confirm, Lock and Block

Use the buttons on a user's row, or tick several users and use the buttons at the top of the list to act on
all of them at once. The editor asks you to confirm before it changes anything.

- **Confirm** approves the user. A popup shows the locations the user chose when they registered. Confirming
  gives the user exactly that sync scope. To give a different scope, press **Edit sync scope** in the popup,
  change the scope, then press Confirm again.
- **Lock** signs the user out and keeps their data on the device. Confirming a locked user unlocks them and
  keeps their stored sync scope.
- **Block** signs the user out and wipes their data on the device.
- **Revoke**, on the user's **Sync scope** page, takes the confirmation back. Uploads and downloads stop, and
  the user's records stay on the tablet. In a Closed group nothing syncs until you press **Confirm** again.
  In an Open group the user can upload again, but not download, if they use **Sign in on this device** on the
  tablet's login screen. To keep a user out of an Open group, use **Lock** or **Block**.

The change takes effect on the device the next time it syncs.

## Last sync

Each user row carries a **Last sync** column: when the server last finished a replication for that user.
It is per user, so two teachers sharing one tablet each have their own. The **Last seen** line above the
table stays per device. A sync that failed is not counted, and a synchronisation with nothing to exchange
is: the tablet asked and the server answered. The column reads "never" until that user's first sync after
this release, and tablets still on the old `/db` transport are not stamped.

The Coach digest carries the same figure per school, as counts rather than dates: how many teachers
synced in the last two weeks, how many have not synced for two weeks, and how many never have. A
teacher whose profile carries no school is not counted at any school.

## Export CSV

**Export CSV** at the top of the list downloads the whole page as a spreadsheet, for monitoring who has
registered and how their devices are set up. There is one row per user per device, with these columns:

| Column | What it holds |
| --- | --- |
| `device_id`, `user_profile_id`, `username` | Who and which device |
| `app_version`, `app_tag` | The release the device is running, and its version tag |
| `android_version`, `browser_version`, `webview_version` | What the device reported about itself |
| `last_sync`, `last_access` | When this user last synced, and when the user last used the device |
| `trust_state`, `device_locked` | Whether the user is trusted, and whether the device is locked |
| `roster`, `import_run_id` | Whether the user came from a roster import, and which run |
| `upload_own_records` | Empty when the user follows the group setting |
| `sync_direction`, `locations`, `upload_collected_at` | One entry per location in the user's sync scope, in the same order |
| `record_count` | How many records the user holds |
| `roster_assignments`, `participants_per_assignment` | Active assignments only: archived and closed ones are left out |
| `personal_code_state`, `personal_code_used_at` | `none`, `issued`, `used` or `revoked`, and the date it was used |

The columns are a fixed list. A registration code, a sync credential or any other field held on the
underlying records is never written to the file, whatever those records carry. The export needs the same
permission as the page itself.

## See also

- [Sync settings](sync-configuration.md): Open or Closed registration, and registration codes
- [Registration and login](../../data-collector/registration.md): what the user sees on the tablet
- [User management](user-management.md)
- [How improved sync works](../../developer/improved-sync.md#configuration-what-is-set-where)
