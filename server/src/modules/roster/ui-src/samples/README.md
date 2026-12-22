# Roster import — sample workbook

`roster-import-sample.xlsx` is a complete, invented roster in the shape the importer reads. Share it
freely: every person in it is generated, so it carries none of the care a real roster file needs.

Regenerate it with:

```bash
node content-sets/roster-import/samples/generate-sample.js
```

The generator is seeded, so the same input produces a byte-identical workbook. If the sample changes, the
shape changed — that is the point.

## What is in it

| sheet | rows | what it is |
|---|---|---|
| `1SCHOOL` | 3 | the schools, with their place in the location hierarchy |
| `1Students` | 200 | the children |
| `1Teachers` | 12 | the teachers, identity only |
| `1Assignment` | 12 | **the join** — which teacher takes which set |

The `1` prefix marks the sheets an import run should read. Real ministry exports arrive carrying older
sheets nobody wants imported, so the convention is worth keeping.

**A "set" is the unit of assignment, and it is not a single class.** A set is one (school, grade, stream) and
covers the whole curriculum ladder for that grade — the placement tests, then every level a child is
promoted through. Ten sets of twenty children here. Three schools, deliberately not symmetrical: two carry
both grades, one carries a single grade, because a sample where every school looks the same hides the case
that breaks importers.

## The columns

**`1SCHOOL`** — `School Name`, `School Reg Number`, then `reg_code`/`reg`, `dicode`/`dic`,
`shekiaid`/`shekia`: the code and label at each level above the school (Region → District → Shehia). Import
schools before anything else; a student stamped with an unknown place cannot be delivered to anyone.

**`1Students`** — `Full Name`, `Sex`, `Reg/SIS No`, `Grade`, `Stream`, `Date of Birth`, `Age`,
`School Reg Number`, `Phone`, plus the same location columns.

**`1Teachers`** — `Emp No`, `Full Name`, `Sex`, `School Reg Number`, `Phone`, plus location columns.

**`1Assignment`** — `School Reg Number`, `Emp No`, `Grade`, `Stream`. Three facts: which school, which
teacher, which class.

## Five things this sample encodes on purpose

**1. `Stream` is required, and the number of streams is open-ended.** Not always two. In this sample the
counts deliberately vary — one school+grade runs `A` only, another `A B`, another `A B C`. Do not assume a
fixed set of stream names or a fixed count. Where a grade runs more than one set, a default placement cannot
guess which one a child belongs to, and guessing puts her in a stranger's register — that is what the column
is for. Where a grade genuinely runs one, the value is still carried rather than inferred.

**2. Grade and subject are NOT on the teacher sheet.** A teacher is matched on `Emp No` alone. Grade and
stream are *assignment* facts and live in `1Assignment`, because a teacher who takes two sets would make any
single grade on her identity record a lie. This is also why there is no teacher column on the student sheet:
nothing records "student X belongs to teacher Y" directly. Student → set, teacher → set, and the
student-to-teacher link is computed from the two.

There is also no group or subject column on `1Assignment`. A set is the whole ladder, so there is nothing to
choose — a child's current group is wherever the last assessment placed her, which is the app's business, not
the file's.

**2b. A set can be shared by several teachers, and two of these are.** Look for
`90010001 / Standard II / A` and `90010001 / Standard III / B`: two rows each, identical but for `Emp No`.
Teachers rotate — one takes a weekend, the next takes the following one — so the sheet is many-to-one by
design. Both teachers cover the whole ladder, which is why a child being promoted never changes who can see
her: she moves *within* the set. Handle this case; it is not exotic.

**3. `Phone` is a text cell, not a number.** A phone number in a numeric cell loses its leading zero on the
way out of a spreadsheet, and the identity form validates `^[0-9]{10}$`, so the value then silently fails to
match. Keep the column formatted as text. Three students have no number at all, because contact detail is
patchy in reality and an importer that has never met a blank cell has not been tested.

**4. `Age` is present as well as `Date of Birth`.** The identity form requires an age and cannot derive one,
so a file carrying only a date of birth leaves a required field empty on every record. Carry both.

**5. `Grade` reads `Standard II`, not `2`.** Your form's grade input will have its own fixed options. The
import screen maps each value in your file to one of the form's options — that mapping is where
`Standard II` becomes whatever the form calls it. Any value left unmapped stops the import rather than being
written as blank.

## What this sample does not settle

The location codes are obviously invented (`R01`, `S001`, `90010001`). Replace them with codes from your own
location list. Codes that look real are codes somebody forgets to replace.

The sample assumes the class a child starts in follows from the assignment plus the group plan's intake
group. Where a deployment needs a child placed in a specific group instead, that is an extra column on the
student sheet, not a change to this shape.
