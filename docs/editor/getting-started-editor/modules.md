# Turning modules on and off

Modules add features to Tangerine®, such as XLSForm import and export, the Roster or the Form
Library. This page shows how to use the **Modules** page in the editor. For what each module does
and how a system administrator sets it up on the server, see
[Modules](../../system-administrator/modules.md).

## Open the Modules page

1. Sign in to the editor with an account that has the site permission `can_administer_modules`.
2. In the side menu, select **Modules**. The menu item is not shown to other accounts.

The page shows one card per module. Each card has:

- the module's name and its id;
- a status chip (see below);
- what the module does, what it **Needs** and **Where** it shows up in the editor;
- a **?** button that opens the module's section in the administrator guide.

<img src="../media/modules-page.png" alt="The Modules page with a group picker and one card per module" width="700">

## The modules and where they show up

| Module | Kind | Where it shows up |
|---|---|---|
| **CSV export** | System | **Data → Download Data/Exports** (Request Spreadsheets) |
| **MySQL export** | System | Outside the editor, in MySQL |
| **Integration** | System, also turned on per group | **Data → Modules → Integration**; a digest card on coach tablets |
| **Roster** | Group | **Data → Modules → Roster** |
| **XLSForm** | Group | **Author → XLSForm interoperability** |
| **Form Library** | Group | **Author → Form Library** |

A module's card appears only to users whose role holds that module's permission. See
[User management](user-management.md#group-permissions).

## Read the status

| Chip | Meaning |
|---|---|
| **System · On** / **System · Off** | A system module (CSV export, MySQL export, Integration). It is set in the server configuration, not on this page. Ask your system administrator to change it. |
| **Enabled** / **Disabled** | A group module, for the group chosen at the top of the page. No chip shows until you choose a group. |
| **Site default** | The module is turned on in every new group automatically. |

## Turn a module on or off for one group

1. Choose the group in the **Group** list at the top of the page.
2. On the module's card, select **Enable for this group** or **Disable for this group**.

A message at the top of the page confirms the change. Users of that group may need to reload the
editor to see the new menu items. If the message says **server restart required**, the module works
only after the server restarts.

Enabling gives the module's permissions to the group's Admin role. Disabling takes them back from
every role in the group. If you enable the module again, only the Admin role gets them back; give
them to other roles again on the group's roles page.

## Turn a module on or off for every group

- **Enable for all groups** turns the module on in every existing group and makes it a
  **site default**: every group created later gets it too, with its permissions given to the
  group's Admin role.
- **Disable for all groups** turns the module off in every group and removes the site default.

The message at the top says in how many groups the change worked, for example *enabled for 12/12
groups*. These buttons are not shown on system modules.

## Integration

Integration is a system module that is also turned on per group. Its manifest declares it as an
`extension` module, run by its own worker container. When your system administrator
has set up its worker, its card offers **Enable for this group**. Use it only in the group that
receives the digests.

## If enabling does not work

- **blocked, needs** followed by a module name: turn that other module on first, then try again.
- **failed**: the server refused the change. Check the card's **Needs** line and ask your system
  administrator.

## See also

- [Modules](../../system-administrator/modules.md), for system administrators
- [User management](user-management.md)
- [Roster](roster.md)
- [XLSForm interoperability](xlsform-interoperability.md)
