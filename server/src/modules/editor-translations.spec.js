/**
 * Every text the editor shows through the translate pipe has an entry in each editor language file:
 * literal `'...' | translate` and `_TRANSLATE('...')` keys, and the module manifest texts on the
 * Modules page and the module menu cards. English falls back to the key, so it is not checked.
 */
const fs = require('fs')
const path = require('path')

const REPO = path.join(__dirname, '..', '..', '..')
const ASSETS = path.join(REPO, 'editor', 'src', 'assets')
const MODULES = path.join(REPO, 'server', 'src', 'modules')

const LANGUAGES = fs.readdirSync(ASSETS).filter(f => /^translation\.[a-z_]+\.json$/i.test(f))

/** @returns {string[]} the user-facing texts of every module manifest. */
function manifestTexts () {
  const texts = []
  for (const dir of fs.readdirSync(MODULES)) {
    const file = path.join(MODULES, dir, 'manifest.json')
    if (!fs.existsSync(file)) continue
    const m = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const k of ['name', 'description', 'needs', 'where']) if (m[k]) texts.push(m[k])
    for (const s of m.sections || []) {
      if (s.label) texts.push(s.label)
      if (s.group) texts.push(s.group)
    }
  }
  return texts
}

/** @returns {string[]} every literal translate key in editor/src/app templates and TypeScript. */
function literalKeys () {
  const keys = new Set()
  const patterns = [
    /'((?:[^'\\]|\\.)+)'\s*\|\s*translate/g,
    /"((?:[^"\\]|\\.)+)"\s*\|\s*translate/g,
    /_TRANSLATE\(\s*'((?:[^'\\]|\\.)+)'/g,
    /_TRANSLATE\(\s*"((?:[^"\\]|\\.)+)"/g
  ]
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue }
      if (!/\.(html|ts)$/.test(e.name) || /\.spec\.ts$/.test(e.name)) continue
      const src = fs.readFileSync(p, 'utf8')
      for (const re of patterns) for (const m of src.matchAll(re)) keys.add(m[1].replace(/\\'/g, "'"))
    }
  }
  walk(path.join(REPO, 'editor', 'src', 'app'))
  return [...keys]
}

describe('editor translation files', () => {
  const manifest = manifestTexts()
  const literal = literalKeys()

  it('finds the language files and the texts to check', () => {
    expect(LANGUAGES.length).toBeGreaterThanOrEqual(5)
    expect(manifest).toContain('Roster')
    expect(literal.length).toBeGreaterThan(500)
  })

  it('module texts carry no Markdown backticks, which the editor would print raw', () => {
    expect(manifest.filter(t => t.includes('`'))).toEqual([])
  })

  it('no key holds a line break, which reads differently in the page and in the language file', () => {
    expect(literal.filter(k => /[\r\n]/.test(k))).toEqual([])
  })

  for (const lang of LANGUAGES) {
    const table = JSON.parse(fs.readFileSync(path.join(ASSETS, lang), 'utf8'))

    it(`${lang} has every module manifest text`, () => {
      expect(manifest.filter(t => !(t in table))).toEqual([])
    })

    it(`${lang} has every literal translate key in the editor`, () => {
      expect(literal.filter(k => !(k in table))).toEqual([])
    })
  }
})
