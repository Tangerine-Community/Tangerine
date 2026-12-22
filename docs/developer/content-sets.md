# Content sets

A content set is a folder of forms and configuration that `create-group` copies into a new group. It is a seed. After the group exists it has no link back to the content set, so changing the content set later never changes existing groups.

For the author view (what to put in the files), see [Content sets](../editor/advanced-form-programming/content-sets.md). This page covers how the server installs one.

## Where content sets live

Content sets are folders under `content-sets/` in the repository. The container sees them at `/tangerine/content-sets/`.

`content-sets/content-sets.json` is the list the server offers when a group is created from the editor or the API. Only `default` is listed.

```json
[
  { "id": "default", "label": "Default content set" }
]
```

The group create endpoint refuses any content set id that is not in this list (400 `Unknown content set`). The `create-group` command line is not restricted this way. See [create-group](#create-group). `content-sets/content-sets-example.json` is a copy of the same list.

## Folder layout

A version 2 content set looks like this. The `default` set follows it.

```text
content-sets/<name>/
  client/
    app-config.defaults.json   required, the base for the group's app-config.json
    forms.json                 required
    <formId>/form.html         forms
    location-list.json, custom-scripts.js, custom-styles.css, reports, ...
  editor/
    index.html                 the dashboard shown in the group's editor
  README.md
  package.json                 local preview with tangerine-preview
```

A version 1 content set has `app-config.json_example` and `forms.json` in its root and no `client/` folder. `create-group` detects the version:

- `app-config.json_example` in the root means version 1. The root is copied into the group's `client/` folder.
- `client/app-config.defaults.json` means version 2. The root is copied over the group folder.
- Neither means the install fails with `Could not detect valid content set`.

## create-group

`create-group` runs inside the container. The source is `server/src/scripts/create-group/bin.js`.

```bash
docker exec tangerine create-group "<label>" [contentSet]
docker exec tangerine create-group --help
```

`contentSet` is one of:

- A folder name under `content-sets/`, for example `default`. It is copied with `cp -r`. Folder names with spaces are fine.
- A git URL ending in `.git`. It is cloned with the SSH key at `data/id_rsa` for private repositories.

Without a content set the group is created from the server's own defaults.

What the command does:

1. Creates the group through `/nest/group/create`, which also runs the modules' `groupNew` hooks.
2. Copies the content set into a temporary folder and detects the version.
3. Copies it over the group folder. It never deletes the folder first, because that would drop what the modules' `groupNew` hooks wrote.
4. Puts back the `forms.json` entries that modules added, because the content set's own `forms.json` replaced the list. The base entries `user-profile` and `reports` are not treated as module entries. `user-profile` is always unlisted.
5. Copies `translations/*.json` into the group.
6. Builds `app-config.json` from `app-config.defaults.json`. The server sets `groupId`, `groupName` and `serverUrl`. Keys named in the defaults file's `overwriteKeys` list (default `uploadToken`) come from the server. The sync keys (`syncCompatibilityMode`, `syncLevel`, `registrationMode`, `reusableEntryCode`, `defaultTrust`, `defaultDirection`) always come from the server, so a content set cannot choose legacy sync for a new group.
7. Writes the default reporting config.

## Install and rollback

`server/src/scripts/create-group/content-set-install.js` holds the helpers `create-group` uses.

- `keepModuleForms(formsPath, createdForms)` adds back the `forms.json` entries that modules installed, except the base `user-profile` and `reports` entries.
- `rollbackGroup(groupId)` undoes a failed create. It removes the group folder, the content link, the `groups` document and the group databases (`''`, `-conflict-revs`, `-devices`, `-accounts`, `-log`, `-reporting`, `-reporting-sanitized`). Each step is tried even if an earlier one fails, and failures are logged.

If anything fails after the group is created, `create-group` prints `removing the half-created group`, rolls back and exits with code 1. You are never left with a broken group.

## Building your own

1. Copy `content-sets/default` to a new folder, or start a git repository with the same layout.
2. Edit `client/forms.json`, the forms and `client/app-config.defaults.json`.
3. Preview locally with [tangerine-preview](../editor/advanced-form-programming/local-content-development.md).
4. Create a test group:

    ```bash
    docker exec tangerine create-group "My test group" my-content-set
    ```

5. To offer it in the editor's create group screen, add `{ "id": "my-content-set", "label": "My content set" }` to `content-sets/content-sets.json`.

Do not put anything in a content set that must stay in sync with a deployed group. Use a module for that. See [Building a module](modules.md).

For local development with a content set see [Local development](local-development.md).
