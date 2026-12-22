/**
 * Run-5 #6: response reads live only in GroupResponsesService (Nest, gated in core.module.ts).
 * - Two old URLs stay alive because copies of them are outside this repo: links inside CSV files already
 *   exported (/app/:g/response-variable-value) and each existing group's dashboard (/app/:g/responsesByMonthAndFormId).
 *   They only redirect; they read nothing, so the one gate stays the only gate.
 * - No Express route may read responses again (the old routes were gated on membership only).
 */
const fs = require('fs')
const path = require('path')
const express = require('express')
const request = require('supertest')
const redirects = require('./legacy-response-redirects.js')

const app = express()
app.get('/app/:groupId/response-variable-value/:responseId/:variableName', redirects.variableValue)
app.get('/app/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', redirects.byMonthAndFormId)
app.get('/api/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', redirects.byMonthAndFormId)

describe('legacy response URLs redirect to the one gated route', () => {
  test('a CSV media link keeps its part', async () => {
    const res = await request(app).get('/app/group-a/response-variable-value/r1/photo?part=2')
    expect(res.status).toBe(308)
    expect(res.headers.location).toBe('/group-responses/variable/group-a/r1/photo?part=2')
  })
  test('a plain CSV value link', async () => {
    const res = await request(app).get('/app/group-a/response-variable-value/r1/name')
    expect(res.headers.location).toBe('/group-responses/variable/group-a/r1/name')
  })
  test('path segments are re-encoded, never re-interpreted', async () => {
    const res = await request(app).get('/app/group-a/response-variable-value/r1/' + encodeURIComponent('../../x?y'))
    expect(res.headers.location).toBe('/group-responses/variable/group-a/r1/' + encodeURIComponent('../../x?y'))
  })
  test('the dashboard read, with and without limit/skip', async () => {
    let res = await request(app).get('/app/group-a/responsesByMonthAndFormId/2026-11-f1')
    expect(res.status).toBe(308)
    expect(res.headers.location).toBe('/group-dashboard/byMonthAndFormId/group-a/2026-11-f1')
    res = await request(app).get('/app/group-a/responsesByMonthAndFormId/2026-11-f1/10/20')
    expect(res.headers.location).toBe('/group-dashboard/byMonthAndFormId/group-a/2026-11-f1?limit=10&skip=20')
  })
  test('the 2020-05..2021-10 dashboard read (/api spelling)', async () => {
    const res = await request(app).get('/api/group-a/responsesByMonthAndFormId/2026-11-f1/10')
    expect(res.status).toBe(308)
    expect(res.headers.location).toBe('/group-dashboard/byMonthAndFormId/group-a/2026-11-f1?limit=10')
  })
})

describe('no Express route reads responses', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
  test.each([
    'group-responses.js', 'group-responses-by-form-id.js', 'group-responses-by-month-and-form-id.js',
    'group-response-variable-value.js', 'group-doc-read.js',
  ])('express-app.js does not mount routes/%s', (file) => {
    expect(src).not.toContain(`routes/${file}`)
  })
  // Prefix match: any /api/:groupId/responses... mount except the one redirect line asserted below.
  const withoutRedirect = src.split(/\r?\n/).filter(l => !l.includes('legacyResponseRedirects.byMonthAndFormId')).join('\n')
  test.each(['/api/:groupId/responses', '/api/:groupId/responsesByFormId', '/api/:groupId/responsesByMonthAndFormId'])(
    'express-app.js does not mount %s', (p) => { expect(withoutRedirect).not.toContain(`'${p}`) })
  test('/api/:groupId/responsesByMonthAndFormId is mounted only as the redirect', () => {
    const mounts = src.split(/\r?\n/).filter(l => l.includes("'/api/:groupId/responsesByMonthAndFormId"))
    expect(mounts).toEqual(["app.get('/api/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, legacyResponseRedirects.byMonthAndFormId)"])
  })
  test('no route module queries a response view', () => {
    const dir = __dirname
    const offenders = fs.readdirSync(dir)
      .filter(f => f.endsWith('.js') && !f.endsWith('.spec.js'))
      .filter(f => /responsesByStartUnixTime|['"]responsesByFormId['"]|responsesByMonthAndFormId/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})

describe('no caller in this repo still asks the old URLs', () => {
  const root = path.join(__dirname, '..', '..', '..')
  const callers = [
    'editor/src/app/groups/responses/responses.component.ts',
    'editor/src/app/tangy-forms/tangy-form.service.ts',
    'online-survey-app/src/app/tangy-forms/tangy-form.service.ts',
    'content-sets/default/editor/index.html',
  ]
  test.each(callers)('%s', (file) => {
    const src = fs.readFileSync(path.join(root, file), 'utf8')
    expect(src).not.toMatch(/\/responsesByMonthAndFormId\/|\/responsesByFormId\/|\/api\/\$\{[^}]+\}\/responses\//)
    expect(src).toMatch(/\/group-responses\/|\/group-dashboard\//)
  })
})
