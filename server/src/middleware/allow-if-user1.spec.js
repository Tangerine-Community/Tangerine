/**
 * allowIfUser1 admits only the superuser named in T_USER1, never an account that merely has the name 'user1'.
 */
const { createLoginJWT } = require('../auth-utils')
const allowIfUser1 = require('./allow-if-user1.js')

const run = (username) => {
  const token = createLoginJWT({ username, permissions: { sitewidePermissions: [], groupPermissions: [] } })
  const req = { headers: { authorization: token }, cookies: {}, url: '/api/create/csvDataSets/x' }
  const res = { statusCode: 200, status (code) { this.statusCode = code; return this }, send () { return this } }
  let passed = false
  allowIfUser1(req, res, () => { passed = true })
  return { passed, status: res.statusCode }
}

describe('allowIfUser1 reads the superuser name from config', () => {
  const saved = process.env.T_USER1
  afterEach(() => { if (saved === undefined) delete process.env.T_USER1; else process.env.T_USER1 = saved })

  it('admits the configured superuser', () => {
    process.env.T_USER1 = 'rootadmin'
    expect(run('rootadmin')).toEqual({ passed: true, status: 200 })
  })

  it('refuses an ordinary account named user1 when the superuser is renamed', () => {
    process.env.T_USER1 = 'rootadmin'
    expect(run('user1')).toEqual({ passed: false, status: 401 })
  })

  it('refuses everyone, user1 included, when T_USER1 is unset', () => {
    delete process.env.T_USER1
    expect(run('user1')).toEqual({ passed: false, status: 401 })
  })
})
