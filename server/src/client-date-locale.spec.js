// The locale every date on a tablet is formatted in: Tangerine's own language first, the tablet's
// locale (undefined) when Tangerine has none or the device has no dates for it.
const fs = require('fs')
const path = require('path')
const { dateLocale } = require('../../client/src/app/shared/date-locale')

const AT = Date.UTC(2026, 11, 16, 12)

test('a Tangerine code that is already a locale is used as it is', () => {
  expect(dateLocale('sw')).toBe('sw')
  expect(dateLocale('fr')).toBe('fr')
})

test('Tangerine codes that are not locales map to the language they name', () => {
  expect(dateLocale('es_gt')).toBe('es-GT')
  expect(dateLocale('faprs')).toBe('fa-AF')
  expect(dateLocale('vn')).toBe('vi')
  expect(dateLocale('KH_km')).toBe('km-KH')
  expect(dateLocale('JO_ar')).toBe('ar-JO')
  expect(dateLocale('amh')).toBe('am')
})

test('Dari dates are Dari, not the tablet locale', () => {
  const month = new Date(AT).toLocaleDateString(dateLocale('faprs'), { month: 'long' })
  expect(month).toBe(new Date(AT).toLocaleDateString('fa-AF', { month: 'long' }))
  expect(month).not.toBe(new Date(AT).toLocaleDateString(undefined, { month: 'long' }))
})

test('no Tangerine language means the tablet locale', () => {
  expect(dateLocale(undefined)).toBeUndefined()
  expect(dateLocale('')).toBeUndefined()
})

test('a language the device has no dates for means the tablet locale', () => {
  expect(dateLocale('zz')).toBeUndefined()
})

test('a malformed code means the tablet locale instead of an exception', () => {
  expect(dateLocale('x')).toBeUndefined()
  expect(dateLocale('not a code')).toBeUndefined()
})

test('every language Tangerine ships resolves to a locale the device supports', () => {
  const dir = path.join(__dirname, '..', '..', 'translations')
  const codes = fs.readdirSync(dir)
    .map(name => (name.match(/^translation\.(.+)\.json$/) || [])[1])
    .filter(Boolean)
  expect(codes.length).toBeGreaterThan(10)
  for (const code of codes) {
    const locale = dateLocale(code)
    expect([code, locale]).toEqual([code, Intl.DateTimeFormat.supportedLocalesOf([locale])[0]])
  }
})

test('the app publishes the helper to custom apps as T.dateLocale, in the current Tangerine language', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'src', 'app', 'app.component.ts'), 'utf8')
  expect(source).toMatch(/dateLocale: \(\) => dateLocale\(document\.documentElement\.lang\)/)
})

test('the date picker formats in the same locale', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'src', 'app', 'shared', '_services', 'languages.service.ts'), 'utf8')
  const body = source.slice(source.indexOf('async getCurrentLanguageLocale'))
  expect(body.slice(0, body.indexOf('\n  }'))).toMatch(/dateLocale\(await this\.variableService\.get\(LANGUAGE_CODE\)\)/)
})

const APP = path.join(__dirname, '..', '..', 'client', 'src', 'app')
const sourcesUnder = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return sourcesUnder(full, ext)
  return entry.name.endsWith(ext) && !entry.name.endsWith('.spec.ts') ? [full] : []
})

test('localDate formats in the Tangerine language', () => {
  const { localDate } = require('../../client/src/app/shared/date-locale')
  const options = { month: 'long' }
  expect(localDate(AT, options, 'faprs')).toBe(new Date(AT).toLocaleString('fa-AF', options))
  expect(localDate(AT, options, 'sw')).toBe(new Date(AT).toLocaleString('sw', options))
})

test('localDate falls back to the tablet locale and leaves an empty value empty', () => {
  const { localDate } = require('../../client/src/app/shared/date-locale')
  expect(localDate(AT, { month: 'long' }, 'zz')).toBe(new Date(AT).toLocaleString(undefined, { month: 'long' }))
  expect(localDate(undefined, { month: 'long' }, 'sw')).toBe('')
  expect(localDate(null, { month: 'long' }, 'sw')).toBe('')
})

test('every luxon date follows the Tangerine language, set once at start', () => {
  const source = fs.readFileSync(path.join(APP, 'app.component.ts'), 'utf8')
  expect(source).toMatch(/Settings\.defaultLocale = dateLocale\(this\.languageCode\)/)
})

test('no screen turns a language code into a locale on its own', () => {
  const owners = ['date-locale.ts', 'languages.service.ts']
  const offenders = sourcesUnder(APP, '.ts')
    .filter(file => !owners.includes(path.basename(file)))
    .filter(file => /languageCode\.replace\(['"]_['"]/.test(fs.readFileSync(file, 'utf8')))
  expect(offenders.map(file => path.relative(APP, file))).toEqual([])
})

test('no template uses the Angular date pipe, which only knows English', () => {
  const offenders = sourcesUnder(APP, '.html')
    .filter(file => /\|\s*date\b/.test(fs.readFileSync(file, 'utf8')))
  expect(offenders.map(file => path.relative(APP, file))).toEqual([])
})

test('no moment format spells out month or day names, which moment only knows in English', () => {
  const offenders = sourcesUnder(APP, '.ts')
    .filter(file => /moment\([^)]*\)\.format\(['"][^'"]*(MMM|ddd)/.test(fs.readFileSync(file, 'utf8')))
  expect(offenders.map(file => path.relative(APP, file))).toEqual([])
})
