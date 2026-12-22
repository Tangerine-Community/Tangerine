# Editing the Form

The form editor lists the sections of a form. Each section is one screen on the tablet and holds one or
more items. The user scrolls through a section's items and moves between sections with **Next** and
**Back**.

<img src="../media/editForm.gif" alt="The form editor with its sections" width="570">

## Form buttons

- **Form Title**: the name shown in the form list.
- **Edit HTML**: shows the HTML behind the form. Edit it with care.
- **Preview**: shows the form as it is now. Nothing you enter in the preview is saved.
- **Save**: saves the form. It also checks for duplicate variable names and warns you if it finds any.
- **Advanced**: opens the advanced settings (below).
- **Add section**: adds a new section at the end of the form. See
  [Adding Sections and Questions](add-sections.md).

## Advanced settings

Click **Advanced** to open these settings:

<img src="../media/form-advanced-settings.png" alt="The advanced settings of a form, with two cycle sequences" width="570">

- **Unlisted**: hides the form from the form list on the tablet.
- **Record response times**: saves three times with every answer: when the question was first shown, first
  answered and last answered. Each has its own column in the CSV. When it is off, no times are saved. See
  [Common settings](input-types.md#common-settings).
- **Fullscreen**: five settings. See [Fullscreen settings](#fullscreen-settings).
- **Cycle Sequences**: the orders in which the sections run. See [Cycle sequences](#cycle-sequences).
- **on-open logic**, **on-change logic**, **on-submit logic** and **on-resubmit logic**: code that runs
  when the form opens, when an answer changes, when the form is submitted, and when a submitted form is
  submitted again. Use on-change to show or hide whole sections.

### Fullscreen settings

In fullscreen the form fills the screen and the app's top bar is hidden, so a child sees only the form.

- **Open in fullscreen mode**: the form opens in fullscreen.
- **Use fullscreen mode without blocking control to the menu**: the form fills the app's page without
  using the tablet's own fullscreen.
- **Allow switching in and out of fullscreen mode**: shows a button in each section to enter and leave
  fullscreen. Without it, the form has no button to leave.
- **Navigation alignment in fullscreen mode**: puts **Back** and **Next** at the **Top** or the **Bottom**
  of the screen while in fullscreen.
- **Number of clicks required to exit fullscreen mode**: how many times the user taps the exit button before
  fullscreen closes. Set 3 or more so that a child does not leave it by accident.

A form that uses fullscreen cannot be shown in **Preview**. Test it on a tablet.

### Cycle sequences

Use cycle sequences to change the order of the sections from one form to the next, for example so that not
every child starts with reading. Each line is one order. Every new form on a tablet takes the next line, and
after the last line it starts again from the first.

How to write them:

- Use the position of each section in the form: the first section is 1, the second is 2, and so on.
- Separate the numbers with commas and **no spaces**: `1,2,3`, not `1, 2, 3`.
- **List every section of the form on every line.** A section missing from a line is skipped when that
  line is used.
- Update the lines whenever you add, delete or move a section.

The examples use a form with six sections: 1 is the consent, 2 and 3 are EGRA (reading), and 4, 5 and 6 are
EGMA (math).

**Half start with EGRA, half with EGMA.** Two lines:

```
1,2,3,4,5,6
1,4,5,6,2,3
```

The first child does EGRA then EGMA, the second does EGMA then EGRA, and the third does EGRA first again.

**About 70% start with EGRA, 30% with EGMA.** Three lines, two with EGRA first and one with EGMA first:

```
1,2,3,4,5,6
1,2,3,4,5,6
1,4,5,6,2,3
```

Three lines give 67% and 33%. For exactly 70% and 30%, write ten lines: seven with EGRA first and three with
EGMA first.

!!! note
    Each tablet keeps its own place in the list, so the shares come out only over many forms per tablet.

## Print the form

You print from the form list, not from the form editor. On **Author → Forms**, click the print icon beside
the form and choose one:

- **Print Content**: the form as a paper copy, with its settings and logic.
- **Print Metadata**: the variables and their answer values, to read the CSV.
- **Print Form Stimuli**: the items of the grids, as sheets to show the child.

<img src="../media/form-print-menu.png" alt="The print menu beside a form: Print Content, Print Metadata and Print Form Stimuli" width="570">

See [Form Actions](create-new-form.md#form-actions) for what each printout holds.

## Section actions

Each section row has these controls:

- **Drag handle**: drag the row to move the section. The order of the rows is the order of screens on
  the tablet.
- **Copy** <img src="../media/copyButton.png" alt="Copy icon" width="30">: copies the section and renames
  its variables. The logic inside the copy keeps the old names. Read the warning in
  [Skip logic](skip-logic.md) before you use the copy.
- **Edit** <img src="../media/editButton.png" alt="Edit icon" width="30">: opens the section to add and
  change items.
- **Delete** <img src="../media/deleteButton.png" alt="Delete icon" width="30">: deletes the section.

## When a save fails

Only one person can edit a form at a time. If someone else has the form open, a banner names them and
your changes are not saved. If someone else saved the form after you opened it, the editor shows
**Your changes were not saved. Someone else saved this form after you opened it.** Reload the page to see
their version, then make your changes again.

## See also

- [Creating a New Form](create-new-form.md)
- [Adding Sections and Questions](add-sections.md)
- [Skip logic](skip-logic.md)
