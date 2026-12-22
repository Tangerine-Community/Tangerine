/**
 * dat-output routes refuse a group that has not enabled the module.
 */
const express = require('express')
const request = require('supertest')

jest.mock('tangy-log', () => ({ log: { info () {}, error () {}, warn () {} }, clog () {} }))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => next())
jest.mock('../module-enabled.js', () => ({
  ...jest.requireActual('../module-enabled.js'),
  moduleEnabledFor: (moduleId, instanceModules) => async (groupId) => {
    global.__datAsked.push({ moduleId, instanceModules, groupId })
    return global.__datOn
  }
}))

const datOutput = require('./index.js')

const appWith = async (on) => {
  global.__datOn = on
  global.__datAsked = []
  const app = express()
  await datOutput.hooks.declareAppRoutes({ app, tangyModules: { enabledModules: ['dat-output'] } })
  return app
}

describe('dat-output module gate', () => {
  it.each(['/app/group-a/dat-output/index.html', '/app/group-a/dat-output-url'])('refuses %s with 404 when the module is off', async (url) => {
    const res = await request(await appWith(false)).get(url)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, code: 'NOT_FOUND', message: 'dat-output is not enabled for this group' })
    expect(global.__datAsked).toEqual([{ moduleId: 'dat-output', instanceModules: ['dat-output'], groupId: 'group-a' }])
  })

  it('passes the request on when the module is on', async () => {
    const res = await request(await appWith(true)).get('/app/group-a/dat-output/missing.html')
    expect(res.body.code).toBeUndefined()
    expect(global.__datAsked).toHaveLength(1)
  })
})
