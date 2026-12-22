const log = require('tangy-log').log;
const DB = require('../db.js');
const GROUPS_DB = new DB('groups');

// Sole authorization for the group-gate-exempt saveResponse route. Read the header with `req.get()`
// (case-insensitive), and keep the emptiness checks: a comparison of two absent values must never admit a caller.
const { definePolicy } = require('../security/policy.js');

module.exports = definePolicy({ name: 'survey-upload-key', scope: 'per-object', proof: 'online-survey.spec.js',
  describe: 'The upload key the survey was published with. Reaches one published form in one group and nothing else.' },
async (req, res, next) => {
  const errorMessage = `Permission denied at ${req.url}`;
  try {
    const { groupId, formId } = req.params;
    // The client sends this header as `formUploadToken` (online-survey-app forms-service.service.ts).
    const presented = req.get('formUploadToken');
    const data = (await GROUPS_DB.get(groupId)).onlineSurveys || [];
    const formData = data.find(e => e.formId === formId);
    // An unpublished survey has no key, and `unpublishSurvey` deletes it, so a missing stored key
    // means the survey is closed -- not that anything may be posted to it.
    const expected = formData && formData.published ? formData.uploadKey : undefined;
    if (presented && expected && presented === expected) {
      // saveResponse needs the row it was admitted on (locked or not) and must not re-read it.
      req.onlineSurvey = formData;
      next();
    } else {
      log.warn(errorMessage);
      res.status(401).send(errorMessage);
    }
  } catch (error) {
    log.warn(errorMessage);
    res.status(401).send(errorMessage);
  }
}
);
