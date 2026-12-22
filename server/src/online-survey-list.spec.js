/**
 * GET /onlineSurvey/getOnlineSurveys/:groupId: for any group member, and it never carries the
 * upload key (the credential for posting responses).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
const fs = require('fs')
const path = require('path')

const store = new Map()
jest.mock('./db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) {
    if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(store.get(id)))
  }
})))

const { getOnlineSurveys } = require('./online-survey.js')

const GROUP = 'group-sunrise'
const fakeRes = () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (c) => { res.statusCode = c; return res }
  res.send = (b) => { res.body = b; return res }
  return res
}

beforeEach(() => {
  store.clear()
  store.set(GROUP, {
    _id: GROUP,
    onlineSurveys: [
      { formId: 'f1', published: true, locked: true, updatedOn: '2026-11-01', updatedBy: 'admin', uploadKey: 'secret-1' },
      { formId: 'f2', published: false, locked: false, updatedOn: '2026-11-02', updatedBy: 'admin' }
    ]
  })
})

describe('getOnlineSurveys', () => {
  it('ADMIT: lists every survey with its publish state', async () => {
    const res = fakeRes()
    await getOnlineSurveys({ params: { groupId: GROUP } }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body.data).toEqual([
      { formId: 'f1', published: true, locked: true, updatedOn: '2026-11-01', updatedBy: 'admin' },
      { formId: 'f2', published: false, locked: false, updatedOn: '2026-11-02', updatedBy: 'admin' }
    ])
  })

  it('never returns an upload key, nor any field not on its list', async () => {
    store.get(GROUP).onlineSurveys[0].someFutureSecret = 'x'
    const res = fakeRes()
    await getOnlineSurveys({ params: { groupId: GROUP } }, res)
    expect(JSON.stringify(res.body)).not.toMatch(/secret/)
  })

  it('answers an empty list for a group with no surveys', async () => {
    store.set(GROUP, { _id: GROUP })
    const res = fakeRes()
    await getOnlineSurveys({ params: { groupId: GROUP } }, res)
    expect(res.body.data).toEqual([])
  })
})

describe('express-app.js wiring', () => {
  it('is open to members of the group and nobody else', () => {
    const src = fs.readFileSync(path.join(__dirname, 'express-app.js'), 'utf8')
    expect(src).toMatch(/app\.get\('\/onlineSurvey\/getOnlineSurveys\/:groupId', isAuthenticated, belongsToGroup, getOnlineSurveys\)/)
  })
})
