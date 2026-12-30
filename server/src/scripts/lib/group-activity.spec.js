/**
 * push-all-groups-views does the groups in use first: activity is read from the dates inside a group's records.
 */
const { recordDate, readActiveDays, planGroups } = require('./group-activity.js')

const NOW = Date.parse('2026-12-24T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const ago = days => NOW - days * DAY

/** A CouchDB double: `groups` maps a database name to `{ docs, size }`. */
function couch (groups) {
  const calls = []
  const get = async (url) => {
    calls.push(url)
    const [, db, changes] = url.replace('http://admin:s3cret@couchdb:5984', '').match(/^\/([^/?]+)(\/_changes)?/)
    if (!groups[db]) { throw Object.assign(new Error('not found'), { response: { status: 404 } }) }
    if (changes) { return { data: { results: groups[db].docs.map(doc => ({ id: doc._id, doc })) } } }
    return { data: { sizes: { external: groups[db].size } } }
  }
  return { get, calls }
}
const plan = (groups, extra = {}, names = Object.keys(groups)) =>
  planGroups({ target: 'http://admin:s3cret@couchdb:5984/', get: couch(groups).get, now: NOW, days: 30, log: () => {}, ...extra }, names)
const names = list => list.map(group => group.name)

describe('recordDate', () => {
  it('uses the upload date when there is one, even if another date is newer', () => {
    expect(recordDate({ uploadDatetime: ago(50), startUnixtime: ago(60), lastModified: ago(5) }, NOW)).toBe(ago(50))
  })

  it.each(['startUnixtime', 'endUnixtime', 'lastModified'])('falls back to %s', (field) => {
    expect(recordDate({ [field]: ago(3) }, NOW)).toBe(ago(3))
  })

  it('takes the newest of the fallback dates', () => {
    expect(recordDate({ startUnixtime: ago(9), endUnixtime: ago(8), lastModified: ago(2) }, NOW)).toBe(ago(2))
  })

  it('reads a number held as text and an ISO date', () => {
    expect(recordDate({ uploadDatetime: String(ago(4)) }, NOW)).toBe(ago(4))
    expect(recordDate({ lastModified: '2026-12-20T00:00:00.000Z' }, NOW)).toBe(ago(4))
  })

  it('ignores a local date text, a date in the future and a missing date', () => {
    expect(recordDate({ startUnixtime: '6/12/2026, 10:00:00' }, NOW)).toBe(0)
    expect(recordDate({ uploadDatetime: NOW + 5 * DAY, startUnixtime: ago(40) }, NOW)).toBe(ago(40))
    expect(recordDate({ _id: 'x' }, NOW)).toBe(0)
  })
})

describe('planGroups', () => {
  const groups = {
    'group-old-big': { size: 900, docs: [{ _id: '1', startUnixtime: ago(900) }] },
    'group-empty': { size: 1, docs: [{ _id: '_design/v', lastModified: ago(1) }] },
    'group-active-big': { size: 500, docs: [{ _id: '1', uploadDatetime: ago(29) }] },
    'group-old-small': { size: 5, docs: [{ _id: '1', startUnixtime: ago(31) }] },
    'group-active-small': { size: 20, docs: [{ _id: '1', startUnixtime: ago(400) }, { _id: '2', startUnixtime: ago(1) }] }
  }

  it('puts active groups first, then groups with no dated record, then old ones, each smallest first', async () => {
    expect(names(await plan(groups))).toEqual(['group-active-small', 'group-active-big', 'group-empty', 'group-old-small', 'group-old-big'])
  })

  it('marks only groups with a record inside the window as active; design docs do not count', async () => {
    expect(names((await plan(groups)).filter(group => group.active))).toEqual(['group-active-small', 'group-active-big'])
  })

  it('counts a group it cannot read as active', async () => {
    const [first] = await plan(groups, {}, ['group-old-big', 'group-missing'])
    expect(first).toMatchObject({ name: 'group-missing', active: true })
  })

  it('reads at most 100 changes of a group, newest first', async () => {
    const c = couch(groups)
    await plan(groups, { get: c.get }, ['group-empty'])
    expect(c.calls.filter(url => url.includes('/_changes'))).toEqual([expect.stringMatching(/descending=true&limit=100&include_docs=true$/)])
  })
})

describe('readActiveDays', () => {
  it('reads the number of days, and null when the option is absent', () => {
    expect(readActiveDays(['--active-days', '30'])).toBe(30)
    expect(readActiveDays(['--active-days=7'])).toBe(7)
    expect(readActiveDays([])).toBe(null)
  })

  it.each([[['--active-days']], [['--active-days', 'abc']], [['--active-days', '0']], [['--active-days=-3']], [['--actve-days', '30']], [['30']]])('refuses %j', (argv) => {
    expect(() => readActiveDays(argv)).toThrow()
  })
})
