# Upgrades

## Upgrade scripts run by themselves

Since v3.50.1 the server runs its own upgrade scripts when it starts, before it accepts requests. You run one by hand only when it failed. A release can also have other steps that you must always run by hand: they are at the top of that version in `CHANGELOG.md`.

- Each script runs **once**. A script that has run is recorded and is skipped at later starts.
- Scripts run in version order, each as its own process.
- A script that was already applied by an earlier manual run is detected and recorded, not run again.
- A script that takes longer than 15 minutes is stopped and logged as failed. On a site with many groups this can happen to a healthy script: run it by hand. Set `T_UPGRADE_TIMEOUT_MINUTES` to change this.
- A failing script does not stop the server. The later scripts still run.

For the steps to take around an upgrade (backup, disk space, start), see [Server upgrade instructions](./upgrade-instructions.md). Always read the release notes in `CHANGELOG.md` for steps that apply to your version.

## See what ran

```bash
docker logs tangerine 2>&1 | grep '\[upgrade\]'
```

Each script logs `running`, then `done in N s`. The start ends with a summary such as `[upgrade] 1 ran, 2 detected as already run`.

What has run is stored in the `_local/tangerine-upgrades` document of the `groups` database:

```bash
docker exec -w /tangerine/server tangerine node -e "new (require('./src/db.js'))('groups').get('_local/tangerine-upgrades').then(d => console.log(JSON.stringify(d.ran, null, 1)))"
```

## Retry a failed script

A failure is logged as `[upgrade] FAIL <script>`. The summary line then ends with `FAILED: <script>`.

1. Read the script's output just above the FAIL line and fix the cause.
2. Restart the server. A script that failed is not recorded, so it runs again at the next start.

```bash
docker restart tangerine
```

You can also run one script by hand. Upgrade scripts are safe to run again, and a script run by hand has no time limit. A run by hand is not recorded, so the script runs once more at the next start.

```bash
docker exec -it tangerine node /tangerine/server/src/upgrade/<script>
```

## Upgrades from before v3.50.1

Scripts older than v3.50.1 are not run at start. If you upgrade from an older release, follow the release notes in `CHANGELOG.md` for each version and upgrade one release at a time.

## Limits to upgrades

If testing a pre-v3.8 APK, it will fail to run on v3.8 or higher due to lack of newer Cordova plugins.

## For developers

### Writing a server upgrade script

- Add `server/src/upgrade/vX.Y.Z.js`. The runner picks up files with this name pattern. A release candidate re-run is named `vX.Y.Z-<tag>.js` and runs right after `vX.Y.Z.js`.
- The script must not ask questions and must be safe to run again.
- Exit with code 0 only when every step worked. Any other exit code counts as a failure, and the script runs again at the next start.
- To skip a script that a site may already have had applied by hand, add a detector in `server/src/upgrade/run-pending-upgrades.js`.

### Client updates

A change that each tablet must apply to its own data goes in the `updates.ts` array (`client/src/app/core/update/update/updates.ts`). It runs when the app starts after a new version was deployed.

Be aware that sync-protocol 2 uses a shared database, so do not repeat the same update whenever a different user logs in. The `requiresViewsUpdate` property updates all default user docs, which may put too much load on the tablet when it re-indexes those views.

The following code checks for that scenario and shows how to update a single view:

```
  {
    requiresViewsUpdate: false,
    script: async (userDb, appConfig, userService: UserService) => {
      // syncProtocol uses a single shared db for all users. Update only once.
      if (appConfig.syncProtocol === '2' && localStorage.getItem('ran-update-v3.9.0')) return
      console.log('Updating to v3.9.0...')
      await userDb.put(TangyFormsDocs[0])
      await userDb.query('responsesUnLockedAndNotUploaded')
      localStorage.setItem('ran-update-v3.9.0', 'true')
    }
  }
```
