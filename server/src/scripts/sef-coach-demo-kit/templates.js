'use strict'
// Eval templates: real (non-seeded) { response, log } pairs. extract-templates.js picks them from a group that has
// real evals and bundles them, scrubbed, into sef-eval-templates.json; the kit only ever reads that file. Pure.

const inputsOf = (d) => (d.items || []).flatMap((i) => i.inputs || [])
const valueOf = (d, n) => (inputsOf(d).find((i) => i.name === n) || {}).value
const clone = (d) => { const c = JSON.parse(JSON.stringify(d)); delete c._id; delete c._rev; delete c.metadata; return c }
// the client writes repeat: 1 on every FIRST sitting; only 2 and up (or an _rN id) is a re-sit
const isResit = (log) => Number(valueOf(log, 'repeat')) > 1 || /_r\d+$/.test(log._id || '')
const moves = (log) => valueOf(log, 'destinationCurriculumId') !== log.curriculumId

function pickTemplates(logs, responsesById, formIds) {
  const templates = new Map(formIds.map((f) => [f, []]))
  for (const log of logs) {
    const list = templates.get(log.curriculumId)
    const response = responsesById.get(valueOf(log, 'sourceResponseId'))
    // a tablet rewrites a kit log without demoSeed, but its response keeps it
    if (!list || log.demoSeed || !log.itemId || !response || response.demoSeed || isResit(log)) continue
    list.push({ moved: moves(log), pair: { response: clone(response), log: clone(log) } })
  }
  // non-moving evals first, as the original seed does; Array sort is stable
  const out = new Map()
  for (const [f, list] of templates) out.set(f, list.sort((a, b) => a.moved - b.moved).map((x) => x.pair))
  return { templates: out, missing: formIds.filter((f) => !out.get(f).length) }
}

// Everything that ties a template to the group, device, user or child it was copied from. evalDocs and stamp
// write the target's own values; the rest must simply not travel.
const SCRUB_FIELDS = ['groupId', 'buildId', 'buildChannel', 'deviceId', 'tangerineModifiedByUserId', 'tangerineModifiedByDeviceId',
  'createdBy', 'accessUserIds', 'location', 'collectedAt', 'classId', 'studentId', 'contestedBy', 'uploadDatetime', 'demoSeed']
const SCRUB_INPUTS = ['currStudentName', 'studentName', 'className', 'studentId', 'classId', 'sourceResponseId', 'contestedScore', 'contestedPercentage']
function scrub(doc) {
  const d = JSON.parse(JSON.stringify(doc))
  SCRUB_FIELDS.forEach((k) => delete d[k])
  inputsOf(d).filter((i) => SCRUB_INPUTS.includes(i.name)).forEach((i) => { i.value = '' })
  return d
}

// -> { formId: [pair] }: one pair per distinct item (a student's evals in one form must use different items),
// in pickTemplates' order (non-moving first), at most perForm, scrubbed.
function bundleTemplates(templates, perForm = 4) {
  const out = {}
  for (const [f, list] of templates) {
    const seen = new Set()
    out[f] = list.filter((p) => !seen.has(p.log.itemId) && seen.add(p.log.itemId)).slice(0, perForm)
      .map((p) => ({ response: scrub(p.response), log: scrub(p.log) }))
  }
  return out
}

const loadTemplates = (bundled) => new Map(Object.entries(bundled))

module.exports = { pickTemplates, bundleTemplates, loadTemplates }
