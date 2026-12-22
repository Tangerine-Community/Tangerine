// Every tablet screen that shows the group's password rule text (passwordRecipe) passes it
// through translation.
const fs = require('fs')
const path = require('path')

const APP = path.join(__dirname, '../../client/src/app')

function sourceFiles (dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { return sourceFiles(full, ext) }
    return entry.name.endsWith(ext) && !entry.name.endsWith('.spec.ts') ? [full] : []
  })
}

test('every template that shows the password rule text translates it', () => {
  const raw = []
  let shown = 0
  for (const file of sourceFiles(APP, '.html')) {
    for (const [binding] of fs.readFileSync(file, 'utf8').matchAll(/\{\{[^}]*[Rr]ecipe[^}]*\}\}/g)) {
      shown++
      if (!/[Rr]ecipe\s*\|\s*translate/.test(binding)) { raw.push(`${path.relative(APP, file)}: ${binding}`) }
    }
  }
  expect(shown).toBeGreaterThanOrEqual(2)
  expect(raw).toEqual([])
})

test('every message built from the password rule text translates it', () => {
  const raw = []
  let built = 0
  for (const file of sourceFiles(APP, '.ts')) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (!/\+[^+]*[Rr]ecipe/.test(line)) { return }
      built++
      if (!/_TRANSLATE\([^)]*[Rr]ecipe/.test(line)) { raw.push(`${path.relative(APP, file)}:${i + 1}: ${line.trim()}`) }
    })
  }
  expect(built).toBeGreaterThanOrEqual(3)
  expect(raw).toEqual([])
})
