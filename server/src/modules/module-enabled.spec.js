/**
 * moduleEnabledFor: whether a group runs a module, read from the group's registry doc without creating a database.
 */
const opened = []
const docs = new Map()
jest.mock('../db.js', () => function DB (name, options) {
  opened.push({ name, options })
  return {
    get: async (id) => {
      const doc = docs.get(`${name}/${id}`)
      if (!doc) throw Object.assign(new Error('missing'), { status: 404 })
      return doc
    }
  }
})

const { moduleEnabledFor } = require('./module-enabled.js')

beforeEach(() => { opened.length = 0; docs.clear() })

describe('moduleEnabledFor', () => {
  it('is true for a module the group registry enables', async () => {
    docs.set('group-a/module-registry', { _id: 'module-registry', modules: [{ id: 'class' }] })
    expect(await moduleEnabledFor('class', [])('group-a')).toBe(true)
  })

  it('is true for a site module and false once the group disables it', async () => {
    expect(await moduleEnabledFor('class', ['class'])('group-a')).toBe(true)
    docs.set('group-a/module-registry', { _id: 'module-registry', modules: [], disabled: ['class'] })
    expect(await moduleEnabledFor('class', ['class'])('group-a')).toBe(false)
  })

  it('reads only the asked group and never creates its database', async () => {
    docs.set('group-b/module-registry', { _id: 'module-registry', modules: [{ id: 'class' }] })
    expect(await moduleEnabledFor('class', [])('group-a')).toBe(false)
    expect(opened).toEqual([{ name: 'group-a', options: { skip_setup: true } }])
  })
})

describe('requireModule', () => {
  const express = require('express')
  const request = require('supertest')
  const { requireModule } = require('./module-enabled.js')
  const appWith = (gate) => {
    const app = express()
    const router = express.Router({ mergeParams: true })
    router.use(gate)
    router.get('/thing', (req, res) => res.send({ ok: true }))
    router.post('/guard', (req, res) => res.send({ ok: true, guard: true }))
    app.use('/api/:group/mod', router)
    app.use('/app/:groupId/mod', router)
    return app
  }

  it('lets the request through when the module is on for that group', async () => {
    const asked = []
    const app = appWith(requireModule('mod', async (g) => { asked.push(g); return true }))
    const res = await request(app).get('/api/group-a/mod/thing')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(asked).toEqual(['group-a'])
  })

  it('reads the group from a groupId parameter too', async () => {
    const asked = []
    const app = appWith(requireModule('mod', async (g) => { asked.push(g); return true }))
    expect((await request(app).get('/app/group-b/mod/thing')).status).toBe(200)
    expect(asked).toEqual(['group-b'])
  })

  it('refuses with 404 when the module is off for that group', async () => {
    const app = appWith(requireModule('mod', async () => false))
    const res = await request(app).get('/api/group-a/mod/thing')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, code: 'NOT_FOUND', message: 'mod is not enabled for this group' })
  })

  it('answers 500 without detail when the check itself fails', async () => {
    const app = appWith(requireModule('mod', async () => { throw new Error('couch down at http://admin:pw@x') }))
    const res = await request(app).get('/api/group-a/mod/thing')
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ ok: false, code: 'SERVER_ERROR', message: 'internal error' })
  })

  it('skips the check for an exempt path only', async () => {
    const app = appWith(requireModule('mod', async () => false, { except: ['/guard'] }))
    expect((await request(app).post('/api/group-a/mod/guard')).status).toBe(200)
    expect((await request(app).get('/api/group-a/mod/thing')).status).toBe(404)
  })
})
