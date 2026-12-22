# SEF Coach demo kit

For a SEF Teach group plus a Tangerine:Coach group only (SEF form ids and curricula are built in). One command fills a SEF **Teach** group and a **Coach** group with demo data, then writes a CSV of logins.

It creates:

- **Teachers**, one demo school each (`SKDM01`, `SKDM02`, …), with accounts `teacher_01`, `teacher_02`, …
- **Coaches**, with the teachers spread evenly across them, and accounts `coach_01`, `coach_02`, …
- **Students**: 10 per teacher, in 1 Herufi, 2 Herufi, 3 Kusimbua and 4 Kusimbua. They are placed out of Awali by the real
  pass mark (80).
- **Evals**, built from the eval templates that ship with the kit (`sef-eval-templates.json`), so the Teach group can
  start empty. There is one Awali eval per student. Current-group evals all score below 80, so no student passes and
  is then assessed again.
- **Students who are due, not due, and stuck**, for every teacher.
- **Usage records** for every teacher.

Every account's password is `Password.123`, and the forced password change is off.

## Run it

Run it inside the server container, from `/tangerine/server`:

```bash
node src/scripts/sef-coach-demo-kit/demo-kit.js <teachGroupId> <coachGroupId> [options]
```

| Argument | Meaning |
|---|---|
| `<teachGroupId>` | **First:** the Teach (SEF roster) group, e.g. `group-a3a2a054-…` |
| `<coachGroupId>` | **Second:** the Coach group, e.g. `group-7636d0a5-…` |
| `--teachers N` | Number of teachers. Default `50`. |
| `--coaches N` | Number of coaches. Default `20`. Teachers are split evenly, so 50/20 gives 3 or 2 each. |
| `--write` | Actually write. **Without it, the command is a dry run** that only prints what it would write. |
| `--continue` | Finish a run that stopped partway. Skips what already exists, so nothing is duplicated. |
| `--seed N` | Name and score generator. Default `1`. The same seed and counts give the same data. |
| `--out DIR` | Where to write the CSV and manifest. Default: the current directory. |

From the Windows host (Git Bash):

```bash
MSYS_NO_PATHCONV=1 docker exec -w /tangerine/server tangerine \
  node src/scripts/sef-coach-demo-kit/demo-kit.js <teachGroupId> <coachGroupId> --teachers 50 --coaches 20 --write
```

Do a dry run first (leave out `--write`).

Exit codes:

- `0`: done.
- `1`: bad arguments.
- `2`: refused, or a step failed. A partial manifest of what was written is saved.

## Before the first run

- **Teach group: nothing to prepare.** It can be brand new and empty; the eval templates come with the kit.
- **Coach group: needs a user-profile template.** Generate it once, from the editor's roster add-on. Otherwise step 7
  stops with `TEMPLATE_MISSING`. Fix that and re-run with `--continue`.

## After the run

- **Release the Coach app from the editor UI, with a new uuid.** The kit adds the demo schools and teachers to the Coach
  location list. A coach's observation form only filters to the coach's own schools once the released app carries that
  list. Until you release, a coach sees every teacher.
- **No access reconcile is needed.** The kit checks it, and stops if drift remains.
- **Hand out the CSV.**

## Output

Both files are written to `--out`, named `demo-kit-<teachGroupId>-<YYYYMMDDHHmm>`:

- **`.csv`**: `teacher_username,teacher_password,school,coach_username,coach_password`, one row per teacher.
- **`.json`**: a manifest of every document id written.

If an account already existed and was left alone, the run prints
`kept existing accounts (password NOT reset, CSV may be wrong)`. Those users keep whatever password they had.

## Running it again

- **A plain second run refuses if `teacher_01` already exists.** Use `--continue` to finish a stopped run, with the same
  `--teachers`, `--coaches` and `--seed`.
- **There is no reset and no group guard.** The kit writes to whichever two groups you give it, so check the ids.
- **Demo documents carry `demoSeed: "demo-kit"`.** A tablet that re-saves a record can drop that tag.

## Eval templates

`sef-eval-templates.json` holds one real, completed eval per assessment item for the six SEF forms: Awali silabi,
Awali maneno, 1 Herufi, 2 Herufi, 3 Kusimbua and 4 Kusimbua. Each is a `{ response, log }` pair. The kit copies a
template and writes its own student, class, teacher, group, dates and score on the copy.

The templates are scrubbed: no source group, device, user, class or child name travels with them. Only the form's
structure and the item answers remain.

Refresh them only when a SEF form changes. Run this inside the container, against a Teach group that holds real evals
for all six forms (never a demo-kit group), then copy the file back into the repo:

```bash
node src/scripts/sef-coach-demo-kit/extract-templates.js <teachGroupId> --out /tmp/sef-eval-templates.json
```

## Tests

From `server/`:

```bash
npx jest src/scripts/sef-coach-demo-kit
```
