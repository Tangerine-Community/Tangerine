/**
 * A module's group permissions follow its enablement (owner 2026-11-24): a group's Admin role gets them
 * when the module is enabled for that group -- per-group enable, site-wide enable, group creation, and
 * the v3.50.3 upgrade for existing groups. Disabling takes them back from every role in that group.
 */
const { collectPermissions } = require('./manifest.js')
const { mutateGroupDoc } = require('../util/mutate-group-doc.js')

/** The group permissions the given modules declare. */
const modulePermissionsOf = (moduleIds) => collectPermissions(undefined, moduleIds).group

/** The group doc with `grant` added to the named roles (any case), or null if unchanged. */
function grantToRoles (group, roleNames, grant) {
  if (!group || !Array.isArray(group.roles)) { return null }
  let changed = false
  const roles = group.roles.map(role => {
    if (!role || !roleNames.includes(String(role.role).toLowerCase())) { return role }
    const permissions = role.permissions || []
    const missing = grant.filter(p => !permissions.includes(p))
    if (!missing.length) { return role }
    changed = true
    return { ...role, permissions: [...permissions, ...missing] }
  })
  return changed ? { ...group, roles } : null
}

/** Give one group's Admin role what `moduleIds` declare. A module that declares none writes nothing. */
async function grantAdminModulePermissions (groupsDb, groupId, moduleIds) {
  const grant = modulePermissionsOf(moduleIds)
  if (!grant.length) { return }
  await mutateGroupDoc(groupsDb, groupId, (doc) => {
    const updated = grantToRoles(doc, ['admin'], grant)
    if (updated) { doc.roles = updated.roles }
  })
}

/** The group doc with `revoke` removed from every role, or null if unchanged. */
function revokeFromRoles (group, revoke) {
  if (!group || !Array.isArray(group.roles)) { return null }
  let changed = false
  const roles = group.roles.map(role => {
    const permissions = (role && role.permissions) || []
    if (!permissions.some(p => revoke.includes(p))) { return role }
    changed = true
    return { ...role, permissions: permissions.filter(p => !revoke.includes(p)) }
  })
  return changed ? { ...group, roles } : null
}

/** Take what `moduleIds` declare back from every role of one group. A missing group doc is a no-op. */
async function revokeModulePermissions (groupsDb, groupId, moduleIds) {
  const revoke = modulePermissionsOf(moduleIds)
  if (!revoke.length) { return }
  try {
    await mutateGroupDoc(groupsDb, groupId, (doc) => {
      const updated = revokeFromRoles(doc, revoke)
      if (updated) { doc.roles = updated.roles }
    })
  } catch (e) {
    if (e.status !== 404) { throw e }
  }
}

module.exports = { modulePermissionsOf, grantToRoles, grantAdminModulePermissions, revokeFromRoles, revokeModulePermissions }
