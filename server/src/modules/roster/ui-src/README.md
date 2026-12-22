# roster-import — drop-in editor add-on

Upload a schools / students / teachers file, map its columns, preview exactly what would change, then
apply. Talks only to the `roster` server module's API (`/api/v1/:group/roster/*`) — it never writes
documents or location lists itself, so every rule is enforced in one place and every change is audited.

Phase 1 ships the **Schools** tab. The remaining tabs are stubs that say so rather than pretending.

## Install

```bash
cd content-sets/roster-import/editor
npm install
npm run build            # emits custom-scripts.js (+ .map) — both are committed
```

Then copy `editor/` into the group's content:

```
<group>/editor/index.html
<group>/editor/custom-scripts.js
```

and make sure the `roster` module is enabled on the server:

```bash
enable-module roster
```

## ⚠️ index.html gets clobbered

Two server scripts overwrite `<group>/editor/index.html`:

- `server/src/scripts/editor-index-update.js`
- `server/src/upgrade/v3.50.1-update.js`

If the add-on disappears from a group after a server upgrade, this is why — re-copy `index.html`. A
proper fix (a dedicated route, or an `alternative-scripts.js` slot that the updaters leave alone) is
tracked in the plan's open items.

## What it does

1. **Upload** — CSV or XLSX, parsed in the browser with SheetJS. Nothing leaves the browser until you
   press a button.
2. **Map** — point each of the API's canonical fields at a column. Unmapped columns can be carried
   through as metadata. Mappings are saved as profiles so the next file of the same shape is one click.
3. **Dry run** — the server computes the whole merge and writes nothing. You see created / updated /
   unchanged counts, and every row that does not fit with **the line number in your file**.
4. **Apply** — only offered when the dry run has no errors.

Row-level problems come back in three classes, and they mean different things:

| | meaning |
|---|---|
| **error** | the row cannot be applied. Fix the file |
| **warning** | applied, but something was assumed — read it |
| **unsafe** | valid, but it has a side effect that needs a different endpoint (e.g. a school change is a transfer). Refused unless explicitly allowed |

Nothing is ever silently dropped: every row is applied or reported, and the server asserts the counts
reconcile before answering.

## Contracts

`docs/roster/` in the repo root. Start with `docs/roster/README.md`; the row schema this add-on produces
is `docs/roster/00-CONTRACT.md`.
