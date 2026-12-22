const log = require('tangy-log').log;
const permit = (allowedPermissions) => {
    const isAllowed = permissions => (allowedPermissions.filter(Set.prototype.has, new Set(permissions))).length > 0;
    return (req, res, next) => {
      if (isAllowed(req.user.sitewidePermissions)) {
        return next();
      } else {
        return res.status(403).send(`Access Denied at ${req.url}`);
      }
    };
  };

// The site super-admin (T_USER1) has an empty groupPermissions but legitimately reaches every group.
// is-authenticated stamps req.user.isSuperAdmin; every group gate lets it through before the membership
// check, preserving the pre-sweep behaviour where these routes had no group gate at all.
const isSuperAdminReq = (req) => !!(req.user && req.user.isSuperAdmin);

// A body `group` may be a whole document rather than an id; resolve it to the id once, here.
const groupIdOf = (value) => (value && typeof value === 'object') ? value._id : value;

/**
 * The one membership rule: the site super-admin, or a caller whose `memberships` claim (every group,
 * whatever group the session is scoped to) or `groupPermissions` claim (the session's group) names it.
 * @param user - req.user as is-authenticated sets it
 * @param group - the group id to test
 */
const isGroupMember = (user, group) =>
  !!(user && user.isSuperAdmin) ||
  (!!group && (((user && user.memberships) || []).includes(group) ||
    ((user && user.groupPermissions) || []).some(g => g.groupName === group)));

const holdsGroupPermission = (user, group, permission) => {
  if (user && user.isSuperAdmin) { return true; }
  const membership = ((user && user.groupPermissions) || []).find(g => g.groupName === group);
  return !!(membership && (membership.permissions || []).includes(permission));
};

const permitOnGroupIfAll = (permissions) => {
  return (req, res, next) => {
    try {
      if (isSuperAdminReq(req)) { return next(); }
      const group = req.params.groupId || req.params.groupName || req.params.group || req.query.groupId;
      if (isGroupMember(req.user, group) && permissions.every(e => holdsGroupPermission(req.user, group, e))) {
        return next();
      } else {
        return res.status(403).send(`Access Denied at ${req.url}`);
      }
    } catch (error) {
      return res.status(403).send(`Access Denied at ${req.url} with error: ${error}`);
    }
  };
};
const permitOnGroupIfEither = (permissions) => {
  return (req, res, next) => {
    try {
      if (isSuperAdminReq(req)) { return next(); }
      const group = req.params.groupId || req.params.groupName || req.params.group;
      if (isGroupMember(req.user, group) && permissions.some(e => holdsGroupPermission(req.user, group, e))) {
        return next();
      } else {
        return res.status(403).send(`Access Denied at ${req.url}`);
      }
    } catch (error) {
      return res.status(403).send(`Access Denied at ${req.url}`);
    }
  };
};
// Group membership gate, independent of any permission: isAuthenticated alone never binds the caller to the group.
// Use where any member may act; layer permitOnGroupIf on top for routes that also need a permission.
const belongsToGroup = (req, res, next) => {
  try {
    if (isSuperAdminReq(req)) {
      const body = req.body || {};
      req.authorizedGroupId = req.params.groupId || req.params.groupName || req.params.group || groupIdOf(body.group) || body.groupId || req.query.groupId;
      return next();
    }
    // Express 5 leaves `req.body` undefined on a bodyless request; reading it unguarded would 403.
    const body = req.body || {};
    const group = req.params.groupId || req.params.groupName || req.params.group || groupIdOf(body.group) || body.groupId || req.query.groupId;
    if (!group) {
      return res.status(403).send(`Access Denied at ${req.url}. Missing group parameter.`);
    }
    if (isGroupMember(req.user, group)) {
      // The group this gate checked. A handler whose group comes from the body reads THIS, never its
      // own pick of body fields, or `{group: mine, groupId: theirs}` passes here and acts there.
      req.authorizedGroupId = group;
      return next();
    }
    return res.status(403).send(`Access Denied at ${req.url} for user: ${req.user && req.user.name}`);
  } catch (error) {
    return res.status(403).send(`Access Denied at ${req.url}`);
  }
};
/**
 * For a route with no group in its URL: the caller must hold the permission in at least one group.
 * Never use it where the handler takes a group from the URL; that is `permitOnGroupIf`.
 */
