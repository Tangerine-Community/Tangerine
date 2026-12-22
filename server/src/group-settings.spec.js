/**
 * The editor's App settings and Data exports pages write app-config.json and reporting-config.json
 * only through these functions: a fixed list of keys, each with fixed allowed values.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  readAppSettings, applyAppSettings, applyPii, ensureDefaultReportingConfig, DEFAULT_PII
} = require('./group-settings.js')

const LANGUAGES = [
  { label: 'English', languageCode: 'en', languageDirection: 'ltr' },
  { label: 'Arabic', languageCode: 'ar', languageDirection: 'rtl' }
]
const ON = { languages: LANGUAGES, classEnabled: true }
const OFF = { languages: LANGUAGES, classEnabled: false }

const baseConfig = () => ({
  uploadToken: 'secret-token',
  syncLevel: 'improved',
  languageCode: 'en',
  languageDirection: 'ltr',
  kioskMode: false,
  teachProperties: {
    units: ['Term 1'],
    unitDates: [{ name: 'Term 1', start: '2026-01-05', end: '2026-04-02' }],
    studentRegistrationFields: ['student_name', 'classId'],
    attendancePrimaryThreshold: 80,
    attendanceSecondaryThreshold: 70,
    studentLeaveReasons: [{ id: 'transferred', label: 'Transferred' }]
  }
})

const refusal = (fn) => {
  try { fn() } catch (e) { return { status: e.status, code: e.code, field: e.field } }
  return null
}

describe('readAppSettings', () => {
  it('returns only the allowed keys, never uploadToken or sync keys', () => {
    const s = readAppSettings(baseConfig())
    expect(s.uploadToken).toBeUndefined()
    expect(s.syncLevel).toBeUndefined()
    expect(s.languageCode).toBe('en')
    expect(s.teachProperties.unitDates).toHaveLength(1)
    expect(s.teachProperties.studentRegistrationFields).toBeUndefined()
  })

  it('fills defaults when keys are missing', () => {
    const s = readAppSettings({})
    expect(s).toMatchObject({ languageCode: 'en', kioskMode: false, exitClicks: 5, customLoginMarkup: '' })
    expect(s.teachProperties.studentLeaveReasons).toEqual([{ id: 'transferred', label: 'Transferred' }])
  })

  it('shows the same threshold for a missing key as the tablet uses', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../client/src/app/class/_services/teach-api.service.ts'), 'utf8')
    const shown = readAppSettings({}).teachProperties
    const fallbacks = [...src.matchAll(/tp\.(\w+Threshold) \?\? (\d+)/g)]
    expect(fallbacks.length).toBeGreaterThan(5)
    fallbacks.forEach(([, key, n]) => expect({ [key]: shown[key] }).toEqual({ [key]: Number(n) }))
  })
})

describe('applyAppSettings: admits', () => {
  it('writes allowed values and keeps every other key as it was', () => {
    const next = applyAppSettings(baseConfig(), { kioskMode: true, exitClicks: 7, hideProfile: true }, ON)
    expect(next).toMatchObject({ kioskMode: true, exitClicks: 7, hideProfile: true })
    expect(next.uploadToken).toBe('secret-token')
    expect(next.syncLevel).toBe('improved')
  })

  it('accepts any whole number of exit taps from 5 to 15', () => {
    expect(applyAppSettings(baseConfig(), { exitClicks: 5 }, ON).exitClicks).toBe(5)
    expect(applyAppSettings(baseConfig(), { exitClicks: 12 }, ON).exitClicks).toBe(12)
    expect(applyAppSettings(baseConfig(), { exitClicks: 15 }, ON).exitClicks).toBe(15)
  })

  it('shows a stored exit tap count outside 5 to 15 as it is, and keeps it on an unrelated save', () => {
    const config = { ...baseConfig(), exitClicks: 3 }
    const page = readAppSettings(config)
    expect(page.exitClicks).toBe(3)
    expect(applyAppSettings(config, { ...page, kioskMode: true }, ON).exitClicks).toBe(3)
  })

  it('sets languageDirection from the chosen language', () => {
    const next = applyAppSettings(baseConfig(), { languageCode: 'ar' }, ON)
    expect(next.languageCode).toBe('ar')
    expect(next.languageDirection).toBe('rtl')
  })

  it('writes terms and derives units from their names, keeping other Teach keys', () => {
    const unitDates = [
      { name: 'Term 1', start: '2027-01-04', end: '2027-04-01' },
      { name: 'Term 2', start: '2027-04-26', end: '2027-07-30' }
    ]
    const next = applyAppSettings(baseConfig(), { teachProperties: { unitDates } }, ON)
    expect(next.teachProperties.unitDates).toEqual(unitDates)
    expect(next.teachProperties.units).toEqual(['Term 1', 'Term 2'])
    expect(next.teachProperties.studentRegistrationFields).toEqual(['student_name', 'classId'])
  })

  it('keeps a leave reason id and makes one for a new label', () => {
    const reasons = [{ id: 'transferred', label: 'Moved school' }, { label: 'Not my student' }]
    const next = applyAppSettings(baseConfig(), { teachProperties: { studentLeaveReasons: reasons } }, ON)
    expect(next.teachProperties.studentLeaveReasons).toEqual([
      { id: 'transferred', label: 'Moved school' },
      { id: 'not_my_student', label: 'Not my student' }
    ])
  })

  it('writes thresholds', () => {
    const next = applyAppSettings(baseConfig(), { teachProperties: { behaviorPrimaryThreshold: 85, behaviorSecondaryThreshold: 60 } }, ON)
    expect(next.teachProperties).toMatchObject({ behaviorPrimaryThreshold: 85, behaviorSecondaryThreshold: 60 })
  })

  it('accepts plain login text and an empty one', () => {
    expect(applyAppSettings(baseConfig(), { customLoginMarkup: 'Welcome to IMARA & friends' }, ON).customLoginMarkup).toBe('Welcome to IMARA & friends')
    expect(applyAppSettings(baseConfig(), { customLoginMarkup: '' }, ON).customLoginMarkup).toBe('')
  })

  it('does not change the config object it was given', () => {
    const config = baseConfig()
    applyAppSettings(config, { kioskMode: true }, ON)
    expect(config.kioskMode).toBe(false)
  })
})

describe('applyAppSettings: refuses', () => {
  it.each([
    [{ uploadToken: 'x' }, 'UNKNOWN_SETTING'],
    [{ languageDirection: 'rtl' }, 'UNKNOWN_SETTING'],
    [{ columnsOnVisitsTab: [] }, 'UNKNOWN_SETTING'],
    [{ languageCode: 'xx' }, 'INVALID_VALUE'],
    [{ kioskMode: 'yes' }, 'INVALID_VALUE'],
    [{ exitClicks: 4 }, 'INVALID_VALUE'],
    [{ exitClicks: 16 }, 'INVALID_VALUE'],
    [{ exitClicks: 7.5 }, 'INVALID_VALUE'],
    [{ exitClicks: '8' }, 'INVALID_VALUE'],
    [{ customLoginMarkup: '<img src=x onerror=alert(1)>' }, 'INVALID_VALUE'],
    [{ customLoginMarkup: 'a'.repeat(501) }, 'INVALID_VALUE'],
    [{ teachProperties: { studentRegistrationFields: [] } }, 'UNKNOWN_SETTING'],
    [{ teachProperties: { attendancePrimaryThreshold: 120 } }, 'INVALID_VALUE'],
    [{ teachProperties: { attendancePrimaryThreshold: 60, attendanceSecondaryThreshold: 70 } }, 'INVALID_VALUE'],
    [{ teachProperties: { unitDates: [{ name: 'T1', start: '2027-05-01', end: '2027-04-01' }] } }, 'INVALID_VALUE'],
    [{ teachProperties: { unitDates: [{ name: '', start: '2027-01-01', end: '2027-04-01' }] } }, 'INVALID_VALUE'],
    [{ teachProperties: { unitDates: [{ name: 'T1', start: '1 Jan', end: '2027-04-01' }] } }, 'INVALID_VALUE'],
    [{ teachProperties: { studentLeaveReasons: [] } }, 'INVALID_VALUE'],
    [{ teachProperties: { studentLeaveReasons: [{ label: '<b>x</b>' }] } }, 'INVALID_VALUE'],
    [{ teachProperties: { studentLeaveReasons: [{ label: 'A' }, { label: 'a' }] } }, 'INVALID_VALUE']
  ])('%j with %s', (settings, code) => {
    expect(refusal(() => applyAppSettings(baseConfig(), settings, ON))).toMatchObject({ status: 400, code })
  })

  it('refuses Teach settings when the class module is off', () => {
    expect(refusal(() => applyAppSettings(baseConfig(), { teachProperties: { behaviorPrimaryThreshold: 85 } }, OFF)))
      .toMatchObject({ status: 403, code: 'CLASS_MODULE_OFF' })
  })

  it('still writes other settings when the class module is off', () => {
    expect(applyAppSettings(baseConfig(), { kioskMode: true }, OFF).kioskMode).toBe(true)
  })

  it('refuses a body that is not an object', () => {
    expect(refusal(() => applyAppSettings(baseConfig(), null, ON))).toMatchObject({ status: 400 })
    expect(refusal(() => applyAppSettings(baseConfig(), [], ON))).toMatchObject({ status: 400 })
  })
})

describe('applyPii', () => {
  it('replaces only pii and keeps other keys', () => {
    const next = applyPii({ pii: ['a'], exclusions: ['x'], substitutions: { y: 'z' } }, ['first_name', 'phone'])
    expect(next).toEqual({ pii: ['first_name', 'phone'], exclusions: ['x'], substitutions: { y: 'z' } })
  })

  it('drops duplicates', () => {
    expect(applyPii({}, ['phone', 'phone']).pii).toEqual(['phone'])
  })

  it.each([[['bad name']], [['<x>']], [[42]], ['phone'], [['a'.repeat(65)]]])('refuses %j', (pii) => {
    expect(refusal(() => applyPii({}, pii))).toMatchObject({ status: 400, code: 'INVALID_VALUE' })
  })
})

describe('ensureDefaultReportingConfig', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('writes the default pii list for a group with none', async () => {
    await ensureDefaultReportingConfig(dir)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'reporting-config.json'), 'utf8'))).toEqual({ pii: DEFAULT_PII })
    expect(DEFAULT_PII).toEqual(['first_name', 'last_name', 'studentName', 'byUsername', 'tabletUserName', 'phone',
      'student_num', 'teacher_no', 'display_name', 'username', 'Teacher_label', 'teacher_label'])
  })

  it('runs when a group is created', () => {
    const bin = fs.readFileSync(path.join(__dirname, 'scripts/create-group/bin.js'), 'utf8')
    expect(bin).toMatch(/await ensureDefaultReportingConfig\(groupPath\)/)
  })

  it('leaves a content set\'s own file alone', async () => {
    fs.writeFileSync(path.join(dir, 'reporting-config.json'), '{"pii":["own"]}')
    await ensureDefaultReportingConfig(dir)
    expect(fs.readFileSync(path.join(dir, 'reporting-config.json'), 'utf8')).toBe('{"pii":["own"]}')
  })
})

describe('applyAppSettings: page saves what it read', () => {
  const legacyConfig = () => ({
    ...baseConfig(),
    languageCode: 'xx',
    customLoginMarkup: '<b>Welcome</b>',
    teachProperties: {
      ...baseConfig().teachProperties,
      studentLeaveReasons: [{ id: 'moved', label: 'Moved' }, { id: 'moved2', label: 'moved' }]
    }
  })

  it('saves one changed key when other stored values would be refused if new', () => {
    const config = legacyConfig()
    const page = readAppSettings(config)
    const next = applyAppSettings(config, { ...page, kioskMode: true }, ON)
    expect(next.kioskMode).toBe(true)
    expect(next.customLoginMarkup).toBe('<b>Welcome</b>')
    expect(next.languageCode).toBe('xx')
    expect(next.teachProperties.studentLeaveReasons).toEqual(config.teachProperties.studentLeaveReasons)
  })

  it('saves a changed threshold when stored leave reasons would be refused if new', () => {
    const config = legacyConfig()
    const page = readAppSettings(config)
    const next = applyAppSettings(config, { teachProperties: { ...page.teachProperties, scoringPrimaryThreshold: 75 } }, ON)
    expect(next.teachProperties.scoringPrimaryThreshold).toBe(75)
  })

  it('still refuses a changed value that is not allowed', () => {
    const config = legacyConfig()
    expect(refusal(() => applyAppSettings(config, { customLoginMarkup: '<i>x</i>' }, ON)))
      .toEqual({ status: 400, code: 'INVALID_VALUE', field: 'customLoginMarkup' })
  })
})
