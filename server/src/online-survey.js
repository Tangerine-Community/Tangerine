const DB = require('./db.js');
const GROUPS_DB = new DB('groups');
const { v4: uuidV4 } = require('uuid');
const createFormKey = () => uuidV4();
const { createSurveyJWT, verifySurveyJWT } = require('./auth-utils');
const { isSafeCallerDocId, assertSafeGroupId } = require('./util/safe-names.js');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { mutateGroupDoc } = require('./util/mutate-group-doc.js');
const { getOrNull } = require('./util/couch-docs.js');
const { tokenMayWrite } = require('./security/upload-token-scope.js');
const { groupExists } = require('./security/group-exists.js');

// Set by the server for delivery and attribution, never by a respondent.
const SERVER_SET_FIELDS = ['accessUserIds', 'createdBy'];

const login = async (req, res) => {
  try {

    const { groupId, accessCode } = req.params;

    // Unauthenticated: opening a name that is not a group would make PouchDB CREATE that database
    // with the admin credential. Only a group listed in `groups`, and never created here.
    if (!(await groupExists(groupId))) {
      return res.status(401).send({ data: 'Invalid Credentials' });
    }
    const groupDb = new DB(groupId, { skip_setup: true })
    let options = { key: accessCode, include_docs: true, reduce: false }
    if (req.params.limit) {
      options.limit = req.params.limit
    }
    if (req.params.skip) {
      options.skip = req.params.skip
    }
    const results = await groupDb.query('responsesByUserProfileShortCode', options);
    const docs = results.rows.map(row => row.doc)
    const userProfileDoc = docs.find(doc => doc.form.id === 'user-profile');

    if (userProfileDoc) {
      // A survey login, never a session (auth-utils createSurveyJWT). It carries the user-profile _id
      // so saveResponse can stamp tangerineModifiedByUserId, which CSV/reporting joins on, and the
      // group so it cannot be presented to another group's survey.
      const token = createSurveyJWT({ accessCode, groupId, userProfileId: userProfileDoc._id });
      return res.status(200).send({ data: { token } });
    } else {
      return res.status(401).send({ data: 'Invalid Credentials' });
    }
  } catch (error) {
    console.error(error);
    return res.status(500).send({ data: 'An error occurred attempting to login' });
  }
}

// A LOCKED survey requires a valid survey-issuer JWT for this group naming an existing profile; shared by
// saveResponse and the media route. Answers { claims } (undefined without a valid login) or { refused: true }.
const requireSurveyLogin = async (req, db) => {
  const { groupId } = req.params;
  const authToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
    (req.cookies && req.cookies.Authorization) || '';
  let claims = authToken ? verifySurveyJWT(authToken) : undefined;
  if (claims && (claims.groupId !== groupId || !claims.userProfileId)) { claims = undefined }
  if (claims) {
    const profile = await db.get(claims.userProfileId).catch(() => null);
    if (!profile || !profile.form || profile.form.id !== 'user-profile') { claims = undefined }
  }
  if (req.onlineSurvey && req.onlineSurvey.locked && !claims) {
    return { refused: true };
  }
  return { claims };
};

// Where survey media lives. A setter for specs; production is always /tangerine/client.
const surveyMediaPaths = { clientRoot: '/tangerine/client' };
const surveyUploadsDir = (groupId) =>
  path.join(surveyMediaPaths.clientRoot, 'content/groups', assertSafeGroupId(groupId), 'client-uploads');
const surveyPendingRoot = (groupId) => path.join(surveyUploadsDir(groupId), '.survey-pending');

// Move every staged file of ONE response into client-uploads. Exclusive: a name already there is kept
// and logged, never overwritten. Errors are logged, never thrown.
const promoteSurveyMedia = async (groupId, responseId) => {
  try {
    if (!isSafeCallerDocId(responseId)) return;
    const uploads = surveyUploadsDir(groupId);
    const pending = path.join(surveyPendingRoot(groupId), responseId);
    let names;
    try { names = await fsp.readdir(pending) } catch (e) { return }
    for (const name of names) {
      try {
        await fsp.copyFile(path.join(pending, name), path.join(uploads, name), fs.constants.COPYFILE_EXCL);
      } catch (e) {
        console.error(`survey media ${groupId}/${name} not published: ${e.code || e.message}`);
      }
    }
    await fsp.rm(pending, { recursive: true, force: true });
  } catch (error) {
    console.error(error);
  }
};

