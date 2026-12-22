/**
 * `ui/app.js` pipeline editor: Save must keep every definition field the form has no box for
 * (labelField, labels, per-input partitionBy and periods, `doc:` match). Runs in a `vm`, no jsdom.
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SOURCE = fs.readFileSync(path.join(__dirname, 'ui', 'app.js'), 'utf8')
const HELPERS = fs.readFileSync(path.join(__dirname, '..', '..', 'util', 'module-ui-helpers.js'), 'utf8')

function load () {
  // The page loads the shared helpers first (index.html), as the browser does: no module system there.
  const sandbox = { customElements: { define () {} }, HTMLElement: class {} }
  vm.runInNewContext(HELPERS, sandbox)
  sandbox.module = { exports: {} }
  vm.runInNewContext(SOURCE, sandbox)
  return sandbox.module.exports
}

// Cross-realm objects from the vm: compare as plain JSON.
const plain = (value) => JSON.parse(JSON.stringify(value))

const RIG = () => ({
  _id: 'integration-pipeline:coach-school-digest',
  _rev: '9-x',
  id: 'coach-school-digest',
  schemaVersion: 1,
  enabled: true,
  description: 'Cross-group digest',
  source: { groupId: 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847' },
  destination: { groupId: 'group-7636d0a5-5d76-49bb-8cd9-6d55da6f4cfa', formId: 'integration-digest' },
  locationLevels: ['Region', 'District', 'Shehia', 'School'],
  correlate: { by: 'location', levels: ['School'] },
  partitionBy: { by: 'location', fallback: 'doc:createdBy', labelField: 'input:username' },
  periods: ['current', 'week', 'month'],
  retain: { week: 8, month: 12 },
  inputs: [
    {
      id: 'evals',
      match: { 'doc:type': 'student-log' },
      aggregate: [
        { fn: 'count', as: 'n', label: 'Evaluations' },
        { fn: 'distinctCount', field: 'doc:studentId', as: 'students', label: 'Students Assessed' },
        { fn: 'avg', field: 'input:percentage', as: 'avgPercentage', label: 'Score average' }
      ],
      label: 'Evaluations'
    },
    {
      id: 'profile',
      match: { 'doc:type': 'response', 'doc:form.id': 'user-profile' },
      partitionBy: { fallback: 'doc:_id', labelField: 'input:teacher_no' },
      periods: ['current'],
      aggregate: [{ fn: 'count', as: 'n' }]
    },
    {
      id: 'reports',
      match: { 'doc:type': 'usage-log' },
      where: { 'doc:eventType': 'report-view' },
      aggregate: [
        { fn: 'count', as: 'n', label: 'Report views' },
        { fn: 'sum', field: 'input:seconds', as: 'seconds' }
      ],
      label: 'Report views'
    }
  ],
  errors: { maxDocBytes: 1000000 },
  transform: null,
  rollingWeeks: [4],
  rollingDays: [14],
  type: 'integration-pipeline',
  updatedAt: '2026-10-20T10:55:05.006Z',
  updatedBy: 'user1'
})

/** What the editor's boxes hold for RIG, untouched by the author. */
const UNTOUCHED = () => ({
  source: 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847',
  form: 'integration-digest',
  enabled: true,
  levels: ['School'],
  periods: ['current', 'week', 'month'],
  partition: '',
  fallback: 'doc:createdBy',
  inputs: [
    {
      id: 'evals', matchForm: '', matchType: 'student-log', where: '',
      aggregates: [
        { fn: 'count', as: 'n', refs: {} },
        { fn: 'distinctCount', as: 'students', refs: { field: 'doc:studentId' } },
        { fn: 'avg', as: 'avgPercentage', refs: { field: 'input:percentage' } }
      ]
    },
    {
      id: 'profile', matchForm: 'user-profile', matchType: 'response', where: '',
      aggregates: [{ fn: 'count', as: 'n', refs: {} }]
    },
    {
      id: 'reports', matchForm: '', matchType: 'usage-log', where: '{"doc:eventType":"report-view"}',
      aggregates: [
        { fn: 'count', as: 'n', refs: {} },
        { fn: 'sum', as: 'seconds', refs: { field: 'input:seconds' } }
      ]
    }
  ]
})

