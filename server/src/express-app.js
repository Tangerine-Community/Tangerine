/* jshint esversion: 6 */

// First, so every log line from here on prints an Error's stack instead of `{}`.
require('./util/log-errors.js')
const util = require('util');
const http = require('axios');
const express = require('express')
var session = require("express-session")
const bodyParser = require('body-parser');
const { SMALL_LIMIT, LARGE_LIMIT, exceptLargeBodyPaths, largeJson, largeText } = require('./security/body-limits.js');
const path = require('path')
const fs = require('fs-extra')
const pathExists = require('fs-extra').pathExists
const fsc = require('fs')
const readFile = util.promisify(fsc.readFile);
const writeFile = util.promisify(fsc.writeFile);
const unlink = util.promisify(fsc.unlink)
const sanitize = require('sanitize-filename');
const PouchDB = require('pouchdb')
const pouchRepStream = require('pouchdb-replication-stream');
PouchDB.plugin(require('pouchdb-find'));
PouchDB.plugin(pouchRepStream.plugin);
PouchDB.adapter('writableStream', pouchRepStream.adapters.writableStream);
const compression = require('compression')
const _ = require('underscore')
const log = require('tangy-log').log
const clog = require('tangy-log').clog
const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))
const upload = require('./security/body-limits.js').limitedUpload('/tmp-uploads/')
// Place a groupName in this array and between runs of the reporting worker it will be added to the worker's state. 
var newGroupQueue = []
let crypto = require('crypto');
const junk = require('junk');
const cors = require('cors')
const sep = path.sep;
const exec = util.promisify(require('child_process').exec)
const tangyModules = require('./modules/index.js')()
const { extendSession, findUserByUsername,
   USERS_DB, login, getSitewidePermissionsByUsername,
   updateUserSiteWidePermissions, getUserGroupPermissionsByGroupName, addRoleToGroup, findRoleByName, getAllRoles, updateRoleInGroup, isSuperAdmin, logout} = require('./auth');
const {registerUser,  getUserByUsername, isUserSuperAdmin, isUserAnAdminUser, getGroupsByUser, deleteUser,
   getAllUsers, checkIfUserExistByUsername, findOneUserByUsername,
   findMyUser, updateUser, restoreUser, updateMyUser, getUserGroupsRoute} = require('./users');
const {login: surveyLogin, saveResponse: saveSurveyResponse, publishSurvey, unpublishSurvey, getOnlineSurveys} = require('./online-survey')
const {
  getCaseDefinitions,
  getCaseDefinition,
  createCase,
  readCase,
  createCaseEvent,
  createEventForm,
  createParticipant,
  getCaseEventFormSurveyLinks
} = require('./case-api')
const { createUserProfile } = require('./user-profile')
const editorPresence = require('./routes/editor-presence.js')
log.info('heartbeat')
setInterval(() => log.info('heartbeat'), 5*60*1000)
const cookieParser = require('cookie-parser');
const MemoryStream = require("memorystream");
const { getPermissionsList } = require('./permissions-list.js');
const {AppContext} = require("../../editor/src/app/app-context.enum");
const PACKAGENAME = "org.rti.tangerine"
const APPNAME = "Tangerine"
const { releaseAPK, releasePWA, releaseOnlineSurveyApp, unreleaseOnlineSurveyApp, commitFilesToVersionControl } = require('./releases.js');
const {archiveToDiskConfig, passwordPolicyConfig} = require('./config-utils.js')
const { generateCSV, generateCSVDataSet, generateCSVDataSetsRoute, listCSVDataSets, getDatasetDetail } = require('./routes/group-csv.js');
const allowIfUser1 = require('./middleware/allow-if-user1.js');
const hasUploadToken = require("./middleware/has-upload-token");
const tangerineMySQLApi = require('./mysql-api/index.js');

if (process.env.T_AUTO_COMMIT === 'true') {
  setInterval(commitFilesToVersionControl,parseInt(process.env.T_AUTO_COMMIT_FREQUENCY))
}
module.exports = async function expressAppBootstrap(app) {

// Trust proxy by hop count (T_TRUST_PROXY="1"), never Express's `true`, since X-Forwarded-For is spoofable.
// "true" means one hop; empty/"false"/"0" leaves it off; a number is a hop count; other strings pass through.
const trustProxy = process.env.T_TRUST_PROXY
if (trustProxy && trustProxy !== 'false' && trustProxy !== '0') {
  app.set('trust proxy', trustProxy === 'true' ? 1 : (isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy)))
}

// CORS: always allow the APK app origins (listed in security/same-origin.js, shared with the CSRF check);
// T_CORS_ALLOWED_ORIGINS adds extra browser origins.
const { allowedOrigins, sameOriginOnly, allowListedFraming } = require('./security/same-origin.js')
const origin = allowedOrigins()
app.use(cors({
  credentials: true,
  origin
}))
log.info(`CORS enabled for origins: ${origin}`)

// Enforce SSL behind Load Balancers.
if (process.env.T_PROTOCOL == 'https') {
  app.use(function (req, res, next) {
    if (req.get('X-Forwarded-Proto') == 'http') {
      res.redirect('https://' + req.get('Host') + req.url);
    }
    else {
      next();
    }
  });
}

