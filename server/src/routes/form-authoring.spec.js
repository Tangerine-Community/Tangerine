/**
 * Authoring a form end to end as the editor does: two writes to POST /editor/file/save (`form.html` and `forms.json`).
 * The last describe compares the editor's offered input types with the client's registered elements (a file read).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

// A filesystem that remembers, so a save can be read back and a second save can conflict with the
// first. Only the four calls editor-file-save and editor-file-delete make are implemented.
const disk = new Map()
let clock = 1000
jest.mock('fs-extra', () => ({
  outputFile: jest.fn(async (p, contents) => { clock += 10; disk.set(p, { contents, mtimeMs: clock }) }),
  remove: jest.fn(async (p) => { disk.delete(p) }),
  stat: jest.fn(async (p) => {
    if (!disk.has(p)) { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }
    return { mtimeMs: disk.get(p).mtimeMs }
  })
}))
// forms.json goes through the single forms-list writer; keep it on the same remembered disk.
jest.mock('../forms/forms-list.js', () => ({
  writeFormsList: jest.fn((p, forms) => { clock += 10; disk.set(p, { contents: JSON.stringify(forms, null, 2), mtimeMs: clock }) })
}))

const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const { permissionsList } = require('../permissions-list.js')

const GROUP = 'group-sunrise'
const CLIENT_DIR = `/tangerine/groups/${GROUP}/client`
const FORM_ID = 'form-grade-3-reading'

const authorToken = createLoginJWT({
  username: 'author',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: [...permissionsList.groupPermissions] }]
  }
})

/** A second author, in the same group, with the same rights — the collaborator, not an attacker. */
const colleagueToken = createLoginJWT({
  username: 'colleague',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: [...permissionsList.groupPermissions] }]
  }
})

/** Signed in, member of the group, but not an author. */
const readerToken = createLoginJWT({
  username: 'reader',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: ['can_access_forms', 'can_access_data'] }]
  }
})

const app = express()
app.use(express.json())
app.use(cookieParser())
app.post('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./editor-file-save.js'))
app.delete('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./editor-file-delete.js'))

const save = (token, body) => request(app).post('/editor/file/save').set('Authorization', token).send({ groupId: GROUP, ...body })
const read = (relative) => (disk.get(`${CLIENT_DIR}/${relative}`) || {}).contents

/** The two writes the editor makes when an author clicks "new form". */
const formHtml = (title, items = '') => `<tangy-form id="${FORM_ID}" title="${title}">${items}</tangy-form>`
const createForm = async (token = authorToken, tabId = 'tab-1') => {
  const forms = [{ id: FORM_ID, src: `./${FORM_ID}/form.html`, title: 'Grade 3 Reading' }]
  const one = await save(token, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('Grade 3 Reading'), tabId })
  const two = await save(token, { filePath: './forms.json', fileContents: JSON.stringify(forms), formsListMutation: true, tabId })
  return { one, two }
}

beforeEach(() => {
  disk.clear()
  clock = 1000
  const presence = require('./editor-presence.js')
  if (presence.__resetForTests) { presence.__resetForTests() }
})

describe('creating a form', () => {

  it('writes the form definition and registers it in forms.json', async () => {
    const { one, two } = await createForm()
    expect(one.status).toBe(200)
    expect(two.status).toBe(200)
    expect(read(`${FORM_ID}/form.html`)).toContain(`<tangy-form id="${FORM_ID}"`)
    expect(JSON.parse(read('forms.json'))).toEqual([
      { id: FORM_ID, src: `./${FORM_ID}/form.html`, title: 'Grade 3 Reading' }
    ])
  })

  it('hands back a version the editor can save against next time', async () => {
    const { one } = await createForm()
    expect(typeof one.body.version).toBe('number')
    const again = await save(authorToken, {
      filePath: `./${FORM_ID}/form.html`,
      fileContents: formHtml('Grade 3 Reading, revised'),
      baseVersion: one.body.version,
      tabId: 'tab-1'
    })
    expect(again.status).toBe(200)
    expect(read(`${FORM_ID}/form.html`)).toContain('revised')
  })

  it('refuses a save from a member who may read forms but not author them', async () => {
    const res = await save(readerToken, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('x') })
    expect(res.status).toBe(403)
    expect(read(`${FORM_ID}/form.html`)).toBeUndefined()
  })

  it('refuses a second author editing the same form while the first is still in it', async () => {
    await createForm()
    const res = await save(colleagueToken, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('mine'), tabId: 'tab-9' })
    expect(res.status).toBe(409)
    expect(res.body).toEqual(expect.objectContaining({ status: 'locked', lockedBy: 'author' }))
    expect(read(`${FORM_ID}/form.html`)).toContain('Grade 3 Reading')
  })

  it('refuses a second author restructuring forms.json while the first is still in the group', async () => {
    await createForm()
    const res = await save(colleagueToken, { filePath: './forms.json', fileContents: '[]', formsListMutation: true, tabId: 'tab-9' })
    expect(res.status).toBe(409)
    expect(JSON.parse(read('forms.json'))).toHaveLength(1)
  })

  it('refuses a stale save rather than clobbering the version already on disk', async () => {
    const { one } = await createForm()
    await save(authorToken, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('newer'), tabId: 'tab-1' })
    const stale = await save(authorToken, {
      filePath: `./${FORM_ID}/form.html`,
      fileContents: formHtml('written against an old copy'),
      baseVersion: one.body.version,
      tabId: 'tab-1'
    })
    expect(stale.status).toBe(409)
    expect(stale.body.status).toBe('stale')
    expect(read(`${FORM_ID}/form.html`)).toContain('newer')
  })

  it('deletes a form definition, which is how the editor removes one', async () => {
    await createForm()
    const res = await request(app).delete('/editor/file/save').set('Authorization', authorToken)
      .query({ groupId: GROUP, filePath: `./${FORM_ID}/form.html` })
    expect(res.status).toBe(200)
    expect(read(`${FORM_ID}/form.html`)).toBeUndefined()
  })
})

