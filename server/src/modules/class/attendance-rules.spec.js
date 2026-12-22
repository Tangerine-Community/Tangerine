/**
 * Attendance status rule shared by core Teach and custom Teach apps (T.teach.attendanceRules).
 * Codes, numeric or text, case ignored: present = 1, absent = 2, left_early = 3; rows store `status` and `absent`.
 * Follow-ups are inputs after `status`; `missed_sessions` (== 0, > 0, > N) counts absences immediately before.
 */
const {
  statusRole, readStatusConfig, followUpsFor, applyStatus, roleOfRow, missedRun, stampRun,
} = require('../../../../client/src/app/class/_services/attendance-rules.ts')

const form = (statusOptions, followUps = '') => `<tangy-form id="attendance"><tangy-form-item id="i"><template>
  <tangy-input name="classId"></tangy-input>
  <tangy-radio-blocks name="status" required>${statusOptions}</tangy-radio-blocks>
  ${followUps}
</template></tangy-form-item></tangy-form>`

const NUMERIC = '<option value="1">Present</option><option value="2">Absent</option><option value="3">Left early</option>'
const TEXT = '<option value="present">Present</option><option value="absent">Absent</option><option value="left_early">Left early</option>'

describe('statusRole', () => {
  it('reads numeric and text codes the same, ignoring case and spaces', () => {
    expect(['1', 1, 'present', 'Present', ' PRESENT '].map(statusRole)).toEqual(Array(5).fill('present'))
    expect(['2', 2, 'absent', 'Absent'].map(statusRole)).toEqual(Array(4).fill('absent'))
    expect(['3', 3, 'left_early', 'LEFT_EARLY'].map(statusRole)).toEqual(Array(4).fill('left_early'))
  })
  it('knows nothing else', () => {
    expect(['4', '', null, undefined, 'excused', 'late'].map(statusRole)).toEqual(Array(6).fill(null))
  })
})

describe('readStatusConfig', () => {
  it('is null when the form has no status input', () => {
    expect(readStatusConfig('<tangy-form><tangy-input name="classId"></tangy-input></tangy-form>')).toBeNull()
  })
  it('reads the options and the follow-ups after the status input', () => {
    const cfg = readStatusConfig(form(NUMERIC,
      `<tangy-radio-buttons name="early_reason" show-if="getValue('status')==='3'"><option value="bus">Bus</option></tangy-radio-buttons>`))
    expect(cfg.options.map(o => o.value)).toEqual(['1', '2', '3'])
    expect(cfg.followUps.map(f => f.name)).toEqual(['early_reason'])
  })
})