// Proxy for CouchDB
var proxy = require('express-http-proxy');
var couchProxy = proxy(process.env.T_COUCHDB_ENDPOINT, {
  proxyReqPathResolver: function (req, res) {
    var path = require('url').parse(req.url).path;
    // clog("path:" + path);
    return path;
  },
  limit: LARGE_LIMIT
});
var mountpoint = '/db';
app.use(mountpoint, couchProxy);
app.use(mountpoint, function (req, res) {
  if (req.originalUrl === mountpoint) {
    res.redirect(301, req.originalUrl + '/');
  } else {
    couchProxy;
  }
});
app.use(cookieParser())

// Group id allow-list check, once for every route that declares the group parameter (it reaches paths and db names).
// Routes that write to disk keep their own asserts because they can be called directly.
const { isSafeGroupId, escapeRegExp } = require('./util/safe-names.js')
const validateGroupParam = (req, res, next, value) => {
  if (isSafeGroupId(value)) { return next() }
  return res.status(400).send('Invalid group')
}
app.param('group', validateGroupParam)
app.param('groupId', validateGroupParam)
app.param('groupName', validateGroupParam)
// Security headers. CSP/COEP/CORP stay off globally (the editor shell sets its own CSP in security/editor-csp.js)
// because the PWA, editor and CouchDB proxy load cross-origin assets and inline scripts.
try {
  const helmet = require('helmet')
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false
  }))
} catch (e) {
  log.error(`helmet not installed — security headers skipped: ${e.message || e}`)
}
// @security SEC-9. Body size is a security boundary: a global parser runs BEFORE every route's auth
// middleware, so a large global ceiling let an unauthenticated caller make the server allocate that
// much. These three carry the small ceiling and step aside for the few paths that legitimately take
// large bodies, which mount their own parser AFTER their own auth. See security/body-limits.js.
app.use(exceptLargeBodyPaths(bodyParser.urlencoded({ extended: false, limit: SMALL_LIMIT })));
app.use(exceptLargeBodyPaths(bodyParser.json({ limit: SMALL_LIMIT })))
app.use(exceptLargeBodyPaths(bodyParser.text({ limit: SMALL_LIMIT })))
app.use(compression())
// Middleware to protect routes.
var isAuthenticated = require('./middleware/is-authenticated.js')
var {permit, belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither, permitOnAnyGroupIf} = require('./middleware/permitted.js')
var hasUploadToken = require('./middleware/has-upload-token.js')
var hasDeviceOrUploadToken = require('./middleware/has-device-token-or-has-upload-token.js')
var hasSurveyUploadKey = require('./middleware/has-online-survey-upload-key')
var requireDeviceCredential = require('./middleware/require-device-credential.js')
var { authLimiter, resetLimiter, registrationLimiter, surveyMediaLimiter } = require('./middleware/rate-limit-auth.js')

app.get('/version',
  function (req, res) {
    res.send(process.env.T_VERSION);
  }
)

/*
 * Login and session API
 */

app.post('/login', authLimiter, login);
app.get('/login/validate/:userName',
  function (req, res) {
    if (req.user && (req.params.userName === req.user.name)) {
      res.send({ valid: true });
    } else {
      res.send({ valid: false });
    }
  }
);
app.post('/extendSession', isAuthenticated, extendSession);
app.post('/logout', logout);
app.get('/permissionsList', isAuthenticated, getPermissionsList);
app.get('/sitewidePermissionsByUsername/:username', 
          isAuthenticated, permit(['can_manage_users_site_wide_permissions']), getSitewidePermissionsByUsername);
app.post('/permissions/updateUserSitewidePermissions/:username', isAuthenticated, permit(['can_manage_users_site_wide_permissions']), updateUserSiteWidePermissions);

app.get('/custom-login-markup', (request, response) => response.send(process.env.T_CUSTOM_LOGIN_MARKUP || ''));

/*
 * User API
 */

app.get('/users', isAuthenticated, permit(['can_view_users_list']), getAllUsers);
// The type-ahead behind "Add user to a group". It searches EVERY user on the site, so there is no
// group to bind to -- but it returns the same names `/users` guards behind `can_view_users_list`,
// and it carried `isAuthenticated` alone (finding 61). Gated to people who administer some group.
app.get('/users/byUsername/:username', isAuthenticated, permitOnAnyGroupIf('can_manage_group_users'), getUserByUsername);
app.get('/users/findOneUser/:username', isAuthenticated, findOneUserByUsername);
app.get('/users/findMyUser/', isAuthenticated, findMyUser);
app.put('/users/updateMyUser/', isAuthenticated, updateMyUser);
// Username availability probe for the registration screen; needs can_create_users like `POST /users/register-user`.
// Not a self-registration endpoint; no tablet calls it.
app.get('/users/userExists/:username', isAuthenticated, permit(['can_create_users']), checkIfUserExistByUsername);
app.post('/users/register-user', isAuthenticated, permit(['can_create_users']), registerUser);
app.get('/users/isSuperAdminUser/:username', isAuthenticated, isUserSuperAdmin);
app.get('/users/isAdminUser/:username', isAuthenticated, isUserAnAdminUser);
app.patch('/users/restore/:username', isAuthenticated, permit(['can_edit_users']), restoreUser);
app.delete('/users/delete/:username', isAuthenticated, permit(['can_edit_users']), deleteUser);
app.put('/users/update/:username', isAuthenticated, permit(['can_edit_users']), updateUser);
app.get('/users/groupPermissionsByGroupName/:groupName', isAuthenticated, getUserGroupPermissionsByGroupName);
/**
 * Get Config value
 */

 app.get('/configuration/archiveToDisk', isAuthenticated, archiveToDiskConfig);
 app.get('/configuration/passwordPolicyConfig', isAuthenticated, passwordPolicyConfig);

