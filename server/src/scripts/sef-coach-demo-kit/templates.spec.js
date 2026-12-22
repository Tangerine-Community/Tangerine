const { pickTemplates, bundleTemplates, loadTemplates } = require('./templates')
const { FORMS } = require('./plan')

const mk = (id, curriculumId, inputs = {}, extra = {}) => ({
  _id: id, _rev: '1-a', metadata: { m: 1 }, curriculumId, itemId: 'item1',
  items: [{ inputs: [{ name: 'sourceResponseId', value: 'r-' + id }].concat(Object.entries(inputs).map(([name, value]) => ({ name, value }))) }],
  ...extra
})
const res = (id) => ({ _id: 'r-' + id, _rev: '2-b', metadata: { m: 2 }, items: [{ inputs: [{ name: 'x', value: 1 }] }] })
const byId = (...ids) => new Map(ids.map((i) => ['r-' + i, res(i)]))

test('ignores demoSeed logs, logs with absent response, logs without itemId', () => {
  const logs = [mk('student-log_1', 'A', {}, { demoSeed: 'demo-kit' }), mk('student-log_2', 'A'), mk('student-log_3', 'A', {}, { itemId: undefined })]
  const { templates, missing } = pickTemplates(logs, byId('student-log_1', 'student-log_3'), ['A'])
  expect(templates.get('A')).toEqual([])
  expect(missing).toEqual(['A'])
})

test('missing names the form with no pair', () => {
  const { templates, missing } = pickTemplates([mk('student-log_1', 'A')], byId('student-log_1'), ['A', 'B'])
  expect(missing).toEqual(['B'])
  expect(templates.get('A')).toHaveLength(1)
})

test('skips re-sits: repeat above 1 or an _rN id suffix; keeps repeat 1 (a first sitting) and an absent repeat', () => {
  const logs = [
    mk('student-log_1', 'A', { repeat: 1 }), mk('student-log_2', 'A', { repeat: 2 }), mk('student-log_3', 'A'),
    mk('student-log_4_r2', 'A'), mk('student-log_5', 'A', { repeat: '3' })
  ]
  const { templates } = pickTemplates(logs, byId('student-log_1', 'student-log_2', 'student-log_3', 'student-log_4_r2', 'student-log_5'), ['A'])
  expect(templates.get('A').map((p) => p.log.items[0].inputs[0].value)).toEqual(['r-student-log_1', 'r-student-log_3'])
})

test('skips a log whose response is a kit response, even when the log lost its own demoSeed', () => {
  const kit = { ...res('student-log_1'), demoSeed: 'demo-kit' }
  const responses = new Map([['r-student-log_1', kit], ['r-student-log_2', res('student-log_2')]])
  const { templates } = pickTemplates([mk('student-log_1', 'A'), mk('student-log_2', 'A')], responses, ['A'])
  expect(templates.get('A').map((p) => p.log.items[0].inputs[0].value)).toEqual(['r-student-log_2'])
})

test('returned pairs carry no _id, _rev, metadata and are clones', () => {
  const logs = [mk('student-log_1', 'A')]
  const responses = byId('student-log_1')
  const { templates } = pickTemplates(logs, responses, ['A'])
  const { response, log } = templates.get('A')[0]
  for (const d of [response, log]) ['_id', '_rev', 'metadata'].forEach((k) => expect(d).not.toHaveProperty(k))
  log.items[0].inputs[0].value = 'changed'; response.items[0].inputs[0].value = 'changed'
  expect(logs[0]._id).toBe('student-log_1')
  expect(logs[0].items[0].inputs[0].value).toBe('r-student-log_1')
  expect(responses.get('r-student-log_1').items[0].inputs[0].value).toBe(1)
})

test('non-moving logs come before moving ones', () => {
  const logs = [mk('student-log_1', 'A', { destinationCurriculumId: 'B' }), mk('student-log_2', 'A', { destinationCurriculumId: 'A' })]
  const { templates } = pickTemplates(logs, byId('student-log_1', 'student-log_2'), ['A'])
  expect(templates.get('A').map((p) => p.log.items[0].inputs[0].value)).toEqual(['r-student-log_2', 'r-student-log_1'])
})

