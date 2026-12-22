const log = require('tangy-log').log;
const bcrypt = require('bcryptjs');
const DB = require('./db.js');
const USERS_DB = new DB('users');
const GROUPS_DB = new DB('groups');
const { createLoginJWT, setAuthCookie, clearAuthCookie, tokenExpiry } = require('./auth-utils');
const { permissionsList } = require('./permissions-list.js');
const { mutateGroupDoc } = require('./util/mutate-group-doc.js');
const { unavailable, sentUnavailable } = require('./util/couch-docs.js');
const login = async (req, res) => {
  const { username, password } = req.body;
  try {
    // Parameter-injection guard: a JSON body can smuggle an object (e.g. {"$gt":""}) where a string
    // is expected, which would become a Mango operator inside the {username} selector and match users
    // it should not. Credentials MUST be strings.
    if (typeof username !== 'string' || typeof password !== 'string') {
      log.info(`login rejected: non-string credentials`);
      return res.status(400).send({ data: 'Invalid Credentials' });
    }
    if (await areCredentialsValid(username, password)) {
      const permissions = await getSitewidePermissions(username);
      const token = createLoginJWT({ username, permissions });
      // The real credential now travels as an httpOnly cookie (unreadable by JS, so XSS cannot steal
      // it, and Path=/ so downloads carry it). The body still returns the token for backward compat and
      // returns username/permissions/exp so the editor never has to decode the token to render the UI.
      setAuthCookie(res, token);
      log.info(`${username} login success`);
      return res.status(200).send({ data: { token }, username, permissions, exp: tokenExpiry(token) });
    } else {
      log.info(`${username} login fail`);
      return res.status(401).send({ data: 'Invalid Credentials' });
    }
  } catch (error) {
    // The users database could not be read: an outage, not a wrong password. 503 so the editor says so.
    log.error(`${username} login failure: ${error.message || error}`);
    return sentUnavailable(res, unavailable('users_db_unavailable', error));
  }
};

const getSitewidePermissionsByUsername = async (req, res) => {
  try {
    const username = req.params.username;
    const data = await getSitewidePermissions(username);
    res.send(data);
  } catch (error) {
    log.error(`getSitewidePermissionsByUsername: ${error.message || error}`);
    sentUnavailable(res, unavailable('users_db_unavailable', error));
  }
};

const getSitewidePermissions = async username => {
  let sitewidePermissions = [];
  try {
    if (username === process.env.T_USER1) {
      return {
        groupPermissions: [],
        memberships: [],
        sitewidePermissions: [...permissionsList.sitewidePermissions].filter(
          perm => perm !== 'non_user1_user',
        ),
      };
    } else {
      const data = await findUserByUsername(username);
      sitewidePermissions = data.sitewidePermissions || [];
      return {
        groupPermissions: [],
        memberships: groupNamesOf(data),
        sitewidePermissions: [...sitewidePermissions, 'non_user1_user'],
      };
    }
  } catch (error) {
    // Thrown, not answered with EMPTY permissions: a session minted from those is an outage disguised
    // as "this user may do nothing". Callers answer 503.
    log.error(`getSitewidePermissions(${username}): ${error.message || error}`);
    throw error;
  }
};

const findUserByUsername = async username => {
  const result = await USERS_DB.find({ selector: { username } });
  return result.docs[0];
};

// Every group id the user's account doc lists (stable membership set, carried in the token).
// Both `groupName` and `name` count: user docs have stored the id under either key.
const groupNamesOf = (data) =>
  (data && Array.isArray(data.groups))
    ? [...new Set(data.groups.flatMap(g => [g.groupName, g.name]).filter(Boolean))]
    : [];

const areCredentialsValid = async (username, password) => {
  try {
    let isValid = false;
    if (
      username === process.env.T_USER1 &&
      password === process.env.T_USER1_PASSWORD
    ) {
      isValid = true;
      return isValid;
    } else {
      if (await doesUserExist(username)) {
        const data = await findUserByUsername(username);
        // T_USER1 with a wrong password has no user document: a wrong password, not an outage.
        if (!data) { return false; }
        // if user is deleted the login attempt should fail
        if (data.isActive !== undefined && !data.isActive) {
          return false;
        }
        const hashedPassword = data.password;
        isValid = await bcrypt.compare(password, hashedPassword);
        return isValid;
      } else {
        return isValid;
      }
    }
  } catch (error) {
    // A database that cannot be read is not a wrong password: login answers 503.
    throw error;
  }
};