describe('followUpsFor', () => {
  const cfg = readStatusConfig(form(NUMERIC, `
    <tangy-radio-buttons name="absent_reason" show-if="getValue('status') == '2'"><option value="sick">Sick</option></tangy-radio-buttons>
    <tangy-radio-buttons name="early_reason" show-if="getValue('status')==='3'"><option value="bus">Bus</option></tangy-radio-buttons>
    <tangy-radio-buttons name="absence_reason" required show-if="getValue('status')==='1' && getValue('missed_sessions') > 2"><option value="health">Health</option></tangy-radio-buttons>`))
  const names = (status, missed) => followUpsFor(status, cfg, { missed }).map(f => f.name)

  it('asks the absent reason on absent and the left-early reason on left early', () => {
    expect(names('2', 0)).toEqual(['absent_reason'])
    expect(names('3', 0)).toEqual(['early_reason'])
  })
  it('asks the return reason on present only when the missed_sessions clause holds', () => {
    expect(names('1', 0)).toEqual([])
    expect(names('1', 2)).toEqual([])
    expect(names('1', 3)).toEqual(['absence_reason'])
  })
  it('reads ==, >=, < and != on missed_sessions too', () => {
    const one = op => readStatusConfig(form(NUMERIC,
      `<tangy-input name="q" show-if="getValue('status')==='1' && getValue('missed_sessions') ${op}"></tangy-input>`))
    const asked = (op, missed) => followUpsFor('1', one(op), { missed }).length === 1
    expect([asked('== 0', 0), asked('== 0', 1)]).toEqual([true, false])
    expect([asked('>= 2', 1), asked('>= 2', 2)]).toEqual([false, true])
    expect([asked('< 1', 0), asked('< 1', 1)]).toEqual([true, false])
    expect([asked('!= 0', 0), asked('!= 0', 4)]).toEqual([false, true])
  })
  it('counts missed sessions as 0 when the caller gives none', () => {
    expect(followUpsFor('1', cfg).map(f => f.name)).toEqual([])
  })
  it('matches the show-if against the option value as written (text codes)', () => {
    const t = readStatusConfig(form(TEXT,
      `<tangy-radio-buttons name="early_reason" show-if="getValue('status') === 'left_early'"><option value="bus">Bus</option></tangy-radio-buttons>`))
    expect(followUpsFor('left_early', t).map(f => f.name)).toEqual(['early_reason'])
    expect(followUpsFor('absent', t)).toEqual([])
  })
  it('asks nothing when the form has no follow-ups', () => {
    expect(followUpsFor('2', readStatusConfig(form(NUMERIC)))).toEqual([])
  })
})

describe('applyStatus', () => {
  const cfg = readStatusConfig(form(NUMERIC,
    `<tangy-radio-buttons name="early_reason" show-if="getValue('status')==='3'"><option value="bus">Bus</option></tangy-radio-buttons>`))

  it('stores the option value and writes absent from its role, never a late flag', () => {
    expect(applyStatus({ id: 's' }, '1', {}, cfg)).toEqual({ id: 's', status: '1', absent: false })
    expect(applyStatus({ id: 's' }, '2', {}, cfg)).toEqual({ id: 's', status: '2', absent: true })
    expect(applyStatus({ id: 's' }, '3', { early_reason: 'bus' }, cfg))
      .toEqual({ id: 's', status: '3', absent: false, early_reason: 'bus' })
  })
  it('keeps text codes exactly as the form writes them', () => {
    const t = readStatusConfig(form(TEXT))
    expect(applyStatus({ id: 's' }, 'left_early', {}, t)).toEqual({ id: 's', status: 'left_early', absent: false })
  })
  it('removes a late flag an old row carried', () => {
    expect(applyStatus({ id: 's', late: true }, '3', {}, cfg)).toEqual({ id: 's', status: '3', absent: false })
  })
  it('drops answers that belong to another status', () => {
    expect(applyStatus({ id: 's', status: '3', early_reason: 'bus' }, '1', {}, cfg))
      .toEqual({ id: 's', status: '1', absent: false })
  })
  it('keeps the return reason a present tap carried', () => {
    const r = readStatusConfig(form(NUMERIC,
      `<tangy-input name="absence_reason" show-if="getValue('status')==='1' && getValue('missed_sessions') > 0"></tangy-input>`))
    expect(applyStatus({ id: 's' }, '1', { absence_reason: 'health' }, r, { missed: 1 }))
      .toEqual({ id: 's', status: '1', absent: false, absence_reason: 'health' })
  })
  it('without a status input writes absent only', () => {
    expect(applyStatus({ id: 's', absent: null }, 'absent', {}, null)).toEqual({ id: 's', absent: true })
    expect(applyStatus({ id: 's', absent: true }, 'present', {}, null)).toEqual({ id: 's', absent: false })
  })
  it('an option with no known code counts as absent, as before', () => {
    const odd = readStatusConfig(form('<option value="1">P</option><option value="9">Excused</option>'))
    expect(applyStatus({ id: 's' }, '9', {}, odd)).toEqual({ id: 's', status: '9', absent: true })
  })
})