/**
 * User Profile API Routes
 */

app.post('/userProfile/createUserProfile/:groupId', isAuthenticated, belongsToGroup, createUserProfile);

/**
 * Case API Routes
 */

app.get('/case/getCaseDefinitions/:groupId', isAuthenticated, permitOnGroupIf('can_access_cases'), getCaseDefinitions);
app.get('/case/getCaseDefinition/:groupId/:caseDefinitionId', isAuthenticated, permitOnGroupIf('can_access_cases'), getCaseDefinition);
app.post('/case/createCase/:groupId/:caseDefinitionId', isAuthenticated, permitOnGroupIf('can_access_cases'), createCase);
app.post('/case/readCase/:groupId/:caseId', isAuthenticated, permitOnGroupIf('can_access_cases'), readCase);
app.post('/case/createCaseEvent/:groupId/:caseId/:caseEventDefinitionId', isAuthenticated, permitOnGroupIf('can_access_cases'), createCaseEvent);
app.post('/case/createEventForm/:groupId/:caseId/:caseEventId/:caseEventFormDefinitionId', isAuthenticated, permitOnGroupIf('can_access_cases'), createEventForm);
app.post('/case/createParticipant/:groupId/:caseId/:caseDefinitionId/:caseRoleId', isAuthenticated, permitOnGroupIf('can_access_cases'), createParticipant);
app.get('/case/getCaseEventFormSurveyLinks/:groupId/:caseId', isAuthenticated, permitOnGroupIf('can_access_cases'), getCaseEventFormSurveyLinks);

/**
 * Online survey routes
 */

app.post('/onlineSurvey/login/:groupId/:accessCode', authLimiter, surveyLogin);
// Publishing a survey is a release (it mints the upload key and builds the public app): same
// permission as the Deploy screen's Online Surveys card and every other release.
app.post('/onlineSurvey/publish/:groupId/:formId', isAuthenticated, permitOnGroupIf('can_access_releases'), publishSurvey);
app.put('/onlineSurvey/unpublish/:groupId/:formId', isAuthenticated, permitOnGroupIf('can_access_releases'), unpublishSurvey);
app.post('/onlineSurvey/saveResponse/:groupId/:formId', hasSurveyUploadKey, saveSurveyResponse);
// A respondent's photo/video/audio, one file per call, BEFORE the response; staged until saveResponse saves it.
const surveyMedia = require('./routes/online-survey-media.js')
app.post('/onlineSurvey/media/:groupId/:formId/:responseId/:inputName/:part', surveyMediaLimiter, hasSurveyUploadKey, surveyMedia.check, surveyMedia.upload, surveyMedia.store);
app.get('/onlineSurvey/getOnlineSurveys/:groupId', isAuthenticated, belongsToGroup, getOnlineSurveys);

/*
 * More API
 */

app.get('/api/modules', isAuthenticated, require('./routes/modules.js'))
// Every installable module (manifest present), enabled or not -- the admin screen's catalogue.
app.get('/api/modules/available', isAuthenticated, permit(['can_administer_modules']), require('./routes/modules-available.js'))
// Site-wide: enable one module for every existing group and save it as a site default. Site-admin gated.
app.post('/api/modules/:moduleId/enable-all', isAuthenticated, permit(['can_administer_modules']), require('./routes/site-modules.js').enableAll)
// Site-wide: disable one module in every group and drop it from the site defaults. Same gate.
app.post('/api/modules/:moduleId/disable-all', isAuthenticated, permit(['can_administer_modules']), require('./routes/site-modules.js').disableAll)
// Per-group module management; mount before /api/:groupId/:docId so :moduleId is not read as a document id.
// Membership gates the router; can_administer_modules is enforced per verb (GET is open to members).
app.use('/api/:groupId/modules', isAuthenticated, belongsToGroup, require('./routes/group-modules.js'))
// A module's editor UI, served only from its ui/ subdir (never server code); the handler checks the module's own permission.
// The shared helpers route must come ahead of the per-module route, which would read "shared" as a group.
app.get('/editor-modules/shared/ui-helpers.js', isAuthenticated, require('./routes/module-ui.js').sharedHelpers)
app.get('/editor-modules/:groupId/:moduleId{/*path}', isAuthenticated, belongsToGroup, require('./routes/module-ui.js'))
app.post('/api/:groupId/upload-check', hasUploadToken, require('./routes/group-upload-check.js'))
  if (process.env.T_UPLOAD_WITHOUT_UPDATING_REV === "false") {
    app.post('/api/:groupId/upload', hasUploadToken, largeJson, largeText, require('./routes/group-upload.js'))
  } else {
    app.post('/api/:groupId/upload', hasUploadToken, largeJson, largeText, require('./routes/group-upload-without-get-rev.js'))
  }
