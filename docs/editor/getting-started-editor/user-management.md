# User management

Tangerine® gives each user only the access they need. Sitewide permissions control the whole site; roles
control what a user can do in each group. By default the user1 account can do everything, and it can share
that access with other users.

## The side menu

From the group listing page, the side menu shows:

- **Groups**: the list of groups.
- **Modules**: turn modules on and off. Shown only with the sitewide permission `can_administer_modules`.
  See [Turning modules on and off](modules.md).
- **Users**: the list of users on the site.

## Add user

Open **Users** and press the **+** button at the bottom. Enter the user's details.

<img src="../media/userMan1.png" alt="Adding a user" width="500">

A new user can reach no group until you assign them to one. See
[Assign a user to a group](#assign-a-user-to-a-group).

## Delegate user1/admin roles to other users

To share user1's sitewide responsibilities, click the shield icon next to a username. The sitewide
permissions screen opens.

<img src="../media/userMan2.png" alt="The sitewide permissions screen" width="500">

Grant sitewide permissions with care: they reach every group and every user on the site.

| Permission | What it allows |
|---|---|
| `can_create_group` | Create new groups. |
| `can_view_users_list` | See the list of all users on the site. |
| `can_create_users` | Create new users. |
| `can_edit_users` | Change other users' details and passwords. |
| `can_manage_users_site_wide_permissions` | Grant sitewide permissions to other users. |
| `can_administer_modules` | Open the **Modules** page and turn modules on and off for every group. |

## User roles

Roles are set per group. A new group comes with two roles:

- **Admin**: can do everything in the group.
- **Member**: can open forms and data and download spreadsheets, but cannot change forms or users. Data
  analysts often get this role.

## Assign a user to a group

Open the group, then **Configure → Users and Roles**. Press the **+** button at the bottom right. Type the
username, choose a role, and click **Add User to Group**.

<img src="../media/userMan3.png" alt="Adding a user to a group" width="500">

A changed role, or a changed sitewide permission, applies after the user logs out and logs in again.

## Add a new role

!!! warning
    Roles exist per group. Add a custom role to each group that needs it.

On the **Roles** tab of **Users and Roles**, press the **+** button at the bottom right, tick the
permissions, and click **Add Role**.

<img src="../media/userMan4.png" alt="Adding a role" width="500">

### Group permissions

| Permission | What it allows |
|---|---|
| `can_access_author` | The **Author** page. |
| `can_access_forms` | The **Forms** page under Author. |
| `can_manage_forms` | Create, edit, copy, archive and delete forms. |
| `can_access_media` | The media library under Author. |
| `can_manage_media` | Upload and delete media files. |
| `can_access_data` | The **Data** page. |
| `can_access_dashboard` | The **Dashboard** card on Data. |
| `can_access_download_csv` | **Download Data/Exports** on Data, and **Configure → Data exports**. |
| `can_access_uploads` | **Uploads** on Data. |
| `can_access_mysql_api` | The MySQL export's data API. |
| `can_access_database_conflicts` | **Database Conflicts** on Data, in groups on the legacy sync. |
| `can_access_configure` | The **Configure** page. |
| `can_access_configure_location_list` | **Configure → Location Lists**. |
| `can_access_configure_sync` | **Configure → Sync**. |
| `can_access_security` | **Configure → Users and Roles** and the device password policy. |
| `can_manage_group_users` | Add users to the group and change their roles. |
| `can_manage_group_roles` | Create and change roles. |
| `can_access_deploy` | The **Deploy** page. |
| `can_access_device_users` | **Deploy → Device users**. |
| `can_access_devices` | **Improved Devices**, and **Devices** in groups on the legacy sync. |
| `can_access_releases` | Releases, online surveys and **Configure → App settings**. |
| `can_administer_modules` | Turn modules on and off for this group. |
| `can_administer_couchdb_server` | Direct access to the group's database, used by the conflict tools. |

Modules add their own permissions when they are on:

| Permission | Module | What it allows |
|---|---|---|
| `can_view_roster` | Roster | Open the Roster. |
| `can_import_roster` | Roster | Run roster imports. |
| `can_read_integration` | Integration | Open the Integration screen. |
| `can_configure_integration` | Integration | Change integration pipelines. |
| `can_import_export_forms` | XLSForm | Import and export XLSForm workbooks. |
| `can_view_shared_forms` | Form Library | Browse the form library. |
| `can_copy_shared_forms` | Form Library | Copy library forms into the group. Also needs `can_manage_forms`. |
| `can_manage_form_sharing` | Form Library | Enter or replace the group's library key. |

### Case Module permissions

The Case Module is temporarily not maintained. These permissions apply only to it: `can_access_cases`,
`can_delete_cases`, `can_archive_cases`, `can_unarchive_cases`, `can_archive_events`,
`can_unarchive_events`, `can_archive_forms`, `can_unarchive_forms`, `can_restore_conflict_event` and
`can_access_issues`.

## See also

- [Turning modules on and off](modules.md)
- [Improved Devices](improved-devices.md)
- [Sync settings](sync-configuration.md)
