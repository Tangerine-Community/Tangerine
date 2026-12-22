const { findUserByUsername, USERS_DB } = require('../auth.js')
const DB = require('../db.js')

/**
 * POST /groups/:groupName/addUserToGroup -- add or update a user's membership of ONE group.
 * Always written for the group in the URL (gated on can_manage_group_users there); only role NAMES come from the body.
 */
module.exports = async (req, res) => {
  const groupName = req.params.groupName
  const payload = req.body || {}
  const roles = payload.role && Array.isArray(payload.role.roles) ? payload.role.roles : null
  if (typeof payload.username !== 'string' || !roles || !roles.every(r => typeof r === 'string')) {
    return res.status(400).send({ statusCode: 400, data: 'username and role.roles are required' })
  }
  try {
    const user = await findUserByUsername(payload.username)
    if (!user) { return res.status(404).send({ statusCode: 404, data: 'User not found' }) }
    // auth.js reads a membership stored under `groupName` or the legacy `name`; so does this route.
    const isThisGroup = (g) => g && (g.groupName === groupName || g.name === groupName)
    const groups = Array.isArray(user.groups) ? user.groups : []
    const groupRoles = (await new DB('groups').get(groupName)).roles || []
    // Only roles this group defines: an undefined name grants nothing today and would silently gain
    // whatever a role created later under that name carries.
    const unknown = roles.filter(r => !groupRoles.some(gr => gr && gr.role === r))
    if (unknown.length) {
      return res.status(400).send({ statusCode: 400, data: `Unknown role: ${unknown.join(', ')}` })
    }
    // No role ceiling: can_manage_group_users makes the caller a delegated admin of this group, who may
    // grant any role it defines, themselves included (owner ruling 2026-11-16, audit run-4 #15).
    // One entry for the group, in place of every entry either key named.
    const entry = { groupName, roles: [...new Set(roles)] }
    const index = groups.findIndex(isThisGroup)
    user.groups = index > -1
      ? groups.flatMap((g, i) => i === index ? [entry] : (isThisGroup(g) ? [] : [g]))
      : [...groups, entry]
    const data = await USERS_DB.put(user)
    res.send({ data, statusCode: 200, statusMessage: `User Added to Group ${groupName}` })
  } catch (error) {
    console.error('Could not Add user to Group')
    res.sendStatus(500)
  }
}