test('forms not asked for are not returned', () => {
  const { templates } = pickTemplates([mk('student-log_1', 'Z')], byId('student-log_1'), ['A'])
  expect([...templates.keys()]).toEqual(['A'])
})

const SCRUBBED = ['groupId', 'buildId', 'buildChannel', 'deviceId', 'tangerineModifiedByUserId', 'tangerineModifiedByDeviceId',
  'createdBy', 'accessUserIds', 'location', 'collectedAt', 'classId', 'studentId', 'contestedBy', 'uploadDatetime', 'demoSeed']
const PERSONAL = ['currStudentName', 'studentName', 'className', 'studentId', 'classId', 'sourceResponseId', 'contestedScore', 'contestedPercentage']
const inputsOf = (d) => d.items.flatMap((i) => i.inputs)

test('bundleTemplates keeps one pair per distinct item, non-moving first, at most perForm', () => {
  const pair = (item, moved) => ({ response: { items: [] }, log: { itemId: item, items: [{ inputs: [{ name: 'tag', value: `${item}${moved ? '-moved' : ''}` }] }] } })
  const templates = new Map([['A', [pair('i1'), pair('i1'), pair('i2'), pair('i3'), pair('i4')]]])
  const out = bundleTemplates(templates, 3)
  expect(out.A.map((p) => p.log.items[0].inputs[0].value)).toEqual(['i1', 'i2', 'i3'])
})

test('bundleTemplates strips every source group, device, user and student trace', () => {
  const trace = Object.fromEntries(SCRUBBED.map((k) => [k, 'x']))
  const withInputs = (names) => ({ items: [{ inputs: names.concat(['syl_1']).map((name) => ({ name, value: 'Some Value' })) }] })
  const templates = new Map([['A', [{ response: { ...trace, ...withInputs(['currStudentName']) }, log: { ...trace, itemId: 'i1', ...withInputs(PERSONAL) } }]]])
  const { response, log } = bundleTemplates(templates).A[0]
  for (const d of [response, log]) {
    SCRUBBED.forEach((k) => expect(d).not.toHaveProperty(k))
    inputsOf(d).filter((i) => PERSONAL.includes(i.name)).forEach((i) => expect(i.value).toBe(''))
    expect(inputsOf(d).find((i) => i.name === 'syl_1').value).toBe('Some Value') // answers stay
  }
})

test('loadTemplates turns the bundled object back into the Map the kit uses', () => {
  const m = loadTemplates({ A: [{ response: {}, log: {} }] })
  expect(m instanceof Map).toBe(true)
  expect(m.get('A')).toHaveLength(1)
})

describe('the bundled sef-eval-templates.json', () => {
  const bundled = require('./sef-eval-templates.json')
  it('covers every form the plan writes, with distinct items for the current-group forms', () => {
    Object.values(FORMS).forEach((f) => expect((bundled[f] || []).length).toBeGreaterThan(0))
    ;['1herufi', '2herufi', '3kusimbua', '4kusimbua'].forEach((k) => {
      const items = bundled[FORMS[k]].map((p) => p.log.itemId)
      expect(new Set(items).size).toBe(items.length)
      expect(items.length).toBeGreaterThanOrEqual(2)
    })
  })
  it('carries no source group, device, user or student trace', () => {
    for (const pairs of Object.values(bundled)) for (const { response, log } of pairs) for (const d of [response, log]) {
      SCRUBBED.concat(['_id', '_rev', 'metadata']).forEach((k) => expect(d).not.toHaveProperty(k))
      inputsOf(d).filter((i) => PERSONAL.includes(i.name)).forEach((i) => expect(i.value).toBe(''))
    }
    expect(JSON.stringify(bundled)).not.toMatch(/group-[0-9a-f]{8}-/)
  })
})
