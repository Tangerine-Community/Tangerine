/**
 * Editor interface language: which language opens, which file it loads, and that every language
 * file is complete. Jest, not Karma, because the coverage checks read the editor's source text.
 */
const fs = require('fs')
const path = require('path')
const { pickLanguage, translationFile, translateWith } = require('../../editor/src/app/shared/editor-language.ts')

const ASSETS = path.join(__dirname, '../../editor/src/assets')
const LANGUAGES = JSON.parse(fs.readFileSync(path.join(ASSETS, 'languages.json'), 'utf8'))

describe('pickLanguage', () => {
  it('opens English when nothing is saved and the browser asks for nothing we have', () => {
    expect(pickLanguage(null, ['ja-JP'], LANGUAGES)).toBe('en')
  })

  it("follows the browser's language, matching on the base language", () => {
    expect(pickLanguage(null, ['fr-FR', 'en'], LANGUAGES)).toBe('fr')
    expect(pickLanguage(null, ['ar-EG'], LANGUAGES)).toBe('ar')
  })

  it('takes the first browser language we have', () => {
    expect(pickLanguage(null, ['ja', 'sw-KE', 'fr'], LANGUAGES)).toBe('sw')
  })

  it("a language the user picked wins over the browser's", () => {
    expect(pickLanguage('ar', ['fr-FR'], LANGUAGES)).toBe('ar')
  })

  it('ignores a saved language that no longer exists', () => {
    expect(pickLanguage('xx', ['fr'], LANGUAGES)).toBe('fr')
  })
})

describe('translationFile', () => {
  it('English is the existing translation.json; others are translation.<code>.json', () => {
    expect(translationFile('en')).toBe('translation')
    expect(translationFile('ar')).toBe('translation.ar')
  })
})

describe('translateWith', () => {
  it('returns the translation, or the English text when there is none', () => {
    expect(translateWith({ Save: 'Enregistrer' }, 'Save')).toBe('Enregistrer')
    expect(translateWith({}, 'Save')).toBe('Save')
    expect(translateWith(undefined, 'Save')).toBe('Save')
  })
})

describe('languages.json', () => {
  it('lists English first and marks Arabic right-to-left', () => {
    expect(LANGUAGES[0].code).toBe('en')
    expect(LANGUAGES.find(l => l.code === 'ar').dir).toBe('rtl')
    for (const l of LANGUAGES) expect(['ltr', 'rtl']).toContain(l.dir)
  })
})

// Every string the editor marks for translation, from _TRANSLATE('...') calls and '...' | translate pipes.
function markedStrings () {
  const found = new Set()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|html)$/.test(e.name) && !/\.spec\.ts$/.test(e.name)) {
        const src = fs.readFileSync(p, 'utf8')
        for (const re of [/_TRANSLATE\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g, /_TRANSLATE\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g,
          /'((?:[^'\\]|\\.)*)'\s*\|\s*translate\b/g, /"((?:[^"\\]|\\.)*)"\s*\|\s*translate\b/g]) {
          for (const m of src.matchAll(re)) found.add(m[1].replace(/\\(.)/g, '$1'))
        }
        // _TRANSLATE(cond ? 'a' : 'b')
        for (const m of src.matchAll(/_TRANSLATE\([^()'"]*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*\)/g)) {
          found.add(m[1].replace(/\\(.)/g, '$1')); found.add(m[2].replace(/\\(.)/g, '$1'))
        }
      }
    }
  }
  walk(path.join(__dirname, '../../editor/src/app'))
  found.delete("")
  return [...found].sort()
}

describe('language files', () => {
  const marked = markedStrings()
  it('finds the marked strings', () => {
    expect(marked).toContain('Save')
    expect(marked.length).toBeGreaterThan(300)
  })
  it.each(LANGUAGES.filter(l => l.code !== 'en').map(l => [l.code]))('translation.%s.json translates every marked string', (code) => {
    const table = JSON.parse(fs.readFileSync(path.join(ASSETS, `${translationFile(code)}.json`), 'utf8'))
    const missing = marked.filter(s => typeof table[s] !== 'string' || !table[s].trim())
    expect(missing).toEqual([])
  })
})

// Visible English left in a template instead of going through `| translate`. Skips icon ligatures
// (mat-icon, mwc-icon, material-icons), code blocks and bindings. The couchdb-conflict-manager is a separate
// Polymer app, not the Angular editor.
function hardcodedTemplateText () {
  const found = []
  const strip = (h) => h.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(mat-icon|mwc-icon|script|style|pre|code)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<i\b[^>]*material-icons[^>]*>[\s\S]*?<\/i>/gi, '')
    .replace(/\{\{[\s\S]*?\}\}/g, ' ')
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'couchdb-conflict-manager') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.html')) {
        const h = strip(fs.readFileSync(p, 'utf8'))
        const rel = path.relative(path.join(__dirname, '../../editor/src/app'), p).replace(/\\/g, '/')
        h.replace(/>([^<>]+)</g, (m, t) => { t = t.replace(/&[a-z#0-9]+;/gi, ' ').trim(); if (/[A-Za-z]{2,}/.test(t)) found.push(`${rel}: ${t}`) })
        h.replace(/\s(placeholder|title|aria-label|matTooltip|label)="([^"]*[A-Za-z]{2,}[^"]*)"/g, (m, a, t) => found.push(`${rel}: ${a}="${t}"`))
      }
    }
  }
  walk(path.join(__dirname, '../../editor/src/app'))
  return found
}

describe('editor templates', () => {
  it('have no hardcoded English: visible text goes through | translate', () => {
    expect(hardcodedTemplateText()).toEqual([])
  })
})
