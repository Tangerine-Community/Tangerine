# Roster: import users, schools, students and classes

The **Roster** loads a school system's people and structure into a Tangerine® group from a spreadsheet,
instead of everyone registering on a tablet one by one.

- **Any group** can use it to create users and their accounts, and to give each user the schools they
  work at.
- **Teach groups** also use it to create classes, put children in them and assign teachers.

Every import shows a preview first. Nothing is written until you press **Apply**.

!!! info "Before you start"
    - The **Roster** module is on for this group. See [Turning modules on and off](modules.md).
    - Your role has **Import roster** (`can_import_roster`).
    - The group's app has been released at least once. The templates in step 1 are built from it.

Open it from the **Roster** card on the group's **Data** page, under **Modules**. The card needs
`can_view_roster`.

<img src="../media/roster-import.png" alt="Roster import with its tabs: Schools, Templates, Students, Teachers, Assignments, Grades and subjects" width="700">

Download the [sample workbook](assets/roster-import-sample.xlsx). It is an invented roster in the shape
this page describes. Every person and school in it is fictional.

## The order

Do the steps in this order. Each one uses what the step before it created.

1. [Generate the templates](#1-generate-the-templates)
2. [Check the location lists](#2-check-the-location-lists)
3. [Import schools](#3-import-schools)
4. [Import users and their accounts](#4-import-users-and-their-accounts)
5. [Import students](#5-import-students-teach) (Teach)
6. [Import assignments](#6-import-assignments-teach) (Teach)

## 1. Generate the templates

An imported record must look exactly like one a tablet would have saved. The importer builds each one
from a **template** made from your group's own forms.

1. Open the **Templates** tab.
2. Press **Generate…** next to each form listed: the user profile, the student registration and the
   class registration.
3. Check the fields it found, then press **Store this template**.

<img src="../media/roster-templates.png" alt="The Templates tab: one row per form with a Generate button" width="700">

<img src="../media/roster-template-store.png" alt="The fields found in the user profile form, with the Store this template button" width="700">

Generate again after you change one of those forms and release the app.

If you skip this step, the import stops with *"No response template stored for form …"*.

## 2. Check the location lists

Everything in the roster hangs off two lists. Edit them under **Configuration → Location lists**.

### The geographic list

Where the schools are, for example `Region → District → School`. Every school code in your files must
be a school in this list. Step 3 can add them for you.

### The class curriculum list (Teach)

Which grades exist, how each grade is split into **groups**, and which subjects each group teaches.
Each subject carries the `formId` of its assessment form.

```
Grade 3
├── Language        (group)
│   └── Language    (subject, formId: form-language-g3)
├── Mathematics     (group)
│   └── Mathematics (subject, formId: form-math-g3)
└── Science         (group)
    └── Science     (subject, formId: form-science-g3)
```

A **group** is one class's worth of teaching inside a grade. Every group of a stream has the same
children, but each group is its own class with its own teacher and its own records. That is how one
teacher takes Grade 3 Mathematics and another takes Grade 3 Language for the same children, without
seeing each other's results.

- **One subject per group** is the usual shape: one class per subject.
- **Several subjects in one group** make one class that holds all of them, taught by the same teachers.
- **Alternative groups** are groups a child is in only one of at a time, for example reading levels. Give
  them the same `exclusiveSet` value. A child's [Starting group](#5-import-students-teach) says which one
  they start in.

The same list feeds both ways a class can be made:

- **A teacher adds a class on the tablet.** After picking a grade, the teacher ticks subjects from all of
  that grade's groups, and the class gets their forms.
- **You import classes** (step 6). Each row names a grade and a group, and the class gets that group's
  forms.

The list file, for the first two groups above:

```json
{
  "locationsLevels": ["Grade", "Group", "Subject"],
  "metadata": { "Subject": [{ "id": "formId_meta", "label": "Form ID", "variableName": "formId", "type": "text" }] },
  "locations": {
    "grade3": { "id": "grade3", "label": "Grade 3", "level": "Grade", "parent": "root", "children": {
      "grade3-language": { "id": "grade3-language", "label": "Language", "level": "Group", "parent": "grade3", "children": {
        "language": { "id": "language", "label": "Language", "level": "Subject", "parent": "grade3-language",
                      "children": {}, "formId": "form-language-g3" } } },
      "grade3-math": { "id": "grade3-math", "label": "Mathematics", "level": "Group", "parent": "grade3", "children": {
        "math": { "id": "math", "label": "Mathematics", "level": "Subject", "parent": "grade3-math",
                  "children": {}, "formId": "form-math-g3" } } }
    } }
  }
}
```

!!! note "A list with no groups"
    A list with only `Grade → Subject` works for the class import too. Leave the group column empty (or
    put `*`); each grade counts as one group, and the editor does not ask for a group column. Your system
    administrator can still convert it to groups, and every existing class keeps working. See
    [Older lists with only Grade → Subject](../../system-administrator/roster.md#older-lists-with-only-grade-subject).

!!! warning "Name the school level School"
    For students and assignments, the level that holds your schools must be named exactly **School**: in
    English, capital S. The other levels can have any name. With `school`, `Escuela` or `École`, students
    import, but no child joins a class in step 6. Set the name before the first import: records keep the
    level name they were saved with.

## 3. Import schools

**Schools** tab, sheet `1SCHOOL`. One row per school.

| School Name | School Reg Number | Region Code | Region | District Code | District |
|---|---|---|---|---|---|
| Hill View Primary | SCH001 | R01 | North Region | D011 | Lake District |
| River Side Primary | SCH002 | R01 | North Region | D012 | Hill District |

`School Reg Number` is the school's code. Every later sheet refers to a school by this code.

1. Choose the file and the sheet. Under **These rows describe**, keep **School**.
2. Check the columns. With this sheet, **Ministry / SIS id** starts on `Region Code`: change it to
   `School Reg Number`. **Parent ministry / SIS id** is `District Code`.
3. [Preview, then apply](#preview-then-apply).

<img src="../media/roster-map-columns.png" alt="The Schools tab: each field with the column of the file it comes from" width="700">

!!! warning "Regions and districts come first"
    The import does not create a missing district: it refuses the school with *"No District with
    sourcedId … exists"*. Add the regions and districts to the location list first, or import them here,
    one level at a time: choose **Region** under **These rows describe**, then **District**, then **School**.
    Use a sheet that lists each region or district **once**; a repeated code is refused.

## 4. Import users and their accounts

**Teachers** tab, sheet `1Teachers`. One row per person **per school**. Use it for teachers, coaches,
supervisors or anyone else who works at schools.

| Emp No | Full Name | Sex | School Reg Number | Phone | username | password |
|---|---|---|---|---|---|---|
| T1001 | Ana Lopez | F | SCH001 | 0700000001 | ana.lopez | *(first password)* |
| T1002 | Ben Okafor | M | SCH001 | 0700000002 | ben.okafor | *(first password)* |
| T1003 | Chen Wei | F | SCH001 | 0700000003 | chen.wei | *(first password)* |
| T1003 | Chen Wei | F | SCH002 | 0700000003 | chen.wei | *(first password)* |

- **`Emp No`** identifies the person. It is matched on every import; names are never matched.
  Chen has two rows, so she works at two schools.
- **Accounts are off by default.** Each person then registers on their own tablet, choosing their own
  username and password, and is matched to their imported profile.
- **To create accounts**, tick the account option and map a `username` and a `password` column. The
  password column is each person's first password, so treat the file as a list of working logins. Everyone
  must change it at first sign-in. After **Apply**, download the first passwords once; they are not kept.
- **Someone already registered on a tablet** is matched and kept, not duplicated.
- **Trust.** Imported users are trusted by default.
- **Add locations to user.** Ticked: each row adds its school to the person's schools. Unticked: the
  schools in the file replace each person's schools.

### What each person downloads

Choose **Sync** for the people in the file:

| Sync | Downloads | Use for |
|---|---|---|
| **Group default** | Whatever the group's sync setting says | Most groups |
| **By location** | Every record at each of the person's schools, for forms set to download by location | Coaches, supervisors, anyone tied to schools |
| **By assignment** | Only the classes they are assigned to in step 6 | Teachers |

A user tied to schools, and not to classes, needs only steps 3 and 4.

## 5. Import students (Teach)

!!! warning "The student form needs a grade and a section"
    The student registration form must have two inputs named exactly `grade` and `section` (the stream).
    The standard Teach form does not have them. Add both as text inputs in the form editor and release the
    web app. Then generate and store the student template again (step 1). Without them, students
    import, but no child joins a class in step 6.

**Students** tab, sheet `1Students`. One row per child.

| First Name | Surname | Sex | Reg/SIS No | Grade | Stream | Date of Birth | School Reg Number |
|---|---|---|---|---|---|---|---|
| Eva | Morris | F | S5001 | grade3 | A | 2018-01-10 | SCH001 |
| Hugo | Silva | M | S5004 | grade3 | B | 2018-04-13 | SCH001 |
| Jon | Berg | M | S5006 | grade3 | A | 2018-06-15 | SCH002 |

- **`Reg/SIS No`** identifies the child. It is matched on every import.
- **`Grade`** is a grade from the curriculum list.
- **`Stream`** (A, B, C …) says which class of that grade the child is in. A grade can run as many streams
  as it needs.
- **`Starting group`** (optional) is for alternative groups only. It names the group the child **starts
  in**, and the child is assigned there when classes are imported in step 6. After that, teachers move
  children between groups on the tablet, and a re-import does not move them back.

## 6. Import assignments (Teach)

**Assignments** tab, sheet `1Assignment`. One row per teacher per class. The import creates the class if
it does not exist, and assigns the teacher to it.

| School Reg Number | Emp No | Grade | Stream | Group |
|---|---|---|---|---|
| SCH001 | T1001 | grade3 | A | grade3-language |
| SCH001 | T1001 | grade3 | B | grade3-language |
| SCH001 | T1002 | grade3 | A | grade3-math |
| SCH001 | T1002 | grade3 | B | grade3-math |
| SCH001 | T1003 | grade3 | A | grade3-science |
| SCH002 | T2001 | grade3 | A | * |

Read it as: Ana teaches Language to 3A and 3B, Ben teaches Mathematics to both, Chen teaches Science to 3A.
At River Side, Dina teaches every subject to 3A from one class.

- **A class is school + grade + stream + group**, for the school year and term you choose on the screen.
- **`Group`** is a group id or label from the curriculum list. `*` means one class covering every group of
  the grade.
- **Children are never listed here.** Every child whose school, grade and stream match joins every group
  of that stream. With alternative groups, the child joins only their starting group.
- **Two teachers on one class:** two rows with the same school, grade, stream and group.
- Importing a class again with different teachers **replaces** its teachers.
- **`Status`** (optional): `active`, or `inactive` to close the class.

### Children already in a class

A child can already be in another class when the file places her. Choose what happens to her on the
**Assignments** tab:

| Choice | What happens to a child who is already in another class |
|---|---|
| **Leave them where they are** *(default)* | She stays in her classes. Only children in no class yet are placed. |
| **Add them to this class (keep their other classes)** | She joins this class and stays in her other classes. Use this when different teachers teach her different subjects. |
| **Replace with this file's classes** | She leaves every class the file does not give her and joins the one it names. Children the file does not name stay where they are. The preview lists every move before you apply. |
| **Move into this class — New Year (remove from others)** | Her classes become exactly the ones the file lists. Use this only with a full new-year file: a partial file takes her out of every subject it leaves out. |
| **Only tell me** | Lists the children and changes nothing, even when you press Apply. |

To move a child to another teacher's class, use **Replace with this file's classes**. **Add** keeps her in
the old class too.

### New school year

When you import next year's assignments, **New Year: last term's classes** archives the classes of the
earlier year, either at the schools in the file or in the whole group. You can also lock teachers who are
not on the new list. Archived classes disappear from tablets after their next sync; nothing is deleted.

## Preview, then apply

Every tab works the same way.

1. Choose the file and the sheet.
2. Check the column mapping. The importer guesses each column from its header; correct any wrong guess.
3. Press **Preview changes**. Each finding is an **error** (the row is refused), a **warning** (imported, but check
   it) or a **note**.
4. Press **Download problem rows** if you want to fix the file and try again.
5. Press the **Apply** button. The import runs in the background, and the result appears when it finishes.
6. The result then says **Import done — updating access in the background.** The server is working out
   which tablets get the changed records. This can take a few minutes in a large group. When it says
   **Access updated**, tablets get the changes on their next sync. Another import in the same group waits
   until then. A failed or refused import starts no access update.

<img src="../media/roster-preview.png" alt="The preview: two new schools, no errors, and the Apply these changes button" width="700">

<img src="../media/roster-applied.png" alt="The result after applying: two schools were added" width="700">

The **Grades & subjects** tab then lists what was imported and exports it.

## Closed classes on the tablet

After the next sync:

- a closed class disappears from the class list;
- a grade whose classes are all closed disappears from the grade list;
- a grade with one open and one closed class shows only the open one.

An import, a New Year archive or a period close only reaches classes that came from the roster. A class a
teacher added on the tablet is never closed or archived by them. Only that teacher can archive it, under
**Class Settings** on the tablet.

!!! warning "The group must sync both ways"
    A close is made on the server. A group set to upload only never downloads it, so its tablets keep
    showing the class. Set the group to 2-way sync under [Sync settings](sync-configuration.md).

## When it goes wrong

| Message | What to do |
|---|---|
| No response template stored for form … | Do step 1. |
| The curriculum list has no groups (Grade -> Subject), so leave the group empty. | Empty the group column (or put `*`) for that list. |
| Students imported, but the classes have no children | Check that the school level is named [School](#2-check-the-location-lists), that the student form has [`grade` and `section`](#5-import-students-teach), and that school, grade and stream match in both sheets. |
| No imported teacher has the id … | Import the teacher in step 4 first, with the same `Emp No`. |
| This import needs a school year … | Choose the school year on the screen before you preview. |
| School code … is … in the location list, but the file calls it … | The code is right but the name in the file differs. Check which one is correct. |

## See also

- [Set up a Teach group](../../teach/admin-setup.md)
- [Roster reference](../../system-administrator/roster.md): every option, the full rules and the API.