describe('roleOfRow', () => {
  it('reads the status code first', () => {
    expect([roleOfRow({ status: '3', absent: true }), roleOfRow({ status: 'absent' })]).toEqual(['left_early', 'absent'])
  })
  it('falls back to the absent flag; a late flag is not read', () => {
    expect(roleOfRow({ absent: true, late: true })).toBe('absent')
    expect(roleOfRow({ absent: false, late: true })).toBe('present')
  })
  it('an unmarked row (absent null) is not a status', () => {
    expect(roleOfRow({ absent: null })).toBeNull()
  })
})

describe('missedRun', () => {
  const reg = (reportDate, rows) => ({ reportDate, attendanceList: rows })
  const registers = [
    reg('2026-11-18', [{ id: 'a', status: '2' }]),
    reg('2026-11-19', [{ id: 'a', status: '1' }]),
    reg('2026-11-20', [{ id: 'a', status: '2' }]),
    reg('2026-11-21', [{ id: 'b', status: '1' }]), // a not enrolled that day: walk over
    reg('2026-11-24', [{ id: 'a', absent: true }]), // old row without status
    reg('2026-11-25', [{ id: 'a', status: '1' }]), // today: not counted
  ]
  it('collects the absent sessions just before the date, oldest first, stopping at a present one', () => {
    expect(missedRun(registers, 'a', '2026-11-25').map(r => r.reportDate)).toEqual(['2026-11-20', '2026-11-24'])
  })
  it('stops at left early too', () => {
    expect(missedRun([reg('2026-11-20', [{ id: 'a', status: 'left_early' }]), reg('2026-11-24', [{ id: 'a', status: '2' }])], 'a', '2026-11-25')
      .map(x => x.reportDate)).toEqual(['2026-11-24'])
  })
  it('is empty when the learner was present last time', () => {
    expect(missedRun(registers, 'a', '2026-11-20')).toEqual([])
  })
})

describe('stampRun', () => {
  const doc = { _id: 'r1', reportDate: '2026-11-24', attendanceList: [{ id: 'a', status: '2' }, { id: 'b', status: '2' }] }
  it('copies each covered register with the reason on the learner absent row only', () => {
    const out = stampRun([doc], 'a', 'absence_reason', 'health')
    expect(out[0].attendanceList).toEqual([{ id: 'a', status: '2', absence_reason: 'health' }, { id: 'b', status: '2' }])
    expect(doc.attendanceList[0].absence_reason).toBeUndefined()
  })
  it('an empty reason removes it', () => {
    const had = { ...doc, attendanceList: [{ id: 'a', status: '2', absence_reason: 'x' }] }
    expect(stampRun([had], 'a', 'absence_reason', '')[0].attendanceList).toEqual([{ id: 'a', status: '2' }])
  })
})

describe('return reason on today row', () => {
  const { returnReasonFields, withReturnReason } = require('../../../../client/src/app/class/_services/attendance-rules.ts')
  it('names the follow-ups that read missed_sessions', () => {
    const cfg = readStatusConfig(form(NUMERIC, `
      <tangy-input name="absence_reason" show-if="getValue('status')==='1' && getValue('missed_sessions') > 0"></tangy-input>
      <tangy-input name="early_reason" show-if="getValue('status')==='3'"></tangy-input>`))
    expect(returnReasonFields(cfg)).toEqual(['absence_reason'])
    expect(returnReasonFields(null)).toEqual([])
  })
  it('puts the reason and the dates it covers on today row', () => {
    const run = [{ reportDate: '2026-11-20' }, { reportDate: '2026-11-24', period: 'morning' }]
    expect(withReturnReason({ id: 'a', status: '1' }, 'absence_reason', 'health', run))
      .toEqual({ id: 'a', status: '1', absence_reason: 'health', reason_covers: '2026-11-20,2026-11-24:morning' })
  })
})

