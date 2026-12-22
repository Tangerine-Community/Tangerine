# Creating a New Instrument/Form

The **Forms** page lists every form in a group. From it you create, edit, print, copy, archive and delete
forms. You need the group permission `can_manage_forms` to change forms.

## Prerequisite: Existing group or create a new Group

Open an existing group, or [create a new group](create-new-group.md). Then select **Author**, then
**Forms**.

<img src="../media/createForm.gif" alt="Opening the Forms page and creating a form" width="570">

The list includes the **User Profile** form. Each user fills it in on the tablet when they register. Its
answers are added to every record in the CSV export. For the other forms a new group starts with, see
[The forms in a new group](create-new-group.md#the-forms-in-a-new-group).

## Create a form

Click the **+** button <img src="../media/plusButton_small.png" alt="The + button" width="30">. The editor
creates a form named **New Form** and opens it in the form editor. Type a new title in **Form Title**, then
click **Save**. See [Editing the Form](edit-form.md).

## Active and archived forms

The page has two sections:

- **Active Forms**: the forms tablets can list.
- **Archived Forms**: forms no longer in use. Their data can still be exported.

Drag a form to change its place in the list. The editor asks **Change order of forms?** before it saves.

## Form Actions

<img src="../media/formActions.png" alt="The action icons beside a form" width="570">

Each form row has these icons:

- **Edit** (pen): opens the form editor.
- **Print**: opens a menu with three choices:
    - **Print Content**: the form as a paper copy, with each question's settings, skip logic, validation
      and hooks written out. The **Only form elements** button shows just the questions; **Full printout**
      brings the rest back.
    - **Print Metadata**: a table of the variables and their answer values. Use it to read the CSV.
    - **Print Form Stimuli**: the items of the form's timed and untimed grids, laid out as stimulus sheets.
- **Copy form to** <img src="../media/copyImage.png" alt="Copy icon" width="30">: copies the form into this
  group or another group.
- **Delete** (trash): removes the form.
- **Archive** <img src="../media/saveImage.png" alt="Archive icon" width="30"> / **Unarchive**
  <img src="../media/archiveImage.png" alt="Unarchive icon" width="30">: moves the form between the two sections.

**Delete** is disabled for the **User Profile**, **Reporting Dashboard** and **About** forms. The first two
also cannot be archived or unarchived.

Archive a form rather than delete it. You can still export the data of an archived form.

<img src="../media/formActions.gif" alt="Using the form actions" width="570">

## Hide a form from the tablet list

A form can stay active but not appear in the tablet's list of forms. Open the form, click **Advanced**, and
tick **Unlisted**. Use it for forms that are filled in by code or opened from somewhere else in the app.

## The form editor tabs

The form editor has these tabs:

- **Form Editor**: sections and questions, edited with buttons. See [Editing the Form](edit-form.md).
- **Text Editor**: the form's HTML.
- **Feedback Editor**: feedback shown after a form. Only Teach groups and Coach groups show this tab.

A form cannot contain an HTML comment (`<!-- -->`). The server refuses the save with
`html_comment_not_allowed`.

## When someone else is editing

Only one person can change a group's form list at a time. While another person has it open, a banner reads
**X is editing forms in this group right now**. You cannot add, reorder or archive forms until they finish.
A form someone else has open shows **Being edited by** and their name.

## See also

- [Editing the Form](edit-form.md)
- [Adding Sections and Questions](add-sections.md)
- [Downloading your data](downloading-your-data.md)
