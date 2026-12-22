const fs = require('fs-extra');
const util = require('util');
const junk = require('junk');
const {
  doesUserExist,
  hashPassword,
  USERS_DB,
  isSuperAdmin,
  findUserByUsername,
  areCredentialsValid,
} = require('./auth');
const { validatePassword } = require('./password-policy');
const { validateNewUsername, usernameProblemMessage } = require('./username-policy');
const { escapeRegExp } = require('./util/safe-names');

const registerUser = async (req, res) => {
  try {
    const body = req.body || {};
    // A NEW web user takes the same character rule as every other username. Existing accounts are
    // untouched: this runs only on creation, never on a sign-in path. The sanitized form is what
    // gets stored, so a typed space becomes an underscore rather than an error.
    const named = validateNewUsername(body.username);
    if (!named.ok) {
      // Say WHICH character, or which length, refused the name -- finding 85(b). The recipe alone
      // was the answer to six different mistakes. No translator here: the server has no language
      // table and answers in English, the same as every other message on this route.
      return res.status(400).send({ statusCode: 400, data: usernameProblemMessage(named) });
    }
    // Existence is checked on the FOLDED name -- the one that is stored. Checking the raw value let
    // "User1" through as a second account that folds to the superuser's name.
    if (await doesUserExist(named.username)) {
      return res.status(409).send({ statusCode: 409, data: `Username already exists` });
    }
    if (!validatePassword(body.password).ok) {
      return res.status(400).send({ statusCode: 400, data: `Password does not meet the required policy` });
    }
    // Store only the registration fields (never the whole body). `auth.hashPassword` answers undefined when bcrypt fails: that must not be stored.
    const password = await hashPassword(body.password);
    if (typeof password !== 'string' || !password) { throw new Error('registerUser: password hash failed'); }
    const user = {
      username: named.username,
      password,
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
      isActive: true,
      groups: [],
    };
    const data = await USERS_DB.post(user);
    res.send({ statusCode: 200, data: `User registered Successfully` });
    return data;
  } catch (error) {
    console.error(error);
    res.status(500).send({ statusCode: 500, data: 'Could Not Create user' });
  }
};

const getAllUsers = async (req, res) => {
  const result = await USERS_DB.allDocs({ include_docs: true });
  const data = result.rows
    .map(doc => doc)
    .filter(doc => !doc['id'].startsWith('_design'))
    .map(doc => {
      const user = doc['doc'];
      return {
        _id: user._id,
        email: user.email,
        // Users created before the introduction of the isActive property should be assumed to be active
        // Where the isActive property does not exist, we can safely assume the user has not been deleted
        // We should probably create an upgrade path to set and iSActive property to all user documents
        isActive: user.isActive === undefined ? true : user.isActive,
        username: user.username,
      };
    });
  res.send({ statusCode: 200, data });
};

const getUserByUsername = async (req, res) => {
  const username = req.params.username;
  try {
    await USERS_DB.createIndex({ index: { fields: ['username'] } });
    // Escaped, so the caller supplies a search term, not a pattern (raw `.` lists every username; a crafted pattern can backtrack in CouchDB).
    const results = await USERS_DB.find({
      selector: { username: { $regex: `(?i)${escapeRegExp(username)}` } },
    });
    const data = results.docs.map(user => user.username);
    res.send({ data, statusCode: 200, statusMessage: 'Ok' });
  } catch (error) {
    res.sendStatus(500);
  }
};

const checkIfUserExistByUsername = async (req, res) => {
  try {
    const data = await doesUserExist(req.params.username);
    if (!data) {
      res.send({ statusCode: 200, data: !!data });
    } else {
      res.send({ statusCode: 409, data: !!data });
    }
  } catch (error) {
    // The check could not run: 503 ("try again later"), never an answer about the name.
    res.status(503).send({ error: 'users_db_unavailable' });
  }
};

const isUserSuperAdmin = async (req, res) => {
  try {
    const data = await isSuperAdmin(req.params.username);
    res.send({ data, statusCode: 200, statusMessage: 'ok' });
  } catch (error) {
    console.error(error);
    res.sendStatus(500);
  }
};

