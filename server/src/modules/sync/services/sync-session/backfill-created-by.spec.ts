/**
 * `backfillCreatedByForUser` reads only `unstampedResponsesByUserProfileId` (never a `limit` on the stamped+unstamped
 * view, which would never converge). Each cost assertion is paired with an admit case that stamping still happens.
 */
import { SyncSessionv2Service } from './sync-session-v2.service'

const GROUP = 'group-test'
const PROFILE = 'profile-1'
const UNSTAMPED_VIEW = 'unstampedResponsesByUserProfileId'
const ALL_VIEW = 'responsesByUserProfileId'

const warnings: string[] = []
const infos: string[] = []
jest.mock('tangy-log', () => ({
  log: {
    warn: (m: string) => { warnings.push(String(m)) },
    info: (m: string) => { infos.push(String(m)) },
    error: (m: string) => { warnings.push(String(m)) }
  }
}))

function response (n: number, over: any = {}) {
  return {
    _id: 'r' + n,
    collection: 'TangyFormResponse',
    form: { id: 'a-form' },
    items: [{ inputs: [{ name: 'userProfileId', value: PROFILE }] }],
    ...over
  }
}

/**
 * `queries` records every view read with its options, which is how the cost assertions are made:
 * the shape of the read IS the fix.
 */
function makeService (opts: any = {}) {
  const queries: Array<{ view: string, options: any }> = []
  const written: any[] = []
  const docs = opts.docs || []

  const groupDb: any = {
    get: async (id: string) => ({ _id: id }),
    query: async (view: string, options: any) => {
      queries.push({ view, options })
      if (view === UNSTAMPED_VIEW && opts.unstampedViewMissing) {
        const e: any = new Error('missing_named_view'); e.status = 404; throw e
      }
      const rows = docs
        .filter(d => view !== UNSTAMPED_VIEW || !d.createdBy)
        .map(d => ({ id: d._id, key: PROFILE, value: true, doc: d }))
      return { rows: options && options.limit ? rows.slice(0, options.limit) : rows }
    },
    bulkDocs: async (batch: any[]) => {
      written.push(...batch)
      if (opts.bulkDocsRejects) { return Promise.reject(opts.bulkDocsRejects) }
      return opts.bulkDocsResults || batch.map(d => ({ ok: true, id: d._id }))
    }
  }
  const dbService: any = { instantiate: () => groupDb }
  const service: any = new SyncSessionv2Service(
    <any>{}, dbService, <any>{}, <any>{}, <any>{}, <any>{}
  )
  return { service, queries, written }
}

beforeEach(() => { warnings.length = 0; infos.length = 0 })

describe('backfillCreatedByForUser — the read is proportional to the WORK, not to the user', () => {

  it('asks the unstamped-records view, keyed to this user, with a limit', async () => {
    const { service, queries } = makeService({ docs: [response(1)] })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    const q = queries.find(q => q.view === UNSTAMPED_VIEW)
    expect(q).toBeDefined()
    expect(q.options.key).toBe(PROFILE)
    expect(q.options.limit).toBeGreaterThan(0)
  })

  it('does NOT read every record of the user through the all-records view', async () => {
    // The 3.1 MB. `responsesByUserProfileId` emits stamped records too, so reading it at all is
    // reading work that is already done.
    const { service, queries } = makeService({
      docs: [response(1), response(2, { createdBy: PROFILE }), response(3, { createdBy: PROFILE })]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(queries.filter(q => q.view === ALL_VIEW)).toEqual([])
  })

  it('ADMIT CASE: it still stamps the unstamped records it finds', async () => {
    const { service, written } = makeService({ docs: [response(1), response(2)] })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(written.map(d => d._id).sort()).toEqual(['r1', 'r2'])
    expect(written.every(d => d.createdBy === PROFILE)).toBe(true)
  })

  it('a user with everything already stamped reads nothing and writes nothing', async () => {
    // The steady state every healthy user is in, and what used to cost 3.1 MB per sync.
    const { service, written, queries } = makeService({
      docs: [response(1, { createdBy: PROFILE }), response(2, { createdBy: PROFILE })]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(written).toEqual([])
    expect(queries.filter(q => q.view === ALL_VIEW)).toEqual([])
  })

  it('a limit on the ALL-records view would never converge — pinned against', async () => {
    // 600 records, the first 500 already stamped. A `limit: 500` read of `responsesByUserProfileId`
    // returns 500 stamped rows, stamps nothing, and repeats that forever. Keying the read to
    // unstamped records is what makes the work finish.
    const docs = [
      ...Array.from({ length: 500 }, (_, i) => response(i, { createdBy: PROFILE })),
      ...Array.from({ length: 100 }, (_, i) => response(1000 + i))
    ]
    const { service, written } = makeService({ docs })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(written.length).toBe(100)
  })

  it('never overwrites an existing createdBy', async () => {
    // Re-attribution would hand one user another user's data.
    const { service, written } = makeService({
      docs: [response(1, { createdBy: 'someone-else' }), response(2)]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(written.map(d => d._id)).toEqual(['r2'])
  })

  it('skips the user own profile doc', async () => {
    const { service, written } = makeService({
      docs: [response(1, { form: { id: 'user-profile' } }), response(2)]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(written.map(d => d._id)).toEqual(['r2'])
  })

  it('falls back to the all-records view when the unstamped view is not pushed yet, and still stamps', async () => {
    // A group whose design doc predates this view must keep working, not silently stop stamping.
    const { service, written, queries } = makeService({
      docs: [response(1), response(2, { createdBy: PROFILE })],
      unstampedViewMissing: true
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    expect(queries.some(q => q.view === ALL_VIEW)).toBe(true)
    expect(written.map(d => d._id)).toEqual(['r1'])
    expect(warnings.join('\n')).toMatch(/unstampedResponsesByUserProfileId/)
  })
})

describe('backfillCreatedByForUser — a failure has to say WHY', () => {

  it('names the reason for a per-doc failure instead of printing `true`', async () => {
    // PouchDB sets `error: true` (a boolean) on a failed row, so the old
    // `${failed[0].error}` printed "true" and told nobody anything. The difference between a
    // transient CouchDB 500 and a permanent `_design/roster-guard` refusal decides the next fix.
    const { service } = makeService({
      docs: [response(1)],
      bulkDocsResults: [{ id: 'r1', error: true, name: 'forbidden', status: 403, reason: 'roster-owned document' }]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    const logged = infos.concat(warnings).join('\n')
    expect(logged).toMatch(/forbidden/)
    expect(logged).toMatch(/roster-owned document/)
    expect(logged).not.toMatch(/\(true\)/)
  })

  it('names the reason when bulkDocs REJECTS with an array of per-doc results', async () => {
    // PouchDB rejects with an ARRAY, which has no `.message`, so `${e.message || e}` printed
    // `[object Object]` — observed live on SEF with 35 failures and no way to tell why.
    const { service } = makeService({
      docs: [response(1)],
      bulkDocsRejects: [{ id: 'r1', error: true, name: 'forbidden', status: 403, reason: 'roster-owned document' }]
    })
    await service.backfillCreatedByForUser(GROUP, PROFILE)
    const logged = warnings.join('\n')
    expect(logged).not.toMatch(/\[object Object\]/)
    expect(logged).toMatch(/forbidden/)
  })

  it('a failure never throws out of the backfill — the sync proceeds', async () => {
    const { service } = makeService({ docs: [response(1)], bulkDocsRejects: new Error('couchdb down') })
    await expect(service.backfillCreatedByForUser(GROUP, PROFILE)).resolves.toBeUndefined()
  })
})