describe('helpers for the register screen', () => {
  const { statusOfRow, answerOf, toElementValue, missingRequired } = require('../../../../client/src/app/class/_services/attendance-rules.ts')
  const cfgN = readStatusConfig(form(NUMERIC))
  const cfgT = readStatusConfig(form(TEXT))
  it('statusOfRow: the stored value, else the option whose code matches the old flags', () => {
    expect(statusOfRow({ status: '2' }, cfgN)).toBe('2')
    expect(statusOfRow({ absent: true, late: true }, cfgT)).toBe('absent')
    expect(statusOfRow({ absent: true }, cfgN)).toBe('2')
    expect(statusOfRow({ absent: false }, cfgT)).toBe('present')
    expect(statusOfRow({ absent: null }, cfgN)).toBe('1')
  })
  it('answerOf: radio -> chosen option, checkbox -> boolean, else value', () => {
    expect(answerOf('TANGY-RADIO-BUTTONS', [{ name: 'a', value: '' }, { name: 'b', value: 'on' }])).toBe('b')
    expect(answerOf('TANGY-RADIO-BUTTONS', [{ name: 'a', value: '' }])).toBe('')
    expect(answerOf('tangy-checkbox', 'on')).toBe(true)
    expect(answerOf('tangy-input', '08:15')).toBe('08:15')
  })
  it('toElementValue: the reverse, for prefill', () => {
    const html = '<tangy-radio-buttons name="r"><option value="a">A</option><option value="b">B</option></tangy-radio-buttons>'
    expect(toElementValue('tangy-radio-buttons', 'b', html)).toEqual([{ name: 'a', value: '' }, { name: 'b', value: 'on' }])
    expect(toElementValue('tangy-checkbox', true, '')).toBe('on')
  })
  it('missingRequired: required follow-ups with no answer', () => {
    const fu = [{ name: 'r', showIf: '', html: '<tangy-radio-buttons name="r" required>' }, { name: 'o', showIf: '', html: '<tangy-input name="o">' }]
    expect(missingRequired(fu, { r: '', o: '' })).toEqual(['r'])
    expect(missingRequired(fu, { r: 'x' })).toEqual([])
  })
})

describe('show-if stored with HTML entities (as an editor save may write it)', () => {
  it('reads &amp;&amp; and &gt; the same as && and >', () => {
    const cfg = readStatusConfig(form(NUMERIC,
      `<tangy-input name="absence_reason" show-if="getValue('status')==='1' &amp;&amp; getValue('missed_sessions') &gt; 0"></tangy-input>`))
    expect(followUpsFor('1', cfg, { missed: 0 })).toEqual([])
    expect(followUpsFor('1', cfg, { missed: 1 }).map(f => f.name)).toEqual(['absence_reason'])
  })
})