// Same rule as getUserGroupsRoute (audit run-1 #23): any session could list a named user's Admin
// groups, and for T_USER1 every group on the site (audit run-3).
const isUserAnAdminUser = async (req, res) => {
  try {
    const own = req.user && req.user.name === req.params.username;
    const managed = own || (await isUserEditor(req.user)) ? null : groupsManagedBy(req.user);
    if (managed && !managed.length) { return res.status(403).send({ data: 'Access Denied' }); }
    let data = await isAdminUser(req.params.username);
    if (managed && data) {
      data = data.filter(g => managed.includes(g.attributes.name));
      if (!data.length) data = false;
    }
    res.send({ data, statusCode: 200, statusMessage: 'ok' });
  } catch (error) {
    console.error(error);
    res.sendStatus(500);
  }
};

// If is not admin, return false else return the list of the groups to which user isAdmin
async function isAdminUser(username) {
  try {
    const groups = await getGroupsByUser(username);
    let data = groups.filter(group => group.attributes.roles.includes('Admin'));
    if (data.length < 1) {
      data = false;
    }
    return data;
  } catch (error) {
    console.log(error);
    return false;
  }
}

async function getGroupsByUser(username) {
  if (await isSuperAdmin(username)) {
    const readdirPromisified = util.promisify(fs.readdir);
    const files = await readdirPromisified('/tangerine/client/content/groups');
    let filteredFiles = files
      .filter(junk.not)
      .filter(name => name !== '.git' && name !== 'README.md');
    let groups = [];
    groups = filteredFiles.map(groupName => {
      return {
        attributes: {
          name: groupName,
          roles:['Admin']
        },
      };
    });
    return groups;
  } else {
    const user = await findUserByUsername(username);
    let groups = [];
    // No account with this username (misspelt, or deleted under a live session): no groups, not a crash.
    if (user && typeof user.groups !== 'undefined') {
      groups = user.groups.map(group => {
        return {
          attributes: {
            name: group.groupName,
            roles: group.roles,
          },
        };
      });
    }
    return groups;
  }
}

// can_edit_users may act only on an account that holds no sitewide permission the caller lacks, and
// never on T_USER1 unless the caller is T_USER1. Without it a can_edit_users holder reset the password
// of a can_manage_users_site_wide_permissions holder and logged in as them (audit run-3 #10).
const mayActOnUser = async (caller, target) => {
  if (!caller || !target) return false;
  if (await isSuperAdmin(caller.name)) return true;
  if (await isSuperAdmin(target.username)) return false;
  const held = caller.sitewidePermissions || [];
  return (target.sitewidePermissions || []).every(p => held.includes(p));
};
const DENIED = { data: 'Access Denied' };

const deleteUser = async (req, res) => {
  try {
    const username = req.params.username;
    if (username) {
      const user = await findUserByUsername(username);
      if (!(await mayActOnUser(req.user, user))) return res.status(403).send(DENIED);
      user['isActive'] = false;
      const data = await USERS_DB.put(user);
      res.status(200).send({
        data: `User Deleted Successfully`,
      });
    } else {
      res.status(500).send({ data: `Could not Delete User` });
    }
  } catch (error) {
    console.error(error);
    res.status(500).send({ data: `Could not Delete User` });
  }
};
const restoreUser = async (req, res) => {
  try {
    const username = req.params.username;
    if (username) {
      const user = await findUserByUsername(username);
      if (!(await mayActOnUser(req.user, user))) return res.status(403).send(DENIED);
      user['isActive'] = true;
      const data = await USERS_DB.put(user);
      res.status(200).send({
        data: `User Restored Successfully`,
      });
    } else {
      res.status(500).send({ data: `Could not restore User` });
    }
  } catch (error) {
    console.error(error);
    res.status(500).send({ data: `Could not restore User` });
  }
};

const findMyUser = async (req, res) => {
  try {
    const user = await findUserByUsername(req.user.name);
    const { _id, email, firstName, lastName } = user;
    res.status(200).send({
      data: { _id, username: user.username, email, firstName, lastName },
    });
  } catch (error) {
    console.error(error);
    return res.status(500).send({ data: `Could not find User` });
  }
};

const isUserEditor = async (caller) => !!caller && (
  (await isSuperAdmin(caller.name)) || (caller.sitewidePermissions || []).includes('can_edit_users'));
const groupsManagedBy = (caller) => ((caller && caller.groupPermissions) || [])
  .filter(g => Array.isArray(g.permissions) && g.permissions.includes('can_manage_group_users'))
  .map(g => g.groupName);

