/**
 * `/api/:groupId/:docId`: POST/PUT need `can_import_roster` OR `can_access_uploads` in this group; DELETE is never allowed.
 * Reads express-app.js (like group-route-guard.spec.js) so the assertion is about the real mount.
 */
const fs = require('fs')
const path = require('path')
const express = require('express')
const request = require('supertest')

const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
  .split(/\r?\n/).map(l => l.replace(/(^|\s)\/\/.*/, '$1'))

const mount = (verb) => source.filter(l => l.includes(`app.${verb}('/api/:groupId/:docId'`))

describe('/api/:groupId/:docId write gate (#6)', () => {
  test.each(['put', 'post'])('%s needs can_import_roster or can_access_uploads in the route group', (verb) => {
    const lines = mount(verb)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/permitOnGroupIfEither\(\s*\[\s*'can_import_roster'\s*,\s*'can_access_uploads'\s*\]\s*\)/)
  })

  test('DELETE is never routed to a handler that removes a document', () => {
    const lines = mount('delete')
    expect(lines.join('\n')).not.toMatch(/group-doc-delete/)
    expect(lines.join('\n')).toMatch(/405/)
  })
})

// The gate itself, both ways: the permission passes, membership alone does not.
describe('permitOnGroupIfEither as mounted for #6', () => {
  const { permitOnGroupIfEither } = require('../middleware/permitted.js')
  const appAs = (user) => {
    const app = express()
    app.use((req, res, next) => { req.user = user; next() })
    app.put('/api/:groupId/:docId', permitOnGroupIfEither(['can_import_roster', 'can_access_uploads']), (req, res) => res.status(200).send({ ok: true }))
    return app
  }
  const member = (perms, group = 'group-a') => ({ name: 'u', groupPermissions: [{ groupName: group, permissions: perms }], memberships: [group] })

  test.each([['can_import_roster'], ['can_access_uploads']])('admits a member holding %s', async (perm) => {
    await request(appAs(member([perm]))).put('/api/group-a/doc1').expect(200)
  })
  test('refuses a member with neither permission', async () => {
    await request(appAs(member(['can_access_data']))).put('/api/group-a/doc1').expect(403)
  })
  test('refuses the permission held in another group', async () => {
    await request(appAs(member(['can_import_roster'], 'group-b'))).put('/api/group-a/doc1').expect(403)
  })
})