describe('architect review 2026-11-26', () => {
  const R = require('../../../../client/src/app/class/_services/attendance-rules.ts')
  const RR = `<tangy-input name="absence_reason" show-if="getValue('status')==='1' && getValue('missed_sessions') > 0"></tangy-input>
    <tangy-input name="absent_reason" show-if="getValue('status')==='2'"></tangy-input>`
  const cfg = R.readStatusConfig(form(NUMERIC, RR))

  it('a tap on a stamped absent row keeps its return reason', () => {
    // stampRun put absence_reason on this past absent row; re-tapping Absent must not wipe it.
    expect(R.applyStatus({ id: 'a', status: '2', absence_reason: 'health' }, '2', { absent_reason: 'sick' }, cfg))
      .toEqual({ id: 'a', status: '2', absent: true, absence_reason: 'health', absent_reason: 'sick' })
  })
  it('today row going Present -> Absent drops its own return reason and reason_covers', () => {
    expect(R.applyStatus({ id: 'a', status: '1', absence_reason: 'health', reason_covers: ['2026-11-24'] }, '2', {}, cfg))
      .toEqual({ id: 'a', status: '2', absent: true })
  })
  it('Present with nothing missed drops a stale reason_covers', () => {
    expect(R.applyStatus({ id: 'a', status: '1', absence_reason: 'h', reason_covers: ['x'] }, '1', {}, cfg, { missed: 0 }))
      .toEqual({ id: 'a', status: '1', absent: false })
  })
  it('a blank optional return reason writes nothing, as stampRun', () => {
    expect(R.withReturnReason({ id: 'a', status: '1' }, 'absence_reason', '', [{ reportDate: '2026-11-24' }]))
      .toEqual({ id: 'a', status: '1' })
  })
  it('a status input with no options is no status input', () => {
    expect(R.readStatusConfig(form(''))).toBeNull()
  })
  it('an unknown status code falls back to the flags', () => {
    expect(R.roleOfRow({ status: '9', absent: false })).toBe('present')
    expect(R.roleOfRow({ status: '9', absent: true })).toBe('absent')
    expect(R.roleOfRow({ status: '9' })).toBe('absent')
  })
  it('show-if matches the status value ignoring case, like the codes', () => {
    const c = R.readStatusConfig(form('<option value="Left_Early">Left early</option>',
      `<tangy-input name="early_reason" show-if="getValue('status') === 'left_early'"></tangy-input>`))
    expect(R.followUpsFor('Left_Early', c).map(f => f.name)).toEqual(['early_reason'])
  })
})

describe('reasonToAdd: the "Add reason" link on a learner card (owner 2026-11-26)', () => {
  const R = require('../../../../client/src/app/class/_services/attendance-rules.ts')
  const cfg = R.readStatusConfig(form(NUMERIC,
    `<tangy-radio-buttons name="absence_reason" required show-if="getValue('status') === '1' &amp;&amp; getValue('missed_sessions') &gt; 0"><option value="health">Health</option></tangy-radio-buttons>
     <tangy-input name="early_reason" show-if="getValue('status') === '3'"></tangy-input>`))
  const run = [{ reportDate: '2026-11-24' }]
  const names = list => list.map(f => f.name)

  it('a present learner back after missed sessions, with no reason yet, gets the return-reason question', () => {
    expect(names(R.reasonToAdd({ id: 'a', status: '1', absent: false }, cfg, run))).toEqual(['absence_reason'])
  })
  it('an unmarked row shows Present, so it gets the link too', () => {
    expect(names(R.reasonToAdd({ id: 'a', absent: null }, cfg, run))).toEqual(['absence_reason'])
  })
  it('no link once the reason is saved, with no missed sessions, or for an absent or left-early row', () => {
    expect(R.reasonToAdd({ id: 'a', status: '1', absence_reason: 'health' }, cfg, run)).toEqual([])
    expect(R.reasonToAdd({ id: 'a', status: '1' }, cfg, [])).toEqual([])
    expect(R.reasonToAdd({ id: 'a', status: '2', absent: true }, cfg, run)).toEqual([])
    expect(R.reasonToAdd({ id: 'a', status: '3', absent: false, late: true }, cfg, run)).toEqual([])
  })
  it('no link when the form asks no return reason, or has no status input', () => {
    expect(R.reasonToAdd({ id: 'a', status: '1' }, R.readStatusConfig(form(NUMERIC)), run)).toEqual([])
    expect(R.reasonToAdd({ id: 'a', absent: false }, null, run)).toEqual([])
  })
  it('no link when the run is shorter than the form asks for', () => {
    const two = R.readStatusConfig(form(NUMERIC,
      `<tangy-input name="absence_reason" show-if="getValue('status') === '1' && getValue('missed_sessions') > 1"></tangy-input>`))
    expect(R.reasonToAdd({ id: 'a', status: '1' }, two, run)).toEqual([])
    expect(names(R.reasonToAdd({ id: 'a', status: '1' }, two, [...run, { reportDate: '2026-11-23' }]))).toEqual(['absence_reason'])
  })
})
