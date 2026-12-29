## Server upgrade instructions

Reminder: Consider using the [Tangerine Upgrade Checklist](./upgrade-checklist.md) for making sure you test the upgrade safely.

!!! note "Upgrade scripts run by themselves"
    Since v3.50.1 the server runs its upgrade scripts at start, once each. You run one by hand only when it failed. Other steps must always be run by hand: they are at the top of the version in `CHANGELOG.md`. See [Upgrades](./upgrades.md).

__Preparation__

Tangerine v3 images are relatively large, around 12GB. The server should have at least 20GB of free space plus the size of the data folder. Check the disk space before upgrading the the new version using the following steps:

```bash
cd tangerine
# Check the size of the data folder.
du -sh data
# Check disk for free space.
df -h
```

If there is **less than** 20 GB plus the size of the data folder, create more space before proceeding. Good candidates to remove are: older versions of the Tangerine image and data backups.
```bash
# List all docker images.
docker image ls
# Remove the image of the version that is not being used.
docker rmi tangerine/tangerine:<unused_version>
# List all data backups.
ls -l ../data-backup-*
# Remove the data backups that are old and unneeded.
rm -rf ../data-backup-<date>
```

__Upgrade__

After ensuring there is enough disk space, follow the steps below to upgrade the server.

1. Confirm there is no active synching from client devices

    Check logs for the past hour on the server to ensure it's not being actively used. Look for log messages like "Created sync session" for Devices that are syncing and "login success" for users logging in on the server.

    ```bash
    docker logs --since=60m tangerine
    ```

2. Stop the containers and back up the data folder

    Stop the containers first, so that no record or file changes during the copy. You need this backup if you have to go back to the previous version.

    ```bash
    # Stop Tangerine and the database.
    docker stop tangerine couchdb
    # Create a backup of the data folder.
    sudo cp -a data ../data-backup-$(date "+%F-%H%M")
    ```

    The site does not answer until you run `start.sh` in the next step.

3. Install the new version of Tangerine

    ```bash
    # Fetch the updates.
    git fetch origin
    # Checkout a new branch with the new version tag.
    git checkout -b <new_version> <new_version>
    # Run the start script with the new version.
    ./start.sh <new_version>
    ```

    If you use NGINX on the same server, create its container again. See [After each start.sh](./tangerine-nginx-ssl.md#after-each-startsh).

4. Check the upgrade scripts ran

    ```bash
    docker logs tangerine 2>&1 | grep '\[upgrade\]'
    ```

    A failed script is logged as `[upgrade] FAIL <script>` and must be run by hand. See [Upgrades](./upgrades.md).

5. Run the manual steps at the top of the version in `CHANGELOG.md`, in order.

6. Test the site before you release the apps again. See [Check that the installation works](./installation.md#check-that-the-installation-works).

__Go back to the previous version__

If the upgrade fails and you cannot fix it, go back to the previous version. The upgrade scripts can change the database, so restore the backup too. Do not start the previous version with the upgraded data.

!!! warning "Records uploaded after the upgrade"
    Records that arrived after the backup are not in the restored site. They stay in the `data-failed` folder, so keep that folder until you have recovered them.

```bash
# Stop Tangerine and the database.
docker stop tangerine couchdb
# Keep the upgraded data and restore the backup.
sudo mv data ../data-failed-$(date "+%F-%H%M")
sudo cp -a ../data-backup-<date> data
# Start the previous version.
git checkout <previous_version>
./start.sh <previous_version>
```
If you use NGINX, create its container again. If you already released apps with the new version, release them again.

__Clean Up__

When the new version works well, remove the previous version of the Tangerine image to free up disk space.

```bash
docker rmi tangerine/tangerine:<previous_version>
```