// GET /groups/:username -- a user's group memberships. Your own, all of them; a group admin sees the
// groups they manage; anyone else is refused (audit run-1 #23: any session could list anyone's).
const getUserGroupsRoute = async (req, res) => {
  const username = req.params.username;
  try {
    const own = req.user && req.user.name === username;
    const managed = own || (await isUserEditor(req.user)) ? null : groupsManagedBy(req.user);
    if (managed && !managed.length) { return res.status(403).send({ data: 'Access Denied' }); }
    const groups = await getGroupsByUser(username);
    res.send(managed ? groups.filter(g => managed.includes(g.attributes.name)) : groups);
  } catch (error) {
    res.sendStatus(500);
  }
};

const findOneUserByUsername = async (req, res) => {
  try {
    const { username } = req.params;
    if (!username) {
      return res.status(500).send({ data: `Could not find User` });
    }
    const user = await findUserByUsername(username);
    const { _id, email, firstName, lastName, groups } = user;
    // Audit run-1 #23: this answered every signed-in caller with anyone's email, names and memberships.
    // A user editor (the edit-user screen) still gets the record; a group admin gets only the
    // memberships of the groups they manage (the update-user-role screen); anyone else, the username.
    if (await isUserEditor(req.user)) {
      return res.status(200).send({ data: { _id, username: user.username, email, firstName, lastName, groups } });
    }
    const managed = groupsManagedBy(req.user);
    if (managed.length) {
      return res.status(200).send({ data: { _id, username: user.username, groups: (groups || []).filter(g => managed.includes(g.groupName)) } });
    }
    res.status(200).send({ data: { username: user.username } });
  } catch (error) {
    console.error(error);
    return res.status(500).send({ data: `Could not find User` });
  }
};

const updateUser = async (req, res) => {
  try {
    const { username } = req.params;
    if (!username) {
      return res.status(500).send({ data: `Could not update User` });
    }
    const { firstName, lastName, email, password, confirmPassword, updateUserPassword } = req.body;
    if (!firstName || !lastName || !email) {
      return res.status(500).send({ data: `Could not update User` });
    }
    if (updateUserPassword && (password !== confirmPassword)) {
      return res.status(500).send({ data: `Could not update User` });
    } else if (updateUserPassword && !validatePassword(password).ok) {
      return res.status(400).send({ data: `Password does not meet the required policy` });
    } else {
      const user = await findUserByUsername(username);
      if (!(await mayActOnUser(req.user, user))) return res.status(403).send(DENIED);
      user.firstName = firstName;
      user.lastName = lastName;
      user.email = email;
      user.password = updateUserPassword ? await hashPassword(password) : user.password;
      await USERS_DB.put(user);
      res.status(200).send({
        data: `User updated Successfully`,
      });
    }
  } catch (error) {
    return res.status(500).send({ data: `Could not update User` });
  }
};

const updateMyUser = async (req, res) => {
  try {
    const username = req.user.name;
    const { firstName, lastName, email, currentPassword, password, confirmPassword, updateUserPassword } = req.body;
    // console.log(req.body)
    if (!firstName || !lastName || !email) {
      return res.status(500).send({ data: `Could not update User` });
    }
    if (updateUserPassword && (password !== confirmPassword)) {
      return res.status(500).send({ data: `Could not update User` });
    } else {
      // Check if username and currentPassword supplied are equal to the values stored in the database
      if (updateUserPassword && !await areCredentialsValid(username, currentPassword)) {
        return res.status(500).send({ data: `Could not update User` });
      }
      if (updateUserPassword && !validatePassword(password).ok) {
        return res.status(400).send({ data: `Password does not meet the required policy` });
      }
      const user = await findUserByUsername(username);
      user.firstName = firstName;
      user.lastName = lastName;
      user.email = email;
      user.password = updateUserPassword ? await hashPassword(password) : user.password;
      await USERS_DB.put(user);
      res.status(200).send({
        data: `User updated Successfully`,
      });
    }
  } catch (error) {
    console.log(error)
    return res.status(500).send({ data: `Could not update User` });
  }
};

module.exports = {
  checkIfUserExistByUsername,
  deleteUser,
  findOneUserByUsername,
  getUserGroupsRoute,
  findMyUser,
  updateMyUser,
  getAllUsers,
  getGroupsByUser,
  getUserByUsername,
  isUserAnAdminUser,
  isUserSuperAdmin,
  registerUser,
  restoreUser,
  updateUser
};
