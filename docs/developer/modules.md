# Building a module

A module adds a feature to Tangerine from one self-contained folder under `server/src/modules/<id>/`. The folder holds what the module is, the permissions it adds, the menu cards it contributes, the editor UI it serves and its server hooks. Nothing is copied into a content set or rendered in an iframe.

For how administrators turn modules on, see [Modules](../system-administrator/modules.md).

## Existing modules

| Folder | Manifest | Notes |
|---|---|---|
| `csv` | yes, `kind: system` | CSV export. Hooks only. |
| `mysql-js` | yes, `kind: system` | MySQL export. Hooks only. |
| `integration` | yes, `kind: system` | Needs `T_INTEGRATION_CONTAINER=true`. Enabled per group. |
| `roster` | yes | Manifest, served UI and hooks. The worked example below. |
| `form-sharing` | yes | Form Library. |
| `xlsform` | yes | XLSForm import and export. |
| `case` | yes, `listable: false` | Legacy, to be upgraded. |
| `class` | no | Legacy hooks module. |
| `sync`, `sync-custom`, `sync-protocol-2` | no | Legacy sync, do not extend. |
| `logstash`, `mysql`, `dat-output`, `rshiny`, `synapse` | no | Legacy hooks modules. |

A folder without `manifest.json` loads as `{ id, legacy: true }`. It still runs if listed in `T_MODULES`, but it cannot be enabled per group, has no menu cards and is not listed on the Modules page.

## Folder layout

```text
server/src/modules/<id>/
  manifest.json      identity, permissions, menus, UI entry
  index.js           server hooks (optional)
  ui/index.html      the editor UI the module serves (optional)
  ui/*.js ui/*.css   its bundle and assets (optional)
```

Only `manifest.json` is required for a new module. `index.js` is needed for hooks. `ui/` is needed to serve a screen.

## The manifest

This is `server/src/modules/roster/manifest.json`, shortened.

```json
{
  "id": "roster",
  "version": null,
  "type": "system",
  "runtime": "hooks",
  "requires": { "core": "*" },
  "provides": ["roster"],
  "uses": [],
  "permissions": { "group": ["can_view_roster", "can_import_roster"], "sitewide": [] },
  "permission": "can_view_roster",
  "ui": "ui/index.html",
  "sections": [
    { "slot": "data", "group": "Modules", "label": "Roster",
      "link": "/editor-modules/{groupId}/roster/index.html", "permission": "can_view_roster" }
  ],
  "name": "Roster",
  "description": "Import schools, students, teachers, classes and assignments from spreadsheets.",
  "needs": "Users need the can_import_roster permission.",
  "where": "Data and Configure menus > Roster",
  "help": "roster"
}
```