// Run-5 #6: every response read is GroupResponsesService (Nest /group-responses/*, /group-dashboard/*),
// gated once in core.module.ts. These two old URLs live on in exported CSV files and in each existing
// group's dashboard copy, so they redirect there and read nothing themselves (still signed-in members only).
const legacyResponseRedirects = require('./routes/legacy-response-redirects.js')
app.get('/app/:groupId/response-variable-value/:responseId/:variableName', isAuthenticated, belongsToGroup, legacyResponseRedirects.variableValue)
app.get('/app/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, legacyResponseRedirects.byMonthAndFormId)
// Dashboards shipped 2020-05..2021-10 fetch() this spelling; same redirect, same gates.
app.get('/api/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, legacyResponseRedirects.byMonthAndFormId)
app.get('/app/:groupId/docCountByLocationId/:locationId', isAuthenticated, belongsToGroup, require('./routes/group-doc-count-by-location-id.js'))
app.get('/app/:groupId/downSyncDocCountByLocationId/:locationId', isAuthenticated, belongsToGroup, require('./routes/group-down-sync-doc-count-by-location-id.js'))

// @security server-mediated PULL: register BEFORE `/api/:groupId/:docId` or that route swallows it.
// `requireDeviceCredential` sets the user and re-checks trust; the handler scopes each document with `docInPullScope`.
// The sync/ root answers PouchDB's welcome-banner request (device-authenticated) so it does not 401.
app.get('/api/:groupId/sync', requireDeviceCredential, (req, res) => {
  res.send({ couchdb: 'Welcome', vendor: { name: 'Tangerine sync proxy' } })
})
app.all('/api/:groupId/sync/db{/*couchPath}', requireDeviceCredential, largeJson, require('./routes/group-sync-proxy.js'))
// @security Initial-sync manifest: document ids this device may download, from the `syncManifest` index.
// Same `requireDeviceCredential`, group guard and ordering before `/api/:groupId/:docId` as the proxy above; keys come from the credential.
app.get('/api/:groupId/sync/manifest', requireDeviceCredential, require('./routes/group-sync-manifest.js'))
// Evidence for closing /db on a group: which devices have demonstrably replicated through the
// proxy. Read-only, admin-gated, reports and decides nothing.
app.get('/api/:groupId/sync/readiness', isAuthenticated, belongsToGroup, require('./routes/group-sync-readiness.js'))
// @security The editor's replacement for /db: three databases for this group, no DELETE, no _security/_purge, no per-document scoping.
// `sameOriginOnly` is the CSRF control here, since the axis is cookie-authenticated.
app.all('/api/:groupId/couch/:db{/*couchPath}', sameOriginOnly, isAuthenticated, permitOnGroupIf('can_administer_couchdb_server'), largeJson, require('./routes/editor-couch-proxy.js'))
// Run-5 #6: the single-document read is /group-responses/read (same can_access_data gate); the
// duplicate GET /api/:groupId/:docId had no caller and is gone.
// Writes any document in the group database, so membership alone is not enough (audit run-1 #6).
// Owner ruling: roster importers or upload managers of THIS group may write; nobody may delete.
app.put('/api/:groupId/:docId', isAuthenticated, belongsToGroup, permitOnGroupIfEither(['can_import_roster', 'can_access_uploads']), require('./routes/group-doc-write.js'))
app.post('/api/:groupId/:docId', isAuthenticated, belongsToGroup, permitOnGroupIfEither(['can_import_roster', 'can_access_uploads']), require('./routes/group-doc-write.js'))
app.delete('/api/:groupId/:docId', isAuthenticated, belongsToGroup, (req, res) => res.status(405).send({ error: 'delete_not_allowed' }))
if (process.env.T_LEGACY === "true") {
  // @security this route had no auth middleware at all, so a caller who knew a group id could write
  // to its database. It is the same handler as `/api/:groupId/upload`, which has always required the
  // upload token; requiring it here too is the fix. T_LEGACY deployments must send the token.
  app.post('/upload/:groupId', hasUploadToken, largeJson, largeText, require('./routes/group-upload.js'))
}
app.get('/api/csv/:groupId/:formId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSV)
app.get('/api/csv/:groupId/:formId/:year/:month', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSV)
app.get('/api/csv-sanitized/:groupId/:formId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSV)
app.get('/api/csv-sanitized/:groupId/:formId/:year/:month', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSV)
app.post('/api/create/csvDataSet/:groupId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSVDataSet)
// POST behind sameOriginOnly: a cross-site GET navigation carries the cookie and no Origin (audit run-1 #16).
app.post('/api/create/csvDataSets/:datasetsId{/:sharedCsvTemplateId}', sameOriginOnly, allowIfUser1, generateCSVDataSetsRoute)
app.post('/api/create/csvDataSet-sanitized/:groupId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), generateCSVDataSet)
app.get('/apis/listCSVDatasets/:groupId/:pageIndex/:pageSize', isAuthenticated, belongsToGroup, listCSVDataSets)
app.get('/apis/CSVDatasetDetail/:datasetId', isAuthenticated, getDatasetDetail)

// @security These routes list every group name and count, so they require a session (registry: security/unauthenticated-routes.js).
// Operators: an external consumer polling /usage anonymously now gets 401 and must present a session.
app.get('/api/usage', isAuthenticated, require('./routes/usage'));
// For backwards compatibility for older consumers of this API.
app.get('/usage', isAuthenticated, require('./routes/usage'));
app.get('/usage/:startdate', isAuthenticated, require('./routes/usage'));
app.get('/usage/:startdate/:enddate', isAuthenticated, require('./routes/usage'));

// Static assets.
app.use('/client', express.static('/tangerine/client/dev'));
// The editor shell carries a Content-Security-Policy (security/editor-csp.js); the PWA does not.
const { setEditorCsp } = require('./security/editor-csp.js')
// Group content reads carry the file version an editor save sends back as baseVersion (F3).
const { setFileVersion } = require('./routes/file-version.js')
app.use('/', express.static('/tangerine/editor/dist/tangerine-editor', { setHeaders: setEditorCsp }));
app.use('/app/:group/', express.static('/tangerine/editor/dist/tangerine-editor', { setHeaders: setEditorCsp }));
// Run-5 #13: each cookie route answers its caller's verb only; a GET never writes, so an old browser's
// cookie GET without Origin (admitted in same-origin.js) cannot be turned into a write.
app.get('/app/:group/media-list', isAuthenticated, permitOnGroupIf('can_access_media'), require('./routes/group-media-list.js'));
// Tablet-uploaded files run no script on the editor origin, whichever group-content mount serves them (audit run-3 #32).
const sandboxClientUploads = require('./middleware/sandbox-client-uploads.js')
app.use(sandboxClientUploads)
app.get('/app/:groupId/csv-headers/:formId', isAuthenticated, belongsToGroup, require('./routes/group-csv-headers.js'));
app.get('/app/:groupId/csv-templates/list', isAuthenticated, belongsToGroup, require('./routes/group-csv-templates-list.js'));
app.post('/app/:groupId/csv-templates/create', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./routes/group-csv-templates-create.js'));
app.get('/app/:groupId/csv-templates/read/:templateId', isAuthenticated, belongsToGroup, require('./routes/group-csv-templates-read.js'));
app.post('/app/:groupId/csv-templates/update', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./routes/group-csv-templates-update.js'));
app.delete('/app/:groupId/csv-templates/delete/:templateId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./routes/group-csv-templates-delete.js'));
app.post('/app/:group/media-upload', isAuthenticated, permitOnGroupIf('can_manage_media'), upload.any(), require('./routes/group-media-upload.js'));
app.use('/app/:group/client-media-upload', hasDeviceOrUploadToken, require('./routes/upload-author-gate.js').requireMediaCredential, upload.any(), require('./routes/group-client-upload.js'));
app.post('/app/:group/media-delete', isAuthenticated, permitOnGroupIf('can_manage_media'), require('./routes/group-media-delete.js'));
app.use('/app/:group/assets', isAuthenticated, belongsToGroup, function (req, res, next) {
  let contentPath = `/tangerine/groups/${req.params.group}/client`
  return express.static(contentPath, { setHeaders: setFileVersion }).apply(this, arguments);
});
app.use('/app/:group/files', isAuthenticated, belongsToGroup, function (req, res, next) {
  let contentPath = `/tangerine/groups/${req.params.group}/`
  return express.static(contentPath).apply(this, arguments);
});


// Device credential / lock / password-reset API. Admin actions need a session; device polls take the device/upload token; refresh self-verifies.
const deviceCredentialRoutes = require('./routes/device-credential-issue.js')
const deviceLockRoutes = require('./routes/device-lock.js')
const devicePasswordResetRoutes = require('./routes/device-password-reset.js')
app.post('/app/:groupId/device/:deviceId/credential/issue', registrationLimiter, hasDeviceOrUploadToken, deviceCredentialRoutes.issue)
app.post('/app/:groupId/device/:deviceId/credential/refresh', deviceCredentialRoutes.refresh)
// D66 cross-device CONSUMPTION: sign in on a NEW device against the `{groupId}-accounts` store and
// adopt the bound profile (device-facing; the account grants zero rights — data still gates on trust).
app.post('/app/:groupId/device/:deviceId/account/login', authLimiter, hasDeviceOrUploadToken, deviceCredentialRoutes.accountLogin)
// D67a FORCE-CHANGE: user rotates an admin-set temp password (the 409 must_change_password case),
// then completes login in one call (device-facing; still gates on trust + scope).
app.post('/app/:groupId/device/:deviceId/account/change-password', resetLimiter, hasDeviceOrUploadToken, deviceCredentialRoutes.accountChangePassword)
// S3c: live entry-code validation for the self-registration wizard (creates nothing).
app.post('/app/:groupId/registration/code-precheck', registrationLimiter, hasDeviceOrUploadToken, deviceCredentialRoutes.precheckCode)
// Public improved-sync governance the wizard reads LIVE (registrationMode/defaultTrust/defaultDirection/
// reusableEntryCode/codeRequired); never the entryCode itself. GET + POST for client-transport flexibility.
app.get('/app/:groupId/registration/config', hasDeviceOrUploadToken, deviceCredentialRoutes.registrationConfig)
app.post('/app/:groupId/registration/config', hasDeviceOrUploadToken, deviceCredentialRoutes.registrationConfig)
// S3d: resolve a personal QR token / claim-by-field code to a pre-created profile (creates nothing).
app.post('/app/:groupId/registration/claim', registrationLimiter, hasDeviceOrUploadToken, deviceCredentialRoutes.claimResolve)
app.post('/app/:groupId/device/:deviceId/lock', isAuthenticated, permitOnGroupIf('can_access_devices'), deviceLockRoutes.lockDevice)
app.post('/app/:groupId/device/:deviceId/unlock', isAuthenticated, permitOnGroupIf('can_access_devices'), deviceLockRoutes.unlockDevice)
app.get('/app/:groupId/device/:deviceId/lock-state', hasDeviceOrUploadToken, deviceLockRoutes.getLockState)
app.post('/app/:groupId/device/:deviceId/lock-drain-complete', hasDeviceOrUploadToken, deviceLockRoutes.completeDrain)
// Improved SP1 (D50, step 3 UI) — admin device inventory listing + per-user trust (replicates the
// trust into the device bindings so the listing stays accurate).
const improvedDeviceRoutes = require('./routes/improved-devices.js')
app.get('/app/:groupId/improved-devices', isAuthenticated, permitOnGroupIf('can_access_devices'), improvedDeviceRoutes.list)
// FINDING 52 — users with no improved device document at all, so an admin can approve a user
// whose tablet has never completed an issue. Same gate as the listing it sits beside.
const deviceExportRoutes = require('./routes/device-export.js')
app.get('/app/:groupId/improved-devices/export.csv', isAuthenticated, permitOnGroupIf('can_access_devices'), deviceExportRoutes.exportCsv)
app.get('/app/:groupId/improved-devices/unassigned-users', isAuthenticated, permitOnGroupIf('can_access_devices'), improvedDeviceRoutes.unassignedUsers)
app.get('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getUserTrust)
app.post('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserTrust)
// A dry run of the Sync Setup screen's group-wide reset. Gated on the SAME permission as the
// action it precedes (`/nest/group/sync/:groupId`, core.module.ts), not the per-user scope permission:
// it is a property of the group's sync settings, and the screen that shows it is behind that gate.
app.get('/app/:groupId/user-sync/reset-preview', isAuthenticated, permitOnGroupIf('can_access_configure_sync'), improvedDeviceRoutes.userSyncResetPreview)
app.get('/app/:groupId/user/:userProfileId/sync-scope', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getUserSync)
app.post('/app/:groupId/user/:userProfileId/sync-scope', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserSync)
app.get('/app/:groupId/user/:userProfileId/claim-status', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getClaimStatus)
app.post('/app/:groupId/user/:userProfileId/claim-reuse', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.allowClaimReuse)
// S3d Door B — per-user personal registration token now lives in the server-only store (never the
// client-replicated profile). Mint/revoke/read are admin-authenticated; the token is generated server-side.
app.get('/app/:groupId/user/:userProfileId/registration-token', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getUserToken)
app.post('/app/:groupId/user/:userProfileId/registration-token/mint', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.mintUserToken)
app.post('/app/:groupId/user/:userProfileId/registration-token/revoke', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.revokeUserToken)
// Sign-in codes — the BULK half of the same store, so a group onboards a school at a time instead of one
// user at a time. Core rather than the roster module: a code is a device concern, and a user who
// self-registered or arrived from any other feed needs one on identical terms.
const registrationCodeRoutes = require('./routes/registration-codes.js')
app.get('/app/:groupId/registration-codes', isAuthenticated, permitOnGroupIf('can_access_security'), registrationCodeRoutes.listCodes)
app.post('/app/:groupId/registration-codes/mint', isAuthenticated, permitOnGroupIf('can_access_security'), registrationCodeRoutes.mintCodes)
// Plaintext live-code backup for an admin who lost printed slips. Same guard as minting; a weaker
// posture than "shown once", so it is a separate explicit call. See exportLiveCodes.
app.get('/app/:groupId/registration-codes/export', isAuthenticated, permitOnGroupIf('can_access_security'), registrationCodeRoutes.exportCodes)
// S3e (D66/D67a) — per-group tablet-user account store (`{groupId}-accounts`). Admin CRUD; the
// account authenticates a first online login but grants ZERO rights (data still gates on trust+scope).
const groupAccountRoutes = require('./routes/group-accounts.js')
app.get('/app/:groupId/user/:userProfileId/account', isAuthenticated, permitOnGroupIf('can_manage_group_users'), groupAccountRoutes.getAccount)
app.post('/app/:groupId/user/:userProfileId/account', isAuthenticated, permitOnGroupIf('can_manage_group_users'), groupAccountRoutes.upsertAccount)
app.post('/app/:groupId/user/:userProfileId/account/reset', resetLimiter, isAuthenticated, permitOnGroupIf('can_manage_group_users'), groupAccountRoutes.resetAccountPassword)
app.post('/app/:groupId/user/:userProfileId/account/set-active', isAuthenticated, permitOnGroupIf('can_manage_group_users'), groupAccountRoutes.setAccountActive)
// D66 prerequisite — server-side username uniqueness check for the wizard (device-facing; creates nothing).
app.get('/app/:groupId/account/username-available', registrationLimiter, hasDeviceOrUploadToken, groupAccountRoutes.usernameAvailable)
// D67a enforcement — device-facing status probe so an already-onboarded tablet can detect an admin
// password reset (mustChangePassword) WITHOUT the password and without ever exposing the hash.
app.get('/app/:groupId/device/:deviceId/account/status', hasDeviceOrUploadToken, groupAccountRoutes.accountStatus)
app.post('/app/:groupId/device/:deviceId/reset-approve', isAuthenticated, permitOnGroupIf('can_access_security'), devicePasswordResetRoutes.approveReset)
app.get('/app/:groupId/device/:deviceId/reset-state', hasDeviceOrUploadToken, devicePasswordResetRoutes.getResetState)
app.post('/app/:groupId/device/:deviceId/reset-acknowledge', hasDeviceOrUploadToken, devicePasswordResetRoutes.acknowledgeReset)

// Location List API
app.get('/app/:groupId/location-lists/read', isAuthenticated, belongsToGroup, require('./routes/group-location-lists-read.js'));

app.put('/app/:groupId/location-list/create', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./routes/group-location-list-create.js'));
//app.use('/app/:groupId/location-list/read', require('./routes/group-location-list-read.js'));
app.put('/app/:groupId/location-list/update', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./routes/group-location-list-update.js'));
const groupSettings = require('./routes/group-settings.js');
app.use('/app/:groupId/settings/app', isAuthenticated, permitOnGroupIf('can_access_releases'), groupSettings.appSettings);
app.use('/app/:groupId/settings/data-exports', isAuthenticated, permitOnGroupIf('can_access_download_csv'), groupSettings.dataExports);
app.post('/app/:groupId/location-list/delete', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./routes/group-location-list-delete.js'));

// The group is not in a /csv URL; csvDownloadGate reads it from the csv_datasets doc that lists the file (audit run-1 #18).
const csvDownloadGate = require('./middleware/csv-download-gate.js')
app.use('/csv/', isAuthenticated, csvDownloadGate, express.static('/csv/'));

app.use('/releases/', allowListedFraming)
app.use('/releases/', express.static('/tangerine/client/releases'))
app.use('/client/', express.static('/tangerine/client/builds/dev'))

app.use('/editor/:group/content/assets', isAuthenticated, belongsToGroup, function (req, res, next) {
  let contentPath = '/tangerine/client/content/assets'
  clog("Setting path to " + contentPath)
  return express.static(contentPath).apply(this, arguments);
});
// No membership gate on purpose: app-config.json is fetched during group bootstrap, before the editor holds a group-scoped token.
// Response data and every mutation stay gated; accepted residual: any signed-in user can read another group's authoring content.
app.use('/editor/:group/content', isAuthenticated, belongsToGroup, function (req, res, next) {
  let contentPath = `/tangerine/groups/${req.params.group}/client`
  return express.static(contentPath, { setHeaders: setFileVersion }).apply(this, arguments);
});

const queueNewGroupMiddleware = function (req, res, next) {
  newGroupQueue.push(req.body.groupName)
  next()
}

app.post('/editor/release-apk/:group', isAuthenticated, permitOnGroupIf('can_access_releases'), releaseAPK)

app.post('/editor/release-pwa/:group/', isAuthenticated, permitOnGroupIf('can_access_releases'), releasePWA)

// The release call carries the upload key in the POST body; no GET-with-key-in-URL route, since a '/' in a form title
// would split into an extra segment and be read as :uploadKey. The client encodes appName.
app.post('/editor/release-online-survey-app/:groupId/:formId/:releaseType/:appName/', isAuthenticated, permitOnGroupIf('can_access_releases'), releaseOnlineSurveyApp)

app.post('/editor/unrelease-online-survey-app/:groupId/:formId/:releaseType/', isAuthenticated, permitOnGroupIf('can_access_releases'), unreleaseOnlineSurveyApp)

app.post('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./routes/editor-file-save.js'))

// Editor collaboration presence (routes/editor-presence.js). The group comes from the body, so it is gated like a form write.
app.post('/editor/presence/heartbeat', isAuthenticated, permitOnGroupIf('can_manage_forms'), editorPresence.heartbeat)
app.post('/editor/presence/leave', isAuthenticated, permitOnGroupIf('can_manage_forms'), editorPresence.leave)
app.get('/editor/presence/groups', isAuthenticated, editorPresence.listGroups)
app.get('/editor/presence/:groupId', isAuthenticated, belongsToGroup, editorPresence.getGroup)
  
app.delete('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./routes/editor-file-delete.js'))

app.get('/groups', isAuthenticated, async function (req, res) {
  try {
    const groups = await getGroupsByUser(req.user.name);
    res.send(groups);
  } catch (error) {
    res.sendStatus(500)
  }
})

app.get('/groups/:username', isAuthenticated, getUserGroupsRoute)

app.post('/groups/:groupName/addUserToGroup', isAuthenticated, permitOnGroupIf('can_manage_group_users'), require('./routes/group-add-user.js'))

app.get('/groups/users/byGroup/:groupName', isAuthenticated, permitOnGroupIf('can_manage_group_users'), async (req, res) => {
  try {
    const groupName = req.params.groupName;
    // Mango search in Arrays, Documentation in : https://stackoverflow.com/questions/43892556/mango-search-in-arrays-couchdb
    await USERS_DB.createIndex({ index: { fields: ['groups[].groupName'] }, type: 'json' });
    const results = await USERS_DB.find({ selector: { 'groups': { $elemMatch: { groupName } } } });
    const data = results.docs.map(result => {
      return {
        _id: result._id,
        username: result.username,
        email: result.email,
        firstName: result.firstName,
        roles: result.groups.find(group => group.groupName === groupName).roles,
        lastName: result.lastName
      }
    });
    res.send({ data, statusCode: 200, statusMessage: 'ok' })
  } catch (error) {
    console.log(error);
    res.sendStatus(500);
  }
})

app.get('/groups/users/byGroupAndUsername/:groupName/:username', isAuthenticated, permitOnGroupIf('can_manage_group_users'), async (req, res) => {
  try {
    const groupName = req.params.groupName;
    const username = req.params.username;
    // Mango search in Arrays, Documentation in : https://stackoverflow.com/questions/43892556/mango-search-in-arrays-couchdb
    await USERS_DB.createIndex({ index: { fields: ['groups[].groupName'] }, type: 'json' });

    const results = await USERS_DB.find({
      selector: {
        groups: { $elemMatch: { groupName } },
        // Escaped: a search TERM, not a caller-written pattern. The group filter already bounds what
        // this can return, so nothing is disclosed that `can_manage_group_users` did not already
        // allow — but a crafted pattern still burns CouchDB time. See util/safe-names.js.
        username: { '$regex': `(?i)${escapeRegExp(username)}` }
      }
    });
    const data = results.docs.map(result => {
      return {
        _id: result._id,
        username: result.username,
        email: result.email,
        firstName: result.firstName,
        lastName: result.lastName
      }
    });
    res.send({ data, statusCode: 200, statusMessage: 'ok' })
  } catch (error) {
    console.log(error);
    res.sendStatus(500);
  }
})

app.patch('/groups/removeUserFromGroup/:groupName', isAuthenticated, permitOnGroupIf('can_manage_group_users'), async (req, res) => {
  try {
    const username = req.body.username;
    const groupName = req.params.groupName;
    const user = await findUserByUsername(username);
    if (user && user._id) {
      user.groups = user.groups.filter(group => group.groupName !== groupName);
      const data = await USERS_DB.put(user);
      res.send({ statusCode: 200, data, statusMessage: `User: ${username} removed from Group: ${groupName}` })
    }
  } catch (error) {
    console.log(error);
    res.sendStatus(500);
  }
})

app.post('/permissions/addRoleToGroup/:groupId', 
          isAuthenticated, permitOnGroupIfAll(['can_manage_group_roles']), addRoleToGroup);

// Roles and what each grants: for whoever manages roles or gives users a role (Security screens).
app.get('/rolesByGroupId/:groupId/role/:role', isAuthenticated, permitOnGroupIfEither(['can_manage_group_roles', 'can_manage_group_users']), findRoleByName);
app.get('/rolesByGroupId/:groupId/roles', isAuthenticated, permitOnGroupIfEither(['can_manage_group_roles', 'can_manage_group_users']), getAllRoles);
app.post('/permissions/updateRoleInGroup/:groupId', isAuthenticated, permitOnGroupIfAll(['can_manage_group_roles']), updateRoleInGroup);

app.use('/mysql-api', isAuthenticated, permitOnGroupIfAll(['can_access_mysql_api']), tangerineMySQLApi);

/**
 * @function`getDirectories` returns an array of strings of the top level directories found in the path supplied
 * @param {string} srcPath The path to the directory
 */
const getDirectories = srcPath => fs.readdirSync(srcPath).filter(file => fs.lstatSync(path.join(srcPath, file)).isDirectory())

/**
 * Gets the list of all the existing groups from the content folder
 * Listens for the changes feed on each of the group's database
 */
function allGroups() {
  const CONTENT_PATH = '/tangerine/groups/'
  const groups = getDirectories(CONTENT_PATH)
  return groups.map(group => group.trim()).filter(groupName => groupName !== '.git')
}

const runPaidWorker = require('./paid-worker.js')
async function keepAlivePaidWorker() {
  let state = {}
  while(true) {
    try {
      state = await runPaidWorker()
      if (state.batchMarkedPaid === 0) {
        //log.info('No responses marked as paid. Sleeping...')
        await sleep(10*1000)
      } else {
        log.info(`Marked ${state.batchMarkedPaid} responses as paid.`)
      }
    } catch (error) {
      log.error(error.message)
      console.log(error)
      await sleep(10*1000)
    }
  }
}
keepAlivePaidWorker()

// `tangyModules` is passed through so a module can invalidate the memoised location lists after
// writing one. `hook()` invokes hooks as methods of `module.hooks`, so `this` is not the instance, and
// re-requiring the factory would build a second, unshared one.
await tangyModules.hookAvailable('declareAppRoutes', {app, tangyModules})

}