const doesUserExist = async username => {
  try {
    if (await isSuperAdmin(username)) {
      return true;
    } else {
      await USERS_DB.createIndex({ index: { fields: ['username'] } });
      const data = await findUserByUsername(username);
      return data && data.username && data.username.length > 0;
    }
  } catch (error) {
    // Thrown, not answered: "assume the user exists" turned an outage into a 409 "username taken"
    // and a taken-name message in the editor. Callers answer 500 (or refuse the login).
    log.error(`doesUserExist(${username}): ${error.message || error}`);
    throw error;
  }
};
// Login refuses an inactive account (areCredentialsValid); the two re-mint routes must too, or a
// token issued before deactivation keeps renewing itself (audit run-1 #22). Same rule as login:
// only an explicit `isActive: false` counts.
const isDeactivated = async username => {
  if (username === process.env.T_USER1) { return false; }
  const data = await findUserByUsername(username);
  return !!data && data.isActive === false;
};
const isSuperAdmin = async username => {
  return username === process.env.T_USER1;
};

const hashPassword = async password => {
  try {
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    return hashedPassword;
  } catch (error) {
    console.error(error);
  }
};

// Clears the httpOnly session cookie. JS cannot clear an httpOnly cookie itself, so logout must ask
// the server. Always 200 — logging out is idempotent and must never fail the client.
const logout = async (req, res) => {
  clearAuthCookie(res);
  return res.status(200).send({ ok: true });
};

const extendSession = async (req, res) => {
  // The caller is whoever the verified token names. The body `username` the editor sends is ignored:
  // trusting it let any session -- a survey token included -- re-mint itself as T_USER1.
  const username = req.user.name;
  try {
    if (await isDeactivated(username)) {
      return res.status(401).send({ error: 'account_inactive' });
    }
    let permissions;
    if (req.user.groupPermissions.length <= 0) {
      permissions = await getSitewidePermissions(username);
    } else {
      permissions = await getGroupAndSitewidePermissions(username, req.user.groupPermissions[0].groupName);
    }
    const token = createLoginJWT({ username, permissions });
    setAuthCookie(res, token);
    return res.status(200).send({ data: { token }, username, permissions, exp: tokenExpiry(token) });
  } catch (error) {
    // 503, not 500: the editor logs out only on a refusal, and keeps the session through an outage.
    log.error(`extendSession(${username}): ${error.message || error}`);
    return sentUnavailable(res, unavailable('users_db_unavailable', error));
  }
};
const updateUserSiteWidePermissions = async (req, res) => {
  try {
    const username = req.params.username;
    const { sitewidePermissions } = req.body;
    if (username && sitewidePermissions.length >= 0) {
      const user = await findUserByUsername(username);
      user.sitewidePermissions = [...sitewidePermissions];
      const data = await USERS_DB.put(user);
      res.status(200).send({
        data,
        statusCode: 200,
        statusMessage: `User permissions updated`,
      });
    } else {
      res.status(500).send({ data: `Could not update permissions` });
    }
  } catch (error) {
    res.status(500).send({ data: `Could not update permissions` });
  }
};
const getGroupAndSitewidePermissions = async (username, groupName) => {
  let permissions = {groupPermissions: [], memberships: [], sitewidePermissions: []};
  try {
    if (username === process.env.T_USER1) {
      permissions = {
        groupPermissions: [
          { groupName, permissions: permissionsList.groupPermissions },
        ],
        memberships: [groupName],
        sitewidePermissions: [...permissionsList.sitewidePermissions].filter(
          perm => perm !== 'non_user1_user',
        ),
      };
    } else {
      const data = await findUserByUsername(username);
      const sitewidePermissions = data.sitewidePermissions || [];
      const groupData = (data.groups || []).find(
        g => g.groupName === groupName || g.name === groupName,
      );
      // No entry for a group the user is not in: belongsToGroup admits on any groupPermissions entry
      // whose name matches, so an empty-permission entry for a non-member made them a member.
      if (groupData) {
        const userRolesInGroup = groupData && groupData.roles ? groupData.roles : [];
        const currentGroup = await GROUPS_DB.get(groupName);
        // Collect permissions of all the user's roles; skip stale role names so one does not strip the rest.
        const perm = userRolesInGroup
          .map(r => (currentGroup.roles || []).find(f => f.role === r))
          .filter(g => g && Array.isArray(g.permissions))
          .map(g => g.permissions);
        // Flatten array, would be good to use array.flat() when our node version supports it
        const myGroupPermissions = [...new Set(perm.reduce((acc, val) => acc.concat(val), []))];
        const groupPermissions = [{ groupName, permissions: myGroupPermissions || [] }];
        permissions = {
          groupPermissions,
          memberships: groupNamesOf(data),
          sitewidePermissions: [...sitewidePermissions, 'non_user1_user'],
        };
      } else {
        permissions = {
          groupPermissions: [],
          memberships: groupNamesOf(data),
          sitewidePermissions: [...sitewidePermissions, 'non_user1_user'],
        };
      }
    }
    return permissions;
  } catch (error) {
    // Thrown, not answered with empty permissions (see getSitewidePermissions). Callers answer 503.
    log.error(`getGroupAndSitewidePermissions(${username}, ${groupName}): ${error.message || error}`);
    throw error;
  }
};
const getUserGroupPermissionsByGroupName = async (req, res) => {
  try {
    const username = req.user.name;
    const groupName = req.params.groupName;
    if (!username || !groupName) {
      return res.status(500).send('Could not get permissions');
    }
    if (await isDeactivated(username)) {
      return res.status(401).send({ error: 'account_inactive' });
    }
    let permissions = await getGroupAndSitewidePermissions(username, groupName);
    const token = createLoginJWT({ username, permissions });
    setAuthCookie(res, token);
    log.info(`${username} login success`);
    return res.status(200).send({ data: { token }, username, permissions, exp: tokenExpiry(token) });
  } catch (error) {
    log.error(`getUserGroupPermissionsByGroupName: ${error.message || error}`);
    sentUnavailable(res, unavailable('users_db_unavailable', error));
  }
};