/**
 * One item per input type, added to the form the way the editor adds them: rewrite the whole
 * form.html with the new item appended. The names come from the widget list in the next describe,
 * so if the editor gains an input type this list is not silently missing it.
 */
const EDITOR_WIDGET_DIR = path.join(__dirname, '..', '..', '..', 'editor', 'node_modules', 'tangy-form-editor', 'widget')

/** The element each editor widget claims, e.g. `tangy-input[type=date]` -> `tangy-input`. */
function claimedElements () {
  const files = fs.readdirSync(EDITOR_WIDGET_DIR).filter(f => f.endsWith('.js'))
  const elements = new Set()
  for (const file of files) {
    const src = fs.readFileSync(path.join(EDITOR_WIDGET_DIR, file), 'utf8')
    const match = /get claimElement\s*\(\)\s*\{\s*return\s*['"]([^'"]+)['"]/.exec(src)
    if (!match) { continue }
    for (const selector of match[1].split(',')) {
      // A selector, not a tag: strip the attribute filter, the :not(), and the `div.` prefix that
      // the image widget uses because its "element" is an ordinary div with a class.
      const tag = selector.trim().replace(/\[.*/, '').replace(/:not.*/, '').replace(/^div\./, '')
      if (tag) { elements.add(tag) }
    }
  }
  return [...elements].sort()
}

describe('adding every input type the editor offers', () => {
  const elements = claimedElements()

  it('found the editor widget list (an empty list would pass every test below vacuously)', () => {
    expect(elements.length).toBeGreaterThan(25)
    expect(elements).toContain('tangy-input')
    expect(elements).toContain('tangy-untimed-grid')
  })

  it('saves a form carrying one item of every input type, and reads it back unchanged', async () => {
    await createForm()
    const items = elements
      .map((tag, i) => `<tangy-form-item id="item-${i}"><${tag} name="q${i}" label="Question ${i}"></${tag}></tangy-form-item>`)
      .join('')
    const res = await save(authorToken, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('Everything', items), tabId: 'tab-1' })
    expect(res.status).toBe(200)
    const written = read(`${FORM_ID}/form.html`)
    for (const tag of elements) {
      expect(written).toContain(`<${tag} `)
    }
  })

  it.each(claimedElements())('adds a %s item to a form on its own', async (tag) => {
    await createForm()
    const item = `<tangy-form-item id="item-1"><${tag} name="q1" label="Question"></${tag}></tangy-form-item>`
    const res = await save(authorToken, { filePath: `./${FORM_ID}/form.html`, fileContents: formHtml('One item', item), tabId: 'tab-1' })
    expect(res.status).toBe(200)
    expect(read(`${FORM_ID}/form.html`)).toContain(`<${tag} `)
  })
})

/**
 * The app must register every input type the editor offers (an unregistered element renders blank, with no error).
 * Registrations are the `tangy-form/...` imports in polyfills.ts plus those `tangy-form.js` pulls in itself.
 */
describe('every input type an author can add is one the app can render', () => {
  const CLIENT_TANGY_FORM = path.join(__dirname, '..', '..', '..', 'client', 'node_modules', 'tangy-form')
  const POLYFILLS = path.join(__dirname, '..', '..', '..', 'client', 'src', 'polyfills.ts')

  function registeredElements () {
    const found = new Set()
    const collect = (source, from) => {
      for (const m of source.matchAll(/import\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1]
        if (!/tangy-form|^\.\//.test(spec)) { continue }
        const base = path.basename(spec).replace(/\.js$/, '')
        if (base.startsWith('tangy-')) { found.add(base) }
        // One hop only: tangy-form.js is the single barrel that pulls in the elements that do not
        // appear in polyfills.ts. Following further would drag in the whole Polymer tree.
        if (from === 'polyfills' && base === 'tangy-form') {
          collect(fs.readFileSync(path.join(CLIENT_TANGY_FORM, 'tangy-form.js'), 'utf8'), 'barrel')
        }
      }
    }
    collect(fs.readFileSync(POLYFILLS, 'utf8'), 'polyfills')
    return found
  }

  it('reads a real registration list', () => {
    expect(registeredElements().size).toBeGreaterThan(25)
  })

  it('registers every element the editor lets an author add', () => {
    const registered = registeredElements()
    // `tangy-image` is the one claim that is not a custom element at all: the widget claims
    // `div.tangy-image`, an ordinary div, so there is nothing for the client to register.
    const missing = claimedElements().filter(tag => tag !== 'tangy-image' && !registered.has(tag))
    expect(missing).toEqual([])
  })
})
