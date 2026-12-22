# Sync sessions

A sync session is the handshake a device makes with the server before it replicates. The client starts it in `client/src/app/sync/sync-couchdb.service.ts` and the server answers in `server/src/modules/sync/services/sync-session/sync-session-v2.service.ts`.

!!! warning "Legacy"
    This page describes the legacy device-token path. Groups on improved sync use a per-user bearer token and replicate through the sync proxy, and the server issues them no CouchDB credential. See [How improved sync works](improved-sync.md).

## Legacy device path

The client sends the device token in the URL of a GET request.

```ts
const syncSessionInfo = <SyncSessionInfo>await this.http.get(
  `${syncDetails.serverUrl}sync-session-v2/start/${syncDetails.groupId}/${syncDetails.deviceId}/${syncDetails.deviceToken}`
).toPromise()
```

The server verifies the token and returns a `SyncSessionInfo`:

| Field | Meaning |
|---|---|
| `syncSessionUrl` | A credentialed URL on `/db/<groupId>` used for replication. Present on the legacy device path only. |
| `deviceSyncLocations` | The sync locations of the device. They scope what the device pulls. |

The improved path adds optional fields such as `syncCreatedByMe`, `createdByUserId`, `collectedAtLocations`, `pullOwnRecordsOnly` and `accessRevision`.
