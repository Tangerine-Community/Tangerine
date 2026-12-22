const { collectPermissions } = require('./modules/manifest.js')

// Permissions a module INTRODUCES live in that module's manifest (permissions: {group, sitewide}) and
// are merged in below, so roster's can_view_roster / can_import_roster are no longer hand-listed here --
// they register from server/src/modules/roster/manifest.json. Base = the platform's own permissions.
const basePermissions = {
  groupPermissions: [
    'can_access_dashboard',
    'can_access_configure',
    'can_access_configure_sync',
    'can_access_configure_location_list',
    'can_access_security',
    'can_manage_group_users',
    'can_manage_group_roles',
    'can_access_data',
    'can_access_uploads',
    'can_access_download_csv',
    'can_access_mysql_api',
    'can_access_cases',
    'can_delete_cases',
    'can_archive_cases',
    'can_unarchive_cases',
    'can_archive_events',
    'can_unarchive_events',
    'can_archive_forms',
    'can_unarchive_forms',
    'can_restore_conflict_event',
    'can_access_issues',
    'can_access_database_conflicts',
    'can_access_author',
    'can_access_forms',
    'can_manage_forms',
    'can_access_media',
    'can_manage_media',
    'can_access_deploy',
    'can_access_device_users',
    'can_access_devices',
    'can_access_releases',
    'can_administer_couchdb_server',
    'can_administer_modules'
  ],
  sitewidePermissions: [
    'can_create_group',
    'can_view_users_list',
    'can_create_users',
    'can_edit_users',
    'can_manage_users_site_wide_permissions',
    'can_administer_modules',
  ],
};

// The list every consumer reads (auth.js default roles, group.service new-group Admin, the role editor):
// platform base + the permissions each installed module declares, deduped. Computed once at load; the
// modules dir is on disk and read synchronously, the same way the manifest loader reads it.
const dedupe = (arr) => arr.filter((v, i) => arr.indexOf(v) === i);
const modulePermissions = collectPermissions();
const permissionsList = {
  groupPermissions: dedupe([...basePermissions.groupPermissions, ...modulePermissions.group]),
  sitewidePermissions: dedupe([...basePermissions.sitewidePermissions, ...modulePermissions.sitewide]),
};

/** The group permission list for a group running `moduleIds`: platform base + what those modules declare. */
const groupPermissionsFor = (moduleIds) =>
  dedupe([...basePermissions.groupPermissions, ...collectPermissions(undefined, moduleIds).group]);

const getPermissionsList = async (req, res) => {
  return res.status(200).send(permissionsList);
};
module.exports = { permissionsList, groupPermissionsFor, getPermissionsList };
