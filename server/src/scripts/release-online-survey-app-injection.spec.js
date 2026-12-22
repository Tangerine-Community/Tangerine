/**
 * release-online-survey-app.sh must not splice request or group-authored values into shell, sed or jq
 * program text (form id into sed, helpLink into jq, case-definitions `src` into `cp`).
 * The script cannot run on the Windows host (needs /tangerine and jq), so these checks read its source.
 */
const fs = require('fs')
const path = require('path')

const body = fs.readFileSync(path.join(__dirname, 'release-online-survey-app.sh'), 'utf8')
const lines = body.split(/\r?\n/)
const code = lines.map((l, i) => ({ l: l.trim(), n: i + 1 })).filter(({ l }) => l && !l.startsWith('#'))
const firstFsCommand = code.find(({ l }) => /^(mkdir|rm|cp|mv)\b/.test(l)).n

describe('release-online-survey-app.sh refuses unsafe ids before touching the filesystem (#29)', () => {
  test.each(['GROUP_ID', 'FORM_ID', 'RELEASE_TYPE'])('$%s is checked against a plain-id pattern first', (name) => {
    const guard = code.find(({ l }) => new RegExp(`\\[\\[ "\\$${name}" =~ \\^\\[A-Za-z0-9_-\\]\\+\\$ \\]\\]`).test(l))
    expect(guard).toBeTruthy()
    expect(guard.n).toBeLessThan(firstFsCommand)
  })
})

describe('release-online-survey-app.sh never builds sed or jq program text from values (#28, #29)', () => {
  test('app-config.json is not rewritten with sed', () => {
    expect(code.filter(({ l }) => /\bsed\b/.test(l) && /app-config/.test(l))).toEqual([])
  })
  test('no value is spliced into a single-quoted program', () => {
    // `'...'$VAR'...'` and `'..."'$VAR'"...'` are both program text built from a value.
    expect(code.filter(({ l }) => /'"?\$\{?[A-Z_]+\}?"?'/.test(l))).toEqual([])
  })
  test.each(['GROUP_ID', 'FORM_UPLOAD_URL', 'UPLOAD_KEY', 'APP_NAME', 'REQUIRE_ACCESS_CODE', 'HELP_LINK'])('$%s reaches app-config.json as a jq --arg', (name) => {
    expect(body).toMatch(new RegExp(`--arg [a-zA-Z]+ "\\$${name}"`))
  })
})

describe('release-online-survey-app.sh copies case-definition files only from the group client directory (#27)', () => {
  test('the old line-by-line cp of a raw src value is gone', () => {
    expect(body).not.toMatch(/cp \$FORM_CLIENT_DIRECTORY\/\$line/)
  })
  test('each src is resolved and must stay under the client directory', () => {
    expect(body).toMatch(/realpath -m/)
    expect(body).toMatch(/"\$CLIENT_REAL"\/\*\)/)
    expect(body).toMatch(/CLIENT_REAL="\$\(realpath -m -- "\$FORM_CLIENT_DIRECTORY"\)"/)
  })
})

describe('release-online-survey-app.sh quotes its path variables', () => {
  const VARS = ['GROUP_DIRECTORY', 'RELEASE_DIRECTORY', 'FORM_CLIENT_DIRECTORY', 'FORM_DIRECTORY', 'LOCATION_LIST_PATH',
    'LOCATION_LISTS_DIRECTORY', 'MEDIA_DIRECTORY', 'CUSTOM_SCRIPTS', 'CUSTOM_SCRIPTS_MAP', 'CUSTOM_LOGIN_MARKUP', 'CASE_DEFINITIONS', 'SRC']
  test.each(VARS)('$%s is never used unquoted in a command', (name) => {
    const unquoted = code
      .filter(({ l }) => !l.startsWith('echo') && !/^[A-Z_]+=/.test(l))
      .filter(({ l }) => new RegExp(`\\$\\{?${name}\\b`).test(l.replace(/"[^"]*"/g, '')))
      .map(({ l, n }) => `${n}: ${l}`)
    expect(unquoted).toEqual([])
  })
})
