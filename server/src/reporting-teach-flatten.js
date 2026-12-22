/**
 * Shared teach-register flattening for both reporting workers (csv + mysql-js): one row per student with `sr_` columns.
 * Row id is `${registerId}-${studentId}`, so re-flattening is idempotent without a database key.
 */

const LIST_BY_TYPE = { attendance: 'attendanceList', behavior: 'studentBehaviorList', scores: 'scoreList' };

/** The per-student list property name for a teach register type, or null if not a teach register. */
function getTeachListName(type) { return LIST_BY_TYPE[type] || null; }

/** Extract a { inputName: value } map from a raw student-registration TangyFormResponse doc. */
function extractStudentValues(srDoc) {
  const values = {};
  ((srDoc && srDoc.items) || []).forEach(item => {
    ((item && item.inputs) || []).forEach(input => {
      if (!input || !input.name) { return; }
      values[input.name] = Array.isArray(input.value)
        ? input.value.filter(o => o && o.value === 'on').map(o => o.name).join(',')
        : input.value;
    });
  });
  return values;
}

/**
 * Build one per-student row.
 * @param item             a list entry from the register (carries `id`, maybe baked-in descriptive, + measurements)
 * @param studentValues    fresh values from the current student doc (or null → snapshot fallback)
 * @param registerContext  register-level fields to copy onto every row (classId handled specially)
 * @param descriptiveFields allowlist of descriptive field names to emit as sr_<field> ([] when sanitized)
 */
function buildStudentRow(item, studentValues, registerContext, descriptiveFields) {
  const row = {};
  const descriptive = descriptiveFields || [];
  // Register-level context first (skip classId — re-emitted as sr_classId below).
  Object.keys(registerContext || {}).forEach(k => {
    if (k === 'classId') { return; }
    if (registerContext[k] !== undefined) { row[k] = registerContext[k]; }
  });
  // Measurements / status from the list item; drop bare descriptive + id + classId (re-emitted as sr_).
  Object.keys(item || {}).forEach(k => {
    if (k === 'id' || k === 'classId' || descriptive.includes(k)) { return; }
    row[k] = item[k];
  });
  const studentId = item && item.id;
  if (studentId !== undefined && studentId !== null && studentId !== '') { row['sr_student_id'] = studentId; }
  const classId = (registerContext && registerContext.classId) || (item && item.classId);
  if (classId !== undefined && classId !== null && classId !== '') { row['sr_classId'] = classId; }
  descriptive.forEach(field => {
    const fresh = studentValues ? studentValues[field] : undefined;
    const val = (fresh !== undefined && fresh !== null && fresh !== '') ? fresh : (item ? item[field] : undefined);
    if (val !== undefined && val !== null && val !== '') { row['sr_' + field] = val; }
  });
  return row;
}

const SKIP_REGISTER_FIELDS = new Set(['_id', '_rev', 'collection', 'timestamp', 'uploadDatetime', 'lastModified', 'createdBy', 'collectedAt', 'tangerineModifiedByDeviceId']);

/**
 * The register's own plain values (text, number, true/false), such as submit time, GPS or a closed day.
 * @param doc a teach register doc
 * @returns {object} field name -> value, without lists, objects, nulls or couch/sync internals
 */
function registerFields(doc) {
  const out = {};
  Object.keys(doc || {}).forEach(k => {
    const v = doc[k];
    if (SKIP_REGISTER_FIELDS.has(k) || v === null || typeof v === 'object' || typeof v === 'function') { return; }
    out[k] = v;
  });
  return out;
}

/**
 * The items to write one row each for: the list, or one empty item so a register with no learners keeps a row.
 * @param list the register's per-student list
 * @returns {Array}
 */
function rowItems(list) { return Array.isArray(list) && list.length ? list : [null]; }

/**
 * Row id: `${registerId}-${studentId}` for a learner row, the register id for the register's own row.
 * @param registerId
 * @param studentId
 * @returns {string}
 */
function rowId(registerId, studentId) { return studentId ? `${registerId}-${studentId}` : registerId; }

module.exports = { getTeachListName, extractStudentValues, buildStudentRow, registerFields, rowItems, rowId };
