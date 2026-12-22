/**
 * Publishing a form as an online survey is a release: can_access_releases (not can_manage_forms)
 * gates all four routes behind the Deploy screen's Online Surveys card.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { permitOnGroupIf } = require('./middleware/permitted.js')

const GROUP = 'group-sunrise'
const token = (groupName, permissions) => createLoginJWT({
  username: 'u', permissions: { sitewidePermissions: [], groupPermissions: [{ groupName, permissions }] }
})

const ROUTES = [
  ['post', "/onlineSurvey/publish/:groupId/:formId", `/onlineSurvey/publish/${GROUP}/f1`, 'publishSurvey'],
  ['put', "/onlineSurvey/unpublish/:groupId/:formId", `/onlineSurvey/unpublish/${GROUP}/f1`, 'unpublishSurvey'],
  ['post', "/editor/release-online-survey-app/:groupId/:formId/:releaseType/:appName/", `/editor/release-online-survey-app/${GROUP}/f1/prod/Title/`, 'releaseOnlineSurveyApp'],
  ['post', "/editor/unrelease-online-survey-app/:groupId/:formId/:releaseType/", `/editor/unrelease-online-survey-app/${GROUP}/f1/prod/`, 'unreleaseOnlineSurveyApp'],
]

const app = express()
for (const [verb, route] of ROUTES) {
  app[verb](route, isAuthenticated, permitOnGroupIf('can_access_releases'), (req, res) => res.send({ ok: true }))
}

describe('online survey publishing belongs to can_access_releases', () => {
  for (const [verb, , url] of ROUTES) {
    const call = (t) => request(app)[verb === 'use' ? 'get' : verb](url).set('Authorization', t)
    it(`ADMIT: a releaser of the group -- ${url}`, async () => {
      expect((await call(token(GROUP, ['can_access_releases']))).status).toBe(200)
    })
    it(`refuses a form editor without release permission -- ${url}`, async () => {
      expect((await call(token(GROUP, ['can_manage_forms']))).status).toBe(403)
    })
    it(`refuses a releaser of a different group -- ${url}`, async () => {
      expect((await call(token('group-harbour', ['can_access_releases']))).status).toBe(403)
    })
  }
})

describe('editor Online Surveys screen offers the buttons to the same permission', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../editor/src/app/groups/release-online-survey/release-online-survey.component.html'), 'utf8')
  it('publish and unpublish buttons are shown to can_access_releases', () => {
    expect(html.match(/permission:'can_access_releases'/g) || []).toHaveLength(2)
  })
  it('no button on the screen is gated on can_manage_forms', () => {
    expect(html).not.toContain("permission:'can_manage_forms'")
  })
})

describe('express-app.js wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, 'express-app.js'), 'utf8')
  for (const [verb, route, , handler] of ROUTES) {
    it(`${route} is gated on can_access_releases`, () => {
      expect(src).toContain(`app.${verb}('${route}', isAuthenticated, permitOnGroupIf('can_access_releases'), ${handler})`)
    })
  }
})