// Roles live in the group document beside other parts (surveys, releases, sync), so both role writers
// go through mutateGroupDoc: a concurrent save elsewhere is retried, not overwritten, and a save that
// never lands is reported instead of answered with success.
const roleSaveStatus = (error) => [404, 409, 504].includes(error && error.status) ? error.status : 500

const addRoleToGroup = async (req, res) => {
  const { data } = req.body || {};
  const { groupId } = req.params;
  if (!groupId || !data || !data.role) {
    return res.status(500).send('Could not add role');
  }
  try {
    const added = await mutateGroupDoc(GROUPS_DB, groupId, (myGroup) => {
      const roles = Array.isArray(myGroup.roles) ? myGroup.roles : [];
      if (roles.find(x => x.role === data.role)) { return false; }
      myGroup.roles = [...roles, { ...data }];
      return true;
    });
    if (!added) {
      return res.status(409).send('Role already exists');
    }
    res.status(200).send({ data: 'Role Added Successfully' });
  } catch (error) {
    console.error(error);
    res.status(roleSaveStatus(error)).send('Could not add role');
  }
};

const findRoleByName = async (req, res) => {
  try {
    const { groupId, role } = req.params;
    if (!groupId) {
      return res.status(500).send('Could  not find role');
    }
    const data = await GROUPS_DB.get(groupId);
    if (data.roles) {
      const foundRole = data.roles.find(d => d.role === role);
      return res.status(200).send({ data: foundRole || {} });
    } else {
      return res.status(200).send({ data: {} });
    }
  } catch (error) {
    res.status(500).send('Could not find role');
  }
};

const getAllRoles = async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!groupId) {
      return res.status(500).send('Could  not get roles');
    }
    const data = await GROUPS_DB.get(groupId);
    if (data.roles && data.roles.length > 0) {
      return res.status(200).send({ data: data.roles });
    } else {
      return res.status(200).send({ data: [] });
    }
  } catch (error) {
    res.status(500).send('Could not find role');
  }
};

const updateRoleInGroup = async (req, res) => {
  try {
    const { groupId } = req.params;
    const { role, permissions } = req.body || {};
    if (!groupId || !role || !permissions) {
      return res.status(500).send('Could  not update role');
    }
    await mutateGroupDoc(GROUPS_DB, groupId, (data) => {
      const roles = Array.isArray(data.roles) ? data.roles : [];
      const index = roles.findIndex(r => r.role === role);
      if (index < 0) { throw Object.assign(new Error(`Role ${role} does not exist`), { status: 404 }); }
      roles[index] = { role, permissions };
      data.roles = roles;
    });
    return res.status(200).send({ data: 'Role Updated successfully' });
  } catch (error) {
    console.log(error)
    return res.status(roleSaveStatus(error)).send('Could  not update role');
  }
};

module.exports = {
  USERS_DB,
  addRoleToGroup,
  areCredentialsValid,
  doesUserExist,
  extendSession,
  findRoleByName,
  findUserByUsername,
  getAllRoles,
  getSitewidePermissionsByUsername,
  getUserGroupPermissionsByGroupName,
  groupNamesOf,
  hashPassword,
  isSuperAdmin,
  login,
  logout,
  updateRoleInGroup,
  updateUserSiteWidePermissions,
};
