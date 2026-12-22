/**
 * `GroupService.startSession()` returns the credential parts separately and the client sets the
 * `Authorization` header itself: credentials embedded in a URL do not authenticate in a browser.
 */
const { sessionCredentials } = require('./session-credentials.js')

const ARGS = {
  protocol: 'https',
  hostName: 'pro.ddev.site',
  groupId: 'group-6559da27',
  username: 'adminUser-0009e77a-9953-44fd-b41a-9ff3caa833e6-1786778655433',
  password: 'a4e1c0de-1111-2222-3333-444455556666'
}

describe('sessionCredentials', () => {
  it('returns the url and the credentials as separate fields', () => {
    expect(sessionCredentials(ARGS)).toEqual({
      url: 'https://pro.ddev.site/db/group-6559da27',
      username: ARGS.username,
      password: ARGS.password
    })
  })

  it('never puts the credentials in the url', () => {
    const { url } = sessionCredentials(ARGS)
    expect(url).not.toContain('@')
    expect(url).not.toContain(ARGS.username)
    expect(url).not.toContain(ARGS.password)
  })

  it('does not emit the old dbUrlWithCredentials field', () => {
    // Kept out deliberately: a consumer that still reads it would keep the trap alive.
    expect(sessionCredentials(ARGS).dbUrlWithCredentials).toBeUndefined()
  })

  it('refuses a group id that could widen the path it sits in', () => {
    expect(() => sessionCredentials({ ...ARGS, groupId: '../_users' })).toThrow(/group/i)
  })
})

describe('the server no longer builds a credentialed url', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'shared', 'services', 'group', 'group.service.ts'), 'utf8')
    .split(/\r?\n/)
    .map(line => line.replace(/(^|\s)\/\/.*/, '$1'))
    .join(String.fromCharCode(10))

  it('has no `user:password@host` template left in startSession', () => {
    expect(source).not.toMatch(/\$\{adminUsername\}:\$\{adminPassword\}@/)
  })

  it('returns the separated shape instead', () => {
    expect(source).toContain('sessionCredentials(')
  })
})
