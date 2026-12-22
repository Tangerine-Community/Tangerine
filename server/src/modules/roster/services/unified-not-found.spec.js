/**
 * "Not there" means the same thing in every roster read: the shared `isNotFound` in
 * `server/src/util/couch-docs.js`, via `getOrNull` (also `statusCode: 404` and `name: 'not_found'`).
 */
const { requireServiceAccountId, ensureServiceAccount, SERVICE_ACCOUNT_ID } = require('./service-account')
const { requireTemplate } = require('./template-store')
const { markRosterActive, isRosterActive, _knownEmpty } = require('./roster-active-marker')

const SHAPES = {
  'statusCode 404': () => Object.assign(new Error('missing'), { statusCode: 404 }),
  "name 'not_found'": () => Object.assign(new Error('missing'), { name: 'not_found' })
}

const emptyDb = (notFound) => {
  const puts = []
  return {
    name: 'group-empty-' + Math.random(),
    puts,
    get: async () => { throw notFound() },
    put: async (doc) => { puts.push(doc); return { ok: true } },
    find: async () => ({ docs: [] })
  }
}

describe.each(Object.entries(SHAPES))('a not-found shaped as %s', (_label, notFound) => {
  it('requireServiceAccountId says to install the account', async () => {
    await expect(requireServiceAccountId(emptyDb(notFound))).rejects.toThrow(/no roster-import service account/)
  })

  it('ensureServiceAccount creates it', async () => {
    const db = emptyDb(notFound)
    await expect(ensureServiceAccount(db, 'group-x')).resolves.toMatchObject({ outcome: 'created' })
    expect(db.puts.map(d => d._id)).toEqual([SERVICE_ACCOUNT_ID])
  })

  it('requireTemplate answers TEMPLATE_MISSING', async () => {
    await expect(requireTemplate(emptyDb(notFound), 'form-a')).rejects.toMatchObject({ code: 'TEMPLATE_MISSING', badRequest: true })
  })

  it('markRosterActive creates the marker', async () => {
    await expect(markRosterActive(emptyDb(notFound))).resolves.toMatchObject({ outcome: 'created' })
  })

  it('isRosterActive reads it as absent, not as a crash', async () => {
    const db = emptyDb(notFound)
    await expect(isRosterActive(db)).resolves.toBe(false)
    _knownEmpty.delete(db.name)
  })
})

// The admit side: a real failure is still a failure, at every site.
describe('a failure that is not a not-found still throws', () => {
  const broken = () => emptyDb(() => Object.assign(new Error('database unreachable'), { status: 500 }))
  it.each([
    ['requireServiceAccountId', db => requireServiceAccountId(db)],
    ['ensureServiceAccount', db => ensureServiceAccount(db, 'group-x')],
    ['requireTemplate', db => requireTemplate(db, 'form-a')],
    ['markRosterActive', db => markRosterActive(db)],
    ['isRosterActive', db => isRosterActive(db)]
  ])('%s', async (_name, call) => {
    await expect(call(broken())).rejects.toThrow('database unreachable')
  })
})