describe('ui/app.js mergeDefinition -- Save keeps what the form cannot show', () => {
  const { mergeDefinition } = load()

  test('saving an untouched form returns the definition unchanged', () => {
    expect(plain(mergeDefinition(RIG(), UNTOUCHED()))).toEqual(RIG())
  })

  test('an edited box still lands, and the keys around it survive', () => {
    const fields = UNTOUCHED()
    fields.periods = ['current', 'month']
    fields.inputs[0].aggregates[1].as = 'learners'
    const saved = plain(mergeDefinition(RIG(), fields))
    expect(saved.periods).toEqual(['current', 'month'])
    expect(saved.partitionBy.labelField).toBe('input:username')
    expect(saved.inputs[0].aggregate[1]).toEqual(
      { fn: 'distinctCount', field: 'doc:studentId', as: 'learners', label: 'Students Assessed' })
  })

  test('changing an aggregate function drops the old function\'s field references, keeps its label', () => {
    const fields = UNTOUCHED()
    fields.inputs[2].aggregates[1] = { fn: 'rate', as: 'seconds', refs: { numerator: 'input:a', denominator: 'input:b' } }
    expect(plain(mergeDefinition(RIG(), fields)).inputs[2].aggregate[1]).toEqual(
      { fn: 'rate', as: 'seconds', numerator: 'input:a', denominator: 'input:b' })
  })

  test('a match keeps the spelling it was stored with; a cleared box removes the key', () => {
    const fields = UNTOUCHED()
    fields.inputs[1].matchForm = 'teacher-profile'
    fields.inputs[1].matchType = ''
    expect(plain(mergeDefinition(RIG(), fields)).inputs[1].match).toEqual({ 'doc:form.id': 'teacher-profile' })
  })

  test('a NEW input (no base) gets the plain spelling', () => {
    const fields = UNTOUCHED()
    fields.inputs.push({ id: 'extra', matchForm: 'observation', matchType: '', where: '', aggregates: [{ fn: 'count', as: 'n', refs: {} }] })
    expect(plain(mergeDefinition(RIG(), fields)).inputs[3]).toEqual(
      { id: 'extra', match: { 'form.id': 'observation' }, aggregate: [{ fn: 'count', as: 'n' }] })
  })

  test('a cleared filter removes `where`; a bad one throws', () => {
    const fields = UNTOUCHED()
    fields.inputs[2].where = ''
    expect(plain(mergeDefinition(RIG(), fields)).inputs[2].where).toBeUndefined()
    fields.inputs[2].where = '{nope'
    expect(() => mergeDefinition(RIG(), fields)).toThrow()
  })
})

describe('ui/app.js editorMarkup -- a doc:-prefixed match is shown, not blanked', () => {
  const { editorMarkup } = load()

  test('the profile input shows its form id and type', () => {
    const html = editorMarkup('coach-school-digest', RIG(), false)
    expect(html).toContain('class="matchform" data-input="1" placeholder="form.id e.g. evaluation" value="user-profile"')
    expect(html).toContain('class="matchtype" data-input="1" placeholder="type e.g. usage-log" value="response"')
  })
})

describe('ui/app.js rawDefinition -- the JSON editor', () => {
  const { rawDefinition } = load()

  test('shows the definition without the keys the server stamps', () => {
    const shown = JSON.parse(rawDefinition(RIG()))
    for (const key of ['_id', '_rev', 'id', 'type', 'updatedAt', 'updatedBy']) expect(shown).not.toHaveProperty(key)
    expect(shown.partitionBy.labelField).toBe('input:username')
    expect(shown.rollingDays).toEqual([14])
  })
})


// Owner, 2026-11-13: one copy of the shared helpers for every module screen.
describe('shared helpers', () => {
  it('index.html loads the shared helpers before app.js', () => {
    const html = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8')
    const shared = html.indexOf('<script src="/editor-modules/shared/ui-helpers.js"></script>')
    expect(shared).toBeGreaterThan(-1)
    expect(shared).toBeLessThan(html.indexOf('<script src="app.js"></script>'))
  })

  it('app.js keeps no copy of escape or the group-id pattern', () => {
    expect(SOURCE).not.toMatch(/const escape = \(/)
    expect(SOURCE).not.toMatch(/editor-modules\|groups/)
    expect(SOURCE).toMatch(/globalThis\.TangerineModuleUi/)
  })
})