| Field | Meaning |
|---|---|
| `id` | The folder name. The loader forces it to the folder name. Used in `T_MODULES` and as a document id segment, so use a plain slug. |
| `version` | Module version or `null`. Stored in the group registry on enable. |
| `type` | `"system"` for a module shipped in the image. |
| `runtime` | `"hooks"` or `"nest"`. A `nest` module cannot be hot-added, so enabling it reports `restartRequired`. |
| `requires` | Dependencies, `{ name: semverRange }`. |
| `provides` | Capability names this module offers. |
| `uses` | Capabilities it needs from other enabled modules. Enabling is blocked until they are provided. |
| `permissions` | Permissions the module introduces, `group` and `sitewide`. |
| `permission` | The permission that gates the module's UI route. |
| `ui` | Entry HTML, relative to the module folder. Only `ui/` is ever served. |
| `sections` | Menu cards: `slot` (`data`, `configure` or `author`), optional `icon`, `group`, `label`, `link` (`{groupId}` is substituted), `permission`, optional `priority`. |
| `name`, `description`, `needs`, `where` | Text on the module's card on the Modules admin page. |
| `help` | A help id. See [Help links](#help-links). |
| `kind` | `"system"` for a module set by server configuration. It has no per-group Enable buttons. |
| `switch` | System modules: the env var that turns the module on. Without it the module is on when listed in `T_MODULES`. |
| `perGroup` | System modules: `true` when the module is still enabled per group once on. |
| `listable` | `false` hides a working module from the Modules admin list. |
| `homeUrl`, `priority` | A module may declare the app landing URL. The highest `priority` wins. |

## How the platform reads a module

| File | Job |
|---|---|
| `manifest.js` | Reads `manifest.json` with plain `fs` and never requires the module. Exports `readManifest`, `manifestsFor`, `resolveHomeUrl`, `collectSections`, `listAvailableManifests` and `collectPermissions`. |
| `module-registry.js` | Per-group `module-registry` document in the group database. Records `modules` (enabled for this group) and `disabled` (per-group opt-outs). |
| `group-enable.js` | `enableModuleForGroup` and `enableModuleForAllGroups`. Order is fail-closed: unmet prerequisites write nothing, then install, then the permission grant, then the registry marker. |
| `site-module-defaults.js` | The `_local/site-module-defaults` document in the `groups` database. Every new group gets these modules enabled. A system or legacy module is skipped. A failing module is logged and never stops group creation. |
| `module-permissions.js` | Gives the group's Admin role the module's group permissions on enable. Disabling removes them from every role in that group. |
| `enable.js` | `planEnable`: already enabled, restart required, missing `uses`. |
| `module-status.js` | Works out `kind`, on/off and `perGroup`. Refuses per-group enable of a system module (409 `SYSTEM_MODULE`) and of a per-group module whose switch is off (409 `NEEDS_SERVER_SETUP`). |
| `index.js` | `TangyModules`. Loads the modules in `T_MODULES` and runs hooks. |

The UI route is `GET /editor-modules/:groupId/:moduleId/*` in `server/src/routes/module-ui.js`. It checks group membership, enforces `manifest.permission` and serves files from `ui/` only. Shared screen helpers are served at `/editor-modules/shared/ui-helpers.js` and exposed as `globalThis.TangerineModuleUi`.

The editor menus come from `GET /api/:groupId/modules`, which returns the manifests of the group's enabled modules.

## Permissions

Permissions in `permissions.group` and `permissions.sitewide` are merged into the platform permission list on load. Do not edit `permissions-list.js`. When a module is enabled for a group, the group's Admin role receives its group permissions. A section card shows only to users who hold the card's `permission`.

## Hooks

Hooks live in `index.js` under `module.exports.hooks`. The hooks the server calls are:

| Hook | When |
|---|---|
| `boot` | Server start. |
| `groupNew` | A group is created, or the module is enabled for a group. Receives `{ groupName, groupId, appConfig }`. |
| `disable` | The module is disabled for a group. |
| `declareAppRoutes` | Route registration. Receives `{ app, tangyModules }`. |
| `clearReportingCache` | Reporting cache is cleared for groups. |
| `reportingOutputs` | A response is processed for reporting. |
| `csv_flatFormReponse`, `mysqljs_flatFormResponse`, `flatFormResponse` | Let a module add columns to a flattened response. Spelled as the code spells them. |

`hook(name, data)` runs the hook on every module in `T_MODULES`. `hookOne(moduleId, name, data)` runs it on one module, loading it on demand if only a group enabled it. `hookAvailable` runs it on every installed module with a manifest.

A minimal hooks module:

```js
module.exports = {
  name: 'my-module',
  hooks: {
    groupNew: async function (data) {
      const { groupId } = data
      // per-group setup here
      return data
    }
  }
}
```

Return the `data` object. Log failures loudly. A module that swallows an error in `declareAppRoutes` ships a feature that is silently absent.

## Help links

Set `"help": "<id>"` in the manifest to show a **?** link on the module's card. The link points to `https://docs.tangerinecentral.org/help/<id>/`. Each id needs a redirect in the `redirect_maps` table of `mkdocs.yml`:

```yaml
help/roster.md: editor/getting-started-editor/roster.md
```

`server/src/modules/help-links.spec.js` fails if a help id used by a manifest or an editor template has no redirect, if the target page is missing, or if the `#anchor` does not match a heading. Help ids are never renamed once shipped.

## Enabling a module

- **Instance-wide.** List the id in `T_MODULES` in `config.sh` and restart. This is required for system modules.

    ```bash
    T_MODULES="['csv','roster']"
    ```

- **One group.** Use the Modules page in the group, or `POST /api/:groupId/modules/:moduleId/enable`. Disable with `DELETE /api/:groupId/modules/:moduleId`. Both need `can_administer_modules`.
- **Every group.** `POST /api/modules/:moduleId/enable-all` also adds the module to the site defaults, so new groups get it. `disable-all` opts every group out and removes the default. Both refuse system modules.

A group runs `(T_MODULES ∪ registry.modules) − registry.disabled`. The `disabled` list lets one group turn off a module that is on for the whole instance.

## Steps to add a module

1. Create `server/src/modules/<id>/manifest.json` with `id` equal to the folder name. Start from the roster manifest and cut what you do not need.
2. Declare permissions, a UI under `ui/` and sections if the module has a screen. Keep the group id in the URL path.
3. Add `index.js` with the hooks you need.
4. Add a `help` id and its `mkdocs.yml` redirect, and write the docs page.
5. List the module in `T_MODULES`, or enable it per group, and restart.
6. Test.

## Testing

Server specs run with Jest from `server/`. See [Testing](../TESTING.md).

- Add a spec for the manifest shape, next to `manifest.spec.js`.
- Add specs for the UI route that prove both cases: a user with `permission` is admitted, a user without it gets 403.
- For module state use the same injected-database pattern as `module-registry.spec.js` and `group-enable.spec.js`.
- Run `help-links.spec.js` after adding a help id.
