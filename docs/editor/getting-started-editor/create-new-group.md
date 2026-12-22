# Creating a New Group

A group holds one data collection effort: its forms, location list, users and releases. Create a group
for each project, or for each round of a project, such as a baseline and an endline.

<img src="../media/groupCreation.png" alt="The group listing page" width="570">

## Who can create a group

Only accounts with the sitewide permission `can_create_group` see the **+** button. A site administrator
grants it on the **Users** page. See [User management](user-management.md).

## Create the group

1. On the group listing page, click the **+** button in the bottom right corner.

    <img src="../media/plusButton.png" alt="The + button" width="30">

2. Type the **Group Name**.
3. Choose a **Content Set**. The list offers only **Default content set**.

    <img src="../media/content-sets-dropdown.png" alt="The Content Set list" width="300">

4. Click **Submit**.

    <img src="../media/newGroupname.png" alt="The New Group form" width="450">

The editor shows **Creating new group...**, then **New Group created; forwarding you shortly...**, and
opens the new group.

<img src="../media/new-group-home.png" alt="The home page of a new group: Author, Data, Configure and Deploy" width="570">

## What a new group contains

The default content set gives the group:

- five forms, described below;
- a sample location list with **District 1** and **District 2**, each with two schools.

A new group also starts with:

- **Improved** sync, with **Open** registration: anyone can register on a tablet and only sends records.
  See [Sync settings](sync-configuration.md).
- every module the site administrator made a **site default**. See [Turning modules on and off](modules.md).

To build a group from another content set, see [Content Sets](../advanced-form-programming/content-sets.md).

## The forms in a new group

Select **Author**, then **Forms**.

<img src="../media/new-group-forms.png" alt="The Forms page of a new group: User Profile, Example EGRA and Example EGMA are active; Reporting Dashboard and About are archived" width="700">

| Form | Section | In the tablet's form list | Can be deleted |
|---|---|---|---|
| **User Profile** | Active Forms | No | No |
| **Example EGRA** | Active Forms | Yes | Yes |
| **Example EGMA** | Active Forms | Yes | Yes |
| **Reporting Dashboard** | Archived Forms | No | No |
| **About** | Archived Forms | No | No |

Modules can add forms of their own. For example, the class module adds the Teach forms.

User Profile, Reporting Dashboard and About are part of the app. The tablet opens them from its own
screens, so they are marked **Unlisted** and do not appear in its form list. You can edit all three.

### User Profile

The form that describes the person who uses the tablet. Each user fills it in once, when they register,
and can change it later from **Manage Profile** in the tablet's menu.

It starts with two required questions, **First name** and **Last name**. Add what your project needs to know
about its data collectors, such as a role, a phone number or a school. The answers are added to every record
the user collects, so you can group the exported data by them. See
[User Profile Metadata](downloading-your-data.md#user-profile-metadata).

<img src="../../../data-collector/media/user-profile.png" alt="The User Profile form on a tablet, here with a location question added" width="300">

### Reporting Dashboard

The report behind the **Reports** button in the tablet's bottom bar. It shows charts of the forms collected
on that tablet, for the year, month and form picked at the top. It works offline and reads only the records
on the tablet. It is not a form to fill in, and it saves no records.

<img src="../../../data-collector/media/report-cards-portrait.jpg" alt="Reports on a tablet" width="300">

- It stays under **Archived Forms**. The **Reports** button works all the same.
- In a group with the class module, **Reports** opens the Teach reports instead.
- For charts of the data from all tablets, use the
  [Data Dashboard](downloading-your-data.md#the-data-dashboard) in the editor.

See [Reports](../../data-collector/data-collector.md#reports) for how to use it on the tablet.

### About

The page behind **About** in the tablet's menu. It starts with a short text about Tangerine. Edit it to add
your own text, such as the purpose of the project or who to call for help.

It stays under **Archived Forms**, and the menu item works all the same. To remove the menu item, set
`hideAbout`. See [Configuration](../advanced-form-programming/configuration.md).

### Example EGRA and Example EGMA

A sample reading assessment and a sample mathematics assessment. Try them on a tablet, copy them as a start
for your own forms, or delete them.

## See also

- [Creating a New Form](create-new-form.md)
- [Sync settings](sync-configuration.md)
- [User management](user-management.md)