const permitOnAnyGroupIf = (permission) => {
  return (req, res, next) => {
    try {
      if (isSuperAdminReq(req)) { return next(); }
      const memberships = (req.user && req.user.groupPermissions) || [];
      if (memberships.some(g => (g.permissions || []).includes(permission))) {
        return next();
      }
      return res.status(403).send(`Access Denied at ${req.url} for user: ${req.user && req.user.name}`);
    } catch (error) {
      return res.status(403).send(`Access Denied at ${req.url}`);
    }
  };
};
const permitOnGroupIf = (permission) => {
  return (req, res, next) => {
    // log.warn("permission: |" + permission + "| permission type: " + Object.prototype.toString.call(permission))
    try {
      // Express 5 leaves `req.body` undefined on a bodyless request; reading it unguarded would 403.
      const body = req.body || {};
      const group = req.params.groupId || req.params.groupName || req.params.group || groupIdOf(body.group) || body.groupId || req.query.groupId
      // Record the group this gate authorized so handlers bind writes to it, never to another
      // request field (body.groupId / query.groupId). Set on both the super-admin and permitted paths.
      req.authorizedGroupId = group;
      if (isSuperAdminReq(req)) { return next(); }
      const username = req.user.name;
      if (!group) {
        return res.status(403).send(`Access Denied at ${req.url}. Missing group parameter.`);
      }
      if (holdsGroupPermission(req.user, group, permission)) {
        return next();
      } else {
        return res.status(403).send(`Access Denied at ${req.url} for user: ${username}`);
      }
    } catch (error) {
      return res.status(403).send(`Access Denied at ${req.url} with error: ${error}`);
    }
  };
};
const { definePolicy, definePolicyFactory } = require('../security/policy.js');

// Each gate carries its policy. `permit` is not a group policy (sitewide permissions only);
// a route needing group binding must add a group gate as well.
const GROUP_MEMBER = { name: 'group-member', scope: 'group-from-route', proof: 'security/policy-conformance.spec.js',
  describe: 'Caller holds a membership entry for the group named in the route.' };
const GROUP_PERMISSION = { name: 'group-permission', scope: 'group-from-route', proof: 'security/policy-conformance.spec.js',
  describe: 'Caller holds the named permission INSIDE their membership entry for the group named in the route, so a permission on another group cannot pass.' };
const SITEWIDE_PERMISSION = { name: 'sitewide-permission', scope: 'self-only', proof: 'security/policy-conformance.spec.js',
  describe: 'Caller holds a sitewide permission. Says nothing about any group.' };
// `self-only`, and that is the honest scope: it proves the caller administers SOME group, never the
// one a handler might name. Only for routes that name no group at all — on a route that takes a group
// from the URL this would be a lie, and `group-permission` is the answer there.
const ANY_GROUP_PERMISSION = { name: 'any-group-permission', scope: 'self-only', proof: 'middleware/permit-on-any-group-if.spec.js',
  describe: 'Caller holds the named permission in AT LEAST ONE group. For routes that name no group and are meant for group administrators.' };

module.exports = {
  permit: definePolicyFactory(SITEWIDE_PERMISSION, permit),
  isGroupMember,
  holdsGroupPermission,
  belongsToGroup: definePolicy(GROUP_MEMBER, belongsToGroup),
  permitOnGroupIf: definePolicyFactory(GROUP_PERMISSION, permitOnGroupIf),
  permitOnAnyGroupIf: definePolicyFactory(ANY_GROUP_PERMISSION, permitOnAnyGroupIf),
  permitOnGroupIfAll: definePolicyFactory(GROUP_PERMISSION, permitOnGroupIfAll),
  permitOnGroupIfEither: definePolicyFactory(GROUP_PERMISSION, permitOnGroupIfEither),
};
