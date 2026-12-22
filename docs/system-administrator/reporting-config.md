# reporting-config.json

A per-group file the reporting pipeline reads while turning form responses into CSV, MySQL and
other outputs.

**Path:** `/tangerine/groups/<groupId>/reporting-config.json`

The file is **optional**. Most groups do not have one. When it is absent the pipeline uses empty
defaults and carries on — no error, no log line.

```json
{
  "exclusions": [],
  "substitutions": {},
  "pii": []
}
```

Read at `server/src/reporting/data-processing.js`, in `processFormResponse`, and handed to every
module subscribed to the `reportingOutputs` hook.

## The three keys

### `exclusions` — array of form ids

Form ids whose responses should produce no reporting row at all.

```json
"exclusions": ["practice-assessment", "form-9b2c1f44"]
```

> ⚠️ The same key name is read from two different places. The `synapse` module takes it from this
> file; the `mysql` and `mysql-js` modules take `exclusions` from the group document in CouchDB, not
> from here. Setting it in this file does not affect the MySQL outputs.

### `substitutions` — map of form id to form id

Used when a form's published definition (`/tangerine/groups/<groupId>/client/<formId>/form.json`)
is missing. Rather than flattening the response with no definition, the pipeline reads the named
substitute's definition instead.

```json
"substitutions": { "retired-form-id": "current-form-id" }
```

Useful when a form was renamed or its definition was never published, and old responses still need
to report correctly.

### `pii` — array of input variable names

Variable names to blank out in the **sanitized** copy of the reporting database.

```json
"pii": ["student_name", "caregiver_phone"]
```

This is a safety net, not the primary mechanism. An input is sanitized if **any** of these hold:

1. the form definition marks the input `identifier`,
2. the input name appears in this `pii` list,
3. the stored response itself carries an `identifier` flag.

So marking an input as an identifier in the editor already sanitizes it. The `pii` list exists for
the case where a form's definition cannot be read at report time — then the name list is all the
pipeline has to go on.

## Creating the file

Nothing creates it automatically. There is no route, no upgrade step, no group-create hook. It is
written by one support script, run by hand on the server:

```bash
cd /tangerine/server
./src/scripts/extract-pii-variables/bin.js <groupId>
```

The script parses every form's HTML for the group, collects the `name` of every element carrying an
`identifier` attribute, unions those names with any `pii` already in the file, and writes the file
back.

It touches **`pii` only**. `exclusions` and `substitutions` are hand-edited — no code writes them.

Re-run the script after marking new inputs as identifiers in a form. It is safe to re-run: existing
entries are preserved, and the result is a set, so nothing duplicates.

## Which modules actually use it

| key | used by |
|---|---|
| `exclusions` | `synapse` only (MySQL modules read their own, from the group document) |
| `substitutions` | `synapse` only |
| `pii` | `synapse` only |

The `csv` and `mysql-js` modules do not read this file. They determine identifiers from the group's
form definitions directly, via `server/src/reporting-identifiers.js`, which scans each form's HTML
for `identifier` attributes and caches the result for 60 seconds per group.

That means **on a host where `synapse` is not in `T_MODULES`, this file has no effect at all.**
Check which modules are enabled before relying on it:

```bash
docker exec <container> printenv T_MODULES
```

## Checking a group's current settings

```bash
docker exec <container> cat /tangerine/groups/<groupId>/reporting-config.json
```

"No such file or directory" is the normal state for a group that has never had the script run.