const saveResponse = async (req, res) => {
  try {
    const { groupId, formId } = req.params;

    const db = new DB(groupId);
    const data = req.body;
    // hasSurveyUploadKey admitted the URL form as a published survey of this group. The body must BE
    // that form's response; a respondent never writes any other kind of document.
    if (!data || typeof data !== 'object' || !data.form || data.form.id !== formId) {
      return res.status(400).send('Response is not for this survey');
    }
    if (formId === 'user-profile') {
      return res.status(400).send('A survey cannot create a user profile');
    }
    data.formId = formId;
    // The write runs with the admin CouchDB credential, so the body may not name a design doc or any
    // other non-plain id: `_design/roster-guard` would replace the group's validator.
    if (data._id !== undefined && !isSafeCallerDocId(data._id)) {
      return res.status(400).send('Invalid document id');
    }
    // A respondent only ever ADDS a response. An existing id (plus its _rev) would replace any
    // document in the group, the roster included.
    if (data._rev !== undefined) {
      return res.status(400).send('A survey response cannot update a document');
    }
    // The same write scope as the upload token: a form response, never a server-owned or roster-owned
    // document (security/upload-token-scope.js). A new document, so there is no stored one to compare.
    if (!tokenMayWrite(data, null, groupId)) {
      return res.status(403).send({ error: 'refused_document' });
    }
    for (const field of SERVER_SET_FIELDS) { delete data[field] }
    if (data._id !== undefined) {
      const existing = await getOrNull(db, data._id);
      if (existing) {
        return res.status(409).send('Document already exists');
      }
    }
    const { refused, claims } = await requireSurveyLogin(req, db);
    if (refused) {
      return res.status(401).send('Sign in with your access code again');
    }
    if (claims) {
      data.tangerineModifiedByUserId = claims.userProfileId;
      data.userProfileId = claims.userProfileId;
      data.tangerineModifiedOn = Date.now();
    }
    const saved = await db.post(data);
    // The media this respondent staged for this response (routes/online-survey-media.js) is published
    // only now that the response exists. Never fails the save: the response is already written.
    await promoteSurveyMedia(groupId, data._id || (saved && saved.id));
    return res.status(200).send({ data: 'Response Saved Successfully' });
  } catch (error) {
    console.error(error);
    return res.status(500).send('Could not save response');
  }
};

// Publish and unpublish change only this form's `onlineSurveys` entry through mutateGroupDoc (retried on
// concurrent saves; a save that never lands is reported).
const saveErrorStatus = (error) => [404, 409, 504].includes(error && error.status) ? error.status : 500

const publishSurvey = async (req, res) => {
  try {
    const { formId, groupId } = req.params;
    // A survey writes with the admin credential; it must never be able to create identity documents.
    if (formId === 'user-profile') {
      return res.status(400).send('user-profile cannot be published as an online survey');
    }
    const locked = (req.body || {}).locked || false;
    const surveyInfo = await mutateGroupDoc(GROUPS_DB, groupId, (data) => {
      const info = {
        formId,
        published: true,
        updatedOn: new Date(),
        updatedBy: req.user.name,
        uploadKey: createFormKey(),
        locked: locked
      };
      data.onlineSurveys = [...(data.onlineSurveys || []).filter((e) => e.formId !== formId), info];
      return info;
    });
    return res.status(200).send(surveyInfo);
  } catch (error) {
    console.error(error);
    return res.status(saveErrorStatus(error)).send('Could not publish survey');
  }
};

const unpublishSurvey = async (req, res) => {
  try {
    const { formId, groupId } = req.params;
    await mutateGroupDoc(GROUPS_DB, groupId, (data) => {
      const survey = (data.onlineSurveys || []).find((e) => e.formId === formId);
      if (!survey) { throw Object.assign(new Error(`${formId} is not an online survey`), { status: 404 }) }
      survey.published = false;
      survey.updatedBy = req.user.name;
      survey.updatedOn = new Date();
      delete survey.uploadKey;
    });
    return res.status(200).send({ data: 'Survey Unpublished Successfully' });
  } catch (error) {
    console.error(error);
    return res.status(saveErrorStatus(error)).send('Could not unpublish survey');
  }
};

// Which forms of the group are online surveys, for any member (belongsToGroup): the Online Surveys
// deploy screen and the case event screen. An ALLOW-LIST of fields, so the upload key (the credential
// has-online-survey-upload-key.js accepts) and anything added to a survey later never leave the server.
const SURVEY_LIST_FIELDS = ['formId', 'published', 'locked', 'updatedOn', 'updatedBy'];
const surveyListView = (survey) => Object.fromEntries(SURVEY_LIST_FIELDS
  .filter((field) => survey[field] !== undefined)
  .map((field) => [field, survey[field]]));

const getOnlineSurveys = async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!groupId) {
      return res.status(400).send('Missing group');
    }
    const data = await GROUPS_DB.get(groupId);
    return res.status(200).send({ data: (data.onlineSurveys || []).map(surveyListView) });
  } catch (error) {
    res.status(500).send('Could not find survey');
  }
}

module.exports = {
  login,
  saveResponse,
  requireSurveyLogin,
  surveyMediaPaths,
  surveyPendingRoot,
  surveyUploadsDir,
  publishSurvey,
  unpublishSurvey,
  getOnlineSurveys
}