# Export data from a tablet that cannot sync

**Export Data** saves all the records on the tablet to files. Use it when a tablet has not been able to
sync: send the files to your administrator, who imports them on the server. If the tablet can sync, you
do not need this page: [sync the tablet](data-sync.md) instead.

⚠️ Do not reset the tablet or remove the app until your administrator confirms that the records are on
the server.

## Export the records

1. Open the **⋮** menu, then **Advanced**, then **Export Data**.
2. Tap **Export Data for all users**.

<img src="../media/menu-advanced.png" alt="The Advanced menu with Export Data and Maintenance" width="300">
<img src="../media/export-data.png" alt="The Export Data page" width="300">

- **Android app (APK):** the files are saved in
  `/storage/self/primary/Documents/Tangerine/backups/` on the device.
- **Browser app (PWA):** the browser downloads one file for each user. Pick the folder to save them in.

Send all the files to your administrator. They contain the collected data, so share them only in a safe way.

The **Advanced** menu also has **Maintenance**. It checks that the app may use the camera and location
(**Check Permissions**) and shows the free disk space.

## Copy the files to a computer

You can send the files by email from the folder above, or copy them with the adb Android utilities.

Copying with adb requires the [Android Debug Bridge](https://developer.android.com/tools/adb) installed on the computer. Make sure to add the command `adb` to your executable PATH environment variable. 

Use this command to copy all the exported files.

For MacOS:

```bash
adb pull /storage/self/primary/Documents/Tangerine/backups ~/Desktop/
```

For Windows:

```bash
adb pull /storage/self/primary/Documents/Tangerine/backups %USERPROFILE%\Desktop\
```

## Import the files on the server

This part is for the server administrator.

⚠️ The import works only in groups whose [sync mode](../editor/getting-started-editor/sync-configuration.md#sync-mode)
is **As Is**. In an **Improved** group the server refuses the records, because they must come from the
user's own tablet. Keep the tablet and the files, and fix the sync on the tablet.

1. Copy the `.json` files into the `data/archives` folder of the Tangerine server. Put the files
   directly in that folder, not in subfolders, and remove files from earlier imports.
2. Run the script for the type of app, with the id of the group:

    Android app (APK):

    ```bash
    docker exec tangerine /tangerine/server/src/scripts/import-archieve-v3 <groupId>
    ```

    Browser app (PWA):

    ```bash
    docker exec tangerine import-archives-v2 <groupId>
    ```

3. Check in the editor that the records are there, then tell the user.

Before you import, check these limits:

- **Android app:** the export splits a user's records over several files, and the script skips a file
  that does not hold the user's profile. Before the export, set **Docs per backup file** on the Export
  Data page to more than the number of records on the tablet, so that each user has one file.
- **Browser app:** the script reads only the first 50 documents of each file. Do not use it for a user
  with more records than that.
- A record that is already on the server is replaced by the one in the file.
