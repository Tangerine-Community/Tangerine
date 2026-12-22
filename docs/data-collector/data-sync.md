# Data Synchronization

Sync sends the records collected on the tablet to the server and brings down any records this tablet
should hold. Sync often during data collection, at least once a day when the tablet has internet.

Open the Sync page from **Sync** in the bottom bar or in the **⋮** menu. The badge on **Sync** in the
bottom bar shows how many records are waiting to be sent.

<img src="../media/sync-ready.png" alt="The Sync page before a sync: Ready to sync" width="300">

## Sync now

1. Tap **Sync now**. Records sync first, then any files such as photos or audio.
2. Keep the app open while the banner shows **Syncing…**, until it shows **Sync Successful**.

<img src="../media/sync-running.png" alt="The Sync page during a sync" width="300">

<img src="../media/sync-success.png" alt="The Sync page after a successful sync" width="300">

The page shows:

- **Form Records**: **SYNCED** (sent from this tablet), **DOWNLOADED** (received from the server),
  **LEFT TO SYNC** and the percentage **COMPLETE**.
- **Files**: the number of files **PENDING UPLOAD**. Files are permanently removed from the tablet
  after they upload successfully.
- **Automatic Sync**: **Form Responses** is on by default: the app syncs right after you log in, then
  in the background about every 15 minutes, and a few minutes after the tablet comes back online. If
  the server is busy, it waits 10 to 20 minutes before trying again. **Media** is off by default; turn it on to
  send files automatically too.
  Automatic sync never interrupts you while a form is open. While it runs, spinning arrows show in
  the top bar:

    <img src="../media/header-sync-update.png" alt="Top bar with the automatic sync icon" width="300">

- **Syncing Status By User**: tap to see the sync state of each user on this tablet.

## Re-download all records

**Re-download all records** downloads again every record this tablet should hold, starting from zero.
Use it only when your administrator asks you to, for example after a change to which records your
tablet receives. It appears only in groups where tablets also download records.

## When a form record is not uploaded

If the server refuses one form record, the tablet sets that record aside and still sends all the
others. The Sync page then says **Records refused by the server** with the number set aside. A
set-aside record stays on the tablet and is sent again at the next 2 syncs. If it is still refused,
it waits until you edit it or log in again, and then gets 3 more tries. If the server keeps refusing
it, ask your administrator.

When your administrator changes which records your tablet receives, the tablet first sends every
record it can. It then removes all records from the tablet, including set-aside records, and
downloads the new set.

## When a file is not uploaded

Photos, audio and other files upload after the form data. If the server refuses a file, the
number of files waiting on the Sync page shows a red warning sign. Tap the number to see each
refused file and the reason. Refused files stay on the tablet and are tried again on the next sync.

Common reasons:

- **File type not allowed**: the file is not a photo, audio, video or other supported media type.
- **The user is not admitted**: your account is locked, or is still waiting for an administrator
  to approve it. Ask your administrator.
- **Device credential required**: the tablet could not confirm who is signed in. Log out, log in
  again with internet access, and sync.

