const fs = require('fs')
const os = require('os')
const path = require('path')
const { classify, setPasswordPolicies } = require('./set-group-password-policy.js')

const SITE = { passwordPolicy: '(?=.*\\d).{10,}', passwordRecipe: 'Ten characters and a digit' }

describe('set-group-password-policy', () => {
  let dir
  const file = id => path.join(dir, id, 'client', 'app-config.json')
  const put = (id, text) => {
    fs.mkdirSync(path.dirname(file(id)), { recursive: true })
    fs.writeFileSync(file(id), text)
  }
  const read = id => JSON.parse(fs.readFileSync(file(id), 'utf8'))
  const run = write => setPasswordPolicies({ groupsDir: dir, write, policyFor: async () => SITE, log: () => {} })

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-policy-'))
    put('group-missing', JSON.stringify({ groupName: 'M', serverUrl: 'https://x/' }))
    put('group-empty', JSON.stringify({ passwordPolicy: '' }))
    put('group-own', JSON.stringify({ passwordPolicy: '.{12,}', passwordRecipe: 'mine' }))
    put('group-nopw', JSON.stringify({ noPassword: true }))
    put('group-broken', '{ not json')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('sorts a group by its password setting', () => {
    expect(classify({})).toBe('missing')
    expect(classify({ passwordPolicy: null })).toBe('missing')
    expect(classify({ passwordPolicy: '' })).toBe('empty')
    expect(classify({ passwordPolicy: '.{8,}' })).toBe('own')
    expect(classify({ noPassword: true, passwordPolicy: '.{8,}' })).toBe('no_password')
  })

  it('a dry run writes nothing and names the group it would change', async () => {
    const before = fs.readFileSync(file('group-missing'), 'utf8')
    const report = await run(false)
    expect(report.missing).toEqual(['group-missing'])
    expect(report.written).toBe(0)
    expect(fs.readFileSync(file('group-missing'), 'utf8')).toBe(before)
  })

  it('--write saves the site rule and its description, and keeps every other setting', async () => {
    const report = await run(true)
    expect(report.written).toBe(1)
    expect(read('group-missing')).toEqual({ groupName: 'M', serverUrl: 'https://x/', ...SITE })
  })

  it('never changes a group with its own rule, an empty rule or no-password sign-in, and lists them', async () => {
    const report = await run(true)
    expect(read('group-own')).toEqual({ passwordPolicy: '.{12,}', passwordRecipe: 'mine' })
    expect(read('group-empty')).toEqual({ passwordPolicy: '' })
    expect(read('group-nopw')).toEqual({ noPassword: true })
    expect(report.empty).toEqual(['group-empty'])
    expect(report.no_password).toEqual(['group-nopw'])
  })

  it('reports an unreadable app-config as failed and leaves it alone', async () => {
    const report = await run(true)
    expect(report.failed).toEqual(['group-broken'])
    expect(fs.readFileSync(file('group-broken'), 'utf8')).toBe('{ not json')
  })

  it('a second run has nothing to do', async () => {
    await run(true)
    const report = await run(true)
    expect(report.missing).toEqual([])
    expect(report.written).toBe(0)
  })
})
