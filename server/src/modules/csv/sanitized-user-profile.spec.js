/**
 * The sanitized (exclude PII) CSV carries the collector's user-profile columns, minus PII.
 *
 * Until 2026-11-26 the sanitized pass skipped the profile join altogether (e60d879ab, 2020), so a
 * sanitized export could not say who collected a row or where they work. The owner wants the link:
 * the profile is joined in both passes, and the PII rule (form `identifier` inputs plus the
 * group's reporting-config.json `pii` list) is applied to every column the join adds.
 *
 * Drives the real `reportingOutputs` hook with in-memory databases keyed by name.
 */

process.env.T_MODULES = '[]'

const CONTENT = '/tangerine/client/content/groups'

jest.mock('fs-extra', () => {
  const real = jest.requireActual('fs-extra')
  return {
    ...real,
    readFile: jest.fn(async (p) => {
      const files = global.mockGroupFiles || {}
      if (files[p] !== undefined) return files[p]
      const err = new Error(`ENOENT: ${p}`)
      err.code = 'ENOENT'
      throw err
    })
  }
})
jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const DB = require('../../db.js')
const csv = require('./index.js')

function memoryDb (name, docs = {}) {
  const store = { ...docs }
  return {
    name,
    store,
    get: async (id) => {
      if (!store[id]) { const e = new Error('missing'); e.status = 404; throw e }
      return { ...store[id] }
    },
    put: async (doc) => { store[doc._id] = { ...doc, _rev: '1' }; return { ok: true } },
    query: async () => ({ rows: [] })
  }
}

function groupFiles (groupId, { withForms = true } = {}) {
  const files = {
    [`/tangerine/groups/${groupId}/reporting-config.json`]: JSON.stringify({ pii: ['first_name'] })
  }
  if (withForms) {
    files[`${CONTENT}/${groupId}/forms.json`] = JSON.stringify([{ id: 'f1', src: './assets/f1/form.html' }])
    files[`${CONTENT}/${groupId}/f1/form.html`] = '<tangy-form id="f1"><tangy-form-item id="i1"></tangy-form-item></tangy-form>'
  }
  return files
}

const profile = () => ({
  _id: 'up1', type: 'response', form: { id: 'user-profile' },
  items: [{ id: 'item1', inputs: [
    { name: 'first_name', value: 'Asha', tagName: 'TANGY-INPUT' },
    { name: 'school', value: 'S1', tagName: 'TANGY-INPUT' }
  ] }]
})

const observation = () => ({
  _id: 'o1', type: 'response', form: { id: 'f1' }, tangerineModifiedByUserId: 'up1',
  items: [{ id: 'i1', inputs: [{ name: 'score', value: '7', tagName: 'TANGY-INPUT' }] }]
})

async function run (groupId, { sanitizedSeed = {}, withForms = true } = {}) {
  global.mockGroupFiles = groupFiles(groupId, { withForms })
  const dbs = {
    [`${groupId}-reporting`]: memoryDb(`${groupId}-reporting`),
    [`${groupId}-reporting-sanitized`]: memoryDb(`${groupId}-reporting-sanitized`, sanitizedSeed)
  }
  DB.mockImplementation(name => dbs[name])
  const sourceDb = memoryDb(groupId, { up1: profile() })
  await csv.hooks.reportingOutputs({ doc: observation(), sourceDb })
  return { full: dbs[`${groupId}-reporting`].store.o1, sanitized: dbs[`${groupId}-reporting-sanitized`].store.o1 }
}

describe('sanitized CSV joins the collector profile without its PII', () => {
  afterEach(() => { delete global.mockGroupFiles })

  it('the normal export joins the whole profile (the admit case)', async () => {
    const { full } = await run('group-p1')
    expect(full).toMatchObject({ 'user-profile.item1.first_name': 'Asha', 'user-profile.item1.school': 'S1', 'f1.i1.score': '7' })
  })

  it('the sanitized export joins the profile and drops its pii columns', async () => {
    const { sanitized } = await run('group-p2')
    expect(sanitized).toMatchObject({ 'user-profile.item1.school': 'S1', 'f1.i1.score': '7' })
    expect('user-profile.item1.first_name' in sanitized).toBe(false)
  })

  it('drops pii from a stale sanitized profile row written before the pii list named it', async () => {
    const stale = { _id: 'up1', formId: 'user-profile', 'user-profile.item1.first_name': 'Asha', 'user-profile.item1.school': 'S1' }
    const { sanitized } = await run('group-p3', { sanitizedSeed: { up1: stale } })
    expect(sanitized['user-profile.item1.school']).toBe('S1')
    expect('user-profile.item1.first_name' in sanitized).toBe(false)
  })

  it('fails closed: with no readable form definitions the sanitized export joins no profile columns', async () => {
    const { sanitized } = await run('group-p4', { withForms: false })
    expect(Object.keys(sanitized).filter(k => k.startsWith('user-profile.'))).toEqual([])
    expect(sanitized['f1.i1.score']).toBe('7')
  })
})
