/**
 * Online survey with an access code: login trades the code (the tail of a user-profile `_id`) for a JWT; saveResponse is gated by
 * the upload key, not the login (the JWT is attribution only). The fixture spells the key `uploadKey` as `publishSurvey` writes it, not as a reader might.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const PROFILE_ID = 'user-profile-4f21c9-A1B2C3'
/** The access code IS the tail of the profile id. Six characters, the platform default. */
const SHORT_CODE = 'A1B2C3'
const GROUP = 'group-sunrise'
const FORM = 'form-household-survey'
const UPLOAD_KEY = '329369df-4a3f-4030-8e81-07e52d421614'

// A second group publishing the same form id with its own key: keys are minted per (group, form), so one group's key must not open the other's form.
const ECLIPSE = 'group-eclipse'
const ECLIPSE_KEY = 'ec11d5e0-1111-4222-8333-444455556666'

/** Every document `saveResponse` posts, in order. */
const posted = []
/** Set per test to model published/unpublished/other-key surveys. */
let surveys
let eclipseSurveys

const resetSurveys = () => {
  // Exactly the shape `publishSurvey` writes.
  surveys = [{
    formId: FORM,
    published: true,
    updatedOn: new Date().toISOString(),
    updatedBy: 'user1',
    uploadKey: UPLOAD_KEY,
    // Unlocked by default; the access-code blocks below lock it themselves.
    locked: false
  }]
  eclipseSurveys = [{
    formId: FORM,
    published: true,
    updatedOn: new Date().toISOString(),
    updatedBy: 'user1',
    uploadKey: ECLIPSE_KEY,
    locked: false
  }]
}
resetSurveys()

/**
 * Documents already in a group database, keyed `<dbName>/<docId>` so a lookup in the wrong group
 * cannot pass by accident. The access-code profile lives in group-sunrise only.
 */
let groupDocs
const resetGroupDocs = () => {
  groupDocs = {
    'group-sunrise/user-profile-4f21c9-A1B2C3': { _id: 'user-profile-4f21c9-A1B2C3', form: { id: 'user-profile' } },
    'group-sunrise/response-existing': { _id: 'response-existing', _rev: '1-a', form: { id: 'form-household-survey' } }
  }
}
resetGroupDocs()
/** Every groups-db write publishSurvey makes. */
const groupWrites = []

jest.mock('./db.js', () => {
  return function DB (name) {
    if (name === 'groups') {
      return {
        get: async (id) => {
          if (id === 'group-sunrise') { return { _id: 'group-sunrise', onlineSurveys: global.__surveys() } }
          if (id === 'group-eclipse') { return { _id: 'group-eclipse', onlineSurveys: global.__eclipseSurveys() } }
          throw new Error('not_found')
        },
        put: async (doc) => { global.__groupWrites().push(doc); return { ok: true } },
        post: async (doc) => { global.__groupWrites().push(doc); return { ok: true } }
      }
    }
    return {
      get: async (id) => {
        const doc = global.__groupDocs()[`${name}/${id}`]
        if (doc) { return doc }
        throw Object.assign(new Error('missing'), { status: 404 })
      },
      query: async (view, options) => {
        if (view !== 'responsesByUserProfileShortCode') { return { rows: [] } }
        // The view emits the last six characters of the profile id, so only that key matches.
        if (options.key === 'A1B2C3') {
          return { rows: [{ doc: { _id: 'user-profile-4f21c9-A1B2C3', form: { id: 'user-profile' } } }] }
        }
        // Audit run-3 #4: a profile planted with _id 'user1' is shorter than the short-code length,
        // so the view emits its whole id and the code 'user1' resolves to it.
        if (options.key === 'user1') { return { rows: [{ doc: { _id: 'user1', form: { id: 'user-profile' } } }] } }
        return { rows: [] }
      },
      post: async (doc) => { global.__posted().push(doc); return { ok: true, id: 'response-1' } }
    }
  }
})

global.__surveys = () => surveys
global.__eclipseSurveys = () => eclipseSurveys
global.__posted = () => posted
global.__groupDocs = () => groupDocs
global.__groupWrites = () => groupWrites

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { login, saveResponse, publishSurvey } = require('./online-survey.js')
const hasSurveyUploadKey = require('./middleware/has-online-survey-upload-key.js')
const isAuthenticated = require('./middleware/is-authenticated.js')

const app = express()
app.use(cookieParser())
app.use(express.json())
app.post('/onlineSurvey/login/:groupId/:accessCode', login)
app.post('/onlineSurvey/saveResponse/:groupId/:formId', hasSurveyUploadKey, saveResponse)
// publishSurvey reads req.user; the real mount puts isAuthenticated + can_access_releases in front.
app.post('/onlineSurvey/publish/:groupId/:formId', (req, res, next) => { req.user = { name: 'user1' }; next() }, publishSurvey)
// Any session-gated route. /extendSession and every group gate sit behind this same middleware.
app.get('/probe/session', isAuthenticated, (req, res) => res.send({ name: req.user.name, isSuperAdmin: req.user.isSuperAdmin }))

const signIn = (code) => request(app).post(`/onlineSurvey/login/${GROUP}/${code}`).send({})

const submit = (body, headers = {}, formId = FORM) => {
  let req = request(app).post(`/onlineSurvey/saveResponse/${GROUP}/${formId}`)
  Object.entries(headers).forEach(([k, v]) => { req = req.set(k, v) })
  return req.send(body)
}

const A_RESPONSE = () => ({ _id: 'response-1', collection: 'TangyFormResponse', form: { id: FORM }, items: [], complete: true })
const withKey = (extra = {}) => ({ formUploadToken: UPLOAD_KEY, ...extra })

beforeEach(() => { posted.length = 0; groupWrites.length = 0; resetSurveys(); resetGroupDocs() })

describe('signing in with an access code', () => {

  it('accepts a code that resolves to a user-profile in the group', async () => {
    const res = await signIn(SHORT_CODE)
    expect(res.status).toBe(200)
    expect(res.body.data.token).toBeTruthy()
  })

  // The survey app's contract (online-survey-app authentication.service.ts setTokens): it stores
  // `username` as the access code and logs in again with it to extend the session, and stores
  // `permissions`. A token without them logs the respondent out at the first extension.
  it('carries the access code as username and empty permissions, which the survey app reads', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString())
    expect(claims.username).toBe(SHORT_CODE)
    expect(claims.permissions).toEqual({ groupPermissions: [], sitewidePermissions: [] })
  })

  it('refuses a code that resolves to nothing', async () => {
    expect((await signIn('NOPE99')).status).toBe(401)
  })
})

describe('submitting a response from a survey released WITH an access code', () => {
  beforeEach(() => { surveys[0].locked = true })

  it('records which access code the response was collected under, as the tail of the profile id', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(res.status).toBe(200)
    expect(posted).toHaveLength(1)
    // This is the whole point: the code is not a separate field, it is recoverable from the stamp.
    expect(posted[0].userProfileId).toBe(PROFILE_ID)
    expect(posted[0].userProfileId.slice(-SHORT_CODE.length)).toBe(SHORT_CODE)
  })

  it('attributes the response the way CSV and reporting join on it', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(posted[0].tangerineModifiedByUserId).toBe(PROFILE_ID)
    expect(posted[0].tangerineModifiedOn).toEqual(expect.any(Number))
  })

  it('takes the identity from the signed claim, not from the body', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    await submit({ ...A_RESPONSE(), userProfileId: 'FORGED' }, withKey({ authorization: token }))
    expect(posted[0].userProfileId).toBe(PROFILE_ID)
  })

  it('accepts the token as a Bearer header too', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    await submit(A_RESPONSE(), withKey({ authorization: `Bearer ${token}` }))
    expect(posted[0].userProfileId).toBe(PROFILE_ID)
  })

  it('keeps the form id the URL named', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(posted[0].formId).toBe(FORM)
  })
})

describe('submitting from an UNLOCKED survey, which has no access code', () => {

  it('still saves, because a release without a code has no login to present', async () => {
    const res = await submit(A_RESPONSE(), withKey())
    expect(res.status).toBe(200)
    expect(posted).toHaveLength(1)
  })

  it('leaves the response unattributed rather than half-attributed', async () => {
    await submit(A_RESPONSE(), withKey())
    expect(posted[0].userProfileId).toBeUndefined()
    expect(posted[0].tangerineModifiedByUserId).toBeUndefined()
  })

  it('ignores a token that carries no profile, and still saves', async () => {
    const { createLoginJWT } = require('./auth-utils')
    const token = createLoginJWT({ username: 'FORGED', permissions: { sitewidePermissions: [], groupPermissions: [] } })
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    // Attribution is one block and it is best-effort: a junk token must not cost the respondent
    // their submission, and must not attribute it to anybody either.
    expect(res.status).toBe(200)
    expect(posted[0].userProfileId).toBeUndefined()
  })
})

describe('the upload key, which is the whole of this route\'s authorization (finding 46)', () => {

  it('admits the key the survey was published with', async () => {
    // The admit case first: a gate that refuses everything passes every refusal test ever written.
    expect((await submit(A_RESPONSE(), withKey())).status).toBe(200)
  })

  it('refuses a submission with no key at all', async () => {
    const res = await submit(A_RESPONSE())
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses a wrong key, even with a valid access-code login', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const res = await submit(A_RESPONSE(), { formUploadToken: 'totally-wrong', authorization: token })
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses an empty key, which is what an unsubstituted app-config placeholder sends', async () => {
    const res = await submit(A_RESPONSE(), { formUploadToken: '' })
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses a form that is not published for this group', async () => {
    const res = await submit(A_RESPONSE(), withKey(), 'form-not-published')
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses an unpublished survey even though its row survives with the key on it', async () => {
    // `unpublishSurvey` sets published:false and deletes uploadKey, but a row written by an older
    // release can still carry one. Closed is closed.
    surveys[0].published = false
    const res = await submit(A_RESPONSE(), withKey())
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses when the survey row has no key stored, rather than treating two absences as a match', async () => {
    // The finding, stated as a test: this is the exact state that returned 200 and wrote the doc.
    delete surveys[0].uploadKey
    expect((await submit(A_RESPONSE())).status).toBe(401)
    expect((await submit(A_RESPONSE(), withKey())).status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('reads the header case-insensitively, because HTTP lowercases it on the wire', async () => {
    // The second half of finding 46: the client spells it `formUploadToken`, it arrives as
    // `formuploadtoken`, and `req.headers.formUploadToken` is therefore always undefined.
    expect((await submit(A_RESPONSE(), { formuploadtoken: UPLOAD_KEY })).status).toBe(200)
    expect((await submit(A_RESPONSE(), { FORMUPLOADTOKEN: UPLOAD_KEY })).status).toBe(200)
  })

  it('refuses a group with no surveys at all', async () => {
    surveys = []
    const res = await submit(A_RESPONSE(), withKey())
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses a group that does not exist', async () => {
    const res = await request(app)
      .post('/onlineSurvey/saveResponse/group-nope/form-household-survey')
      .set('formUploadToken', UPLOAD_KEY)
      .send(A_RESPONSE())
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })
})

describe('the key is valid for ONE form response in ONE group and nothing else (scope)', () => {
  const FORM_B = 'form-attendance'
  const KEY_B = 'b0000000-2222-4333-8444-555566667777'

  // Give the same group a SECOND published form with its own distinct key.
  const publishFormB = () => surveys.push({
    formId: FORM_B, published: true, uploadKey: KEY_B,
    updatedOn: new Date().toISOString(), updatedBy: 'user1', locked: false
  })

  it('opens the OTHER form in the same group with the OTHER form\'s key (admit)', async () => {
    publishFormB()
    const res = await submit({ ...A_RESPONSE(), form: { id: FORM_B } }, { formUploadToken: KEY_B }, FORM_B)
    expect(res.status).toBe(200)
    expect(posted).toHaveLength(1)
  })

  it('will NOT open a different form in the same group -- one form\'s key is not the group\'s key', async () => {
    publishFormB()
    const res = await submit(A_RESPONSE(), withKey(), FORM_B) // FORM's key against FORM_B
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('will NOT open the SAME form id in another group -- the key is per group, not per form name', async () => {
    // group-eclipse publishes the identical form id with a different key.
    const wrong = await request(app)
      .post(`/onlineSurvey/saveResponse/${ECLIPSE}/${FORM}`)
      .set('formUploadToken', UPLOAD_KEY) // group-sunrise's key
      .send(A_RESPONSE())
    expect(wrong.status).toBe(401)
    expect(posted).toHaveLength(0)
    // admit: group-eclipse's OWN key opens group-eclipse's form.
    const right = await request(app)
      .post(`/onlineSurvey/saveResponse/${ECLIPSE}/${FORM}`)
      .set('formUploadToken', ECLIPSE_KEY)
      .send(A_RESPONSE())
    expect(right.status).toBe(200)
  })

  it('cannot be repointed by the body: a body that names another form is refused', async () => {
    // A caller with FORM's valid key submits a body that claims a different form. The key opens one
    // published form, so the body must BE that form's response -- not be relabelled as one.
    const res = await submit(
      { ...A_RESPONSE(), formId: 'form-evil', form: { id: 'form-evil' }, type: 'user-profile' },
      withKey()
    )
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })
})

describe('the document id a survey submission may name', () => {

  it('refuses a design document id, and writes nothing', async () => {
    // saveResponse writes with the admin CouchDB credential, so a caller-chosen `_design/...` id
    // replaced validators such as _design/roster-guard for the whole group.
    const res = await submit({ ...A_RESPONSE(), _id: '_design/roster-guard' }, withKey())
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  it('refuses an id that is not a plain document id', async () => {
    const res = await submit({ ...A_RESPONSE(), _id: '../_users' }, withKey())
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  it('still saves a response that carries its own ordinary id', async () => {
    const res = await submit({ ...A_RESPONSE(), _id: 'b1f0c2de-0000-4000-8000-000000000001' }, withKey())
    expect(res.status).toBe(200)
    expect(posted[0]._id).toBe('b1f0c2de-0000-4000-8000-000000000001')
  })

  // A survey respondent may only ADD a response. With the admin credential behind the write, an
  // existing id plus its _rev would replace any document in the group, the roster included.
  it('refuses an id that already exists in the group, and writes nothing', async () => {
    const res = await submit({ ...A_RESPONSE(), _id: 'response-existing' }, withKey())
    expect(res.status).toBe(409)
    expect(posted).toHaveLength(0)
  })

  it('refuses a body that carries a _rev, which only an update would need', async () => {
    const res = await submit({ ...A_RESPONSE(), _id: 'response-existing', _rev: '1-a' }, withKey())
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })
})

describe('the response must be the published form, and nothing else', () => {

  it('saves a body whose form id is the URL form (admit)', async () => {
    expect((await submit(A_RESPONSE(), withKey())).status).toBe(200)
    expect(posted).toHaveLength(1)
  })

  it('refuses a body with no form at all', async () => {
    const { form, ...noForm } = A_RESPONSE()
    expect((await submit(noForm, withKey())).status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  it('refuses a user-profile body even when user-profile is the published form', async () => {
    // Belt and braces: publishSurvey refuses user-profile, but a row written before that rule can
    // still name it, and a respondent must never create an identity document.
    surveys.push({ formId: 'user-profile', published: true, uploadKey: 'up-key', locked: false })
    const res = await request(app).post(`/onlineSurvey/saveResponse/${GROUP}/user-profile`)
      .set('formUploadToken', 'up-key').send({ _id: 'user1', form: { id: 'user-profile' }, items: [] })
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  it('will not publish user-profile as an online survey', async () => {
    const res = await request(app).post(`/onlineSurvey/publish/${GROUP}/user-profile`).send({})
    expect(res.status).toBe(400)
    expect(groupWrites).toHaveLength(0)
  })

  it('still publishes an ordinary form (admit)', async () => {
    const res = await request(app).post(`/onlineSurvey/publish/${GROUP}/form-new-survey`).send({})
    expect(res.status).toBe(200)
    expect(groupWrites).toHaveLength(1)
  })
})

describe('a locked survey needs a live survey login at save time', () => {
  beforeEach(() => { surveys[0].locked = true })
  afterEach(() => { jest.restoreAllMocks() })

  it('saves with a valid survey login and attributes it (admit)', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(res.status).toBe(200)
    expect(posted[0].userProfileId).toBe(PROFILE_ID)
  })

  it('refuses a save with the upload key but no login', async () => {
    const res = await submit(A_RESPONSE(), withKey())
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses once the access code\'s profile no longer exists', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    delete groupDocs[`${GROUP}/${PROFILE_ID}`]
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses an expired survey login', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const later = Date.now() + 25 * 60 * 60 * 1000
    jest.spyOn(Date, 'now').mockReturnValue(later)
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses a survey login from another group', async () => {
    const token = (await request(app).post(`/onlineSurvey/login/${ECLIPSE}/${SHORT_CODE}`).send({})).body.data.token
    expect(token).toBeTruthy()
    const res = await submit(A_RESPONSE(), withKey({ authorization: token }))
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })

  it('refuses an operator session token, even one that names the profile', async () => {
    const { createLoginJWT } = require('./auth-utils')
    const session = createLoginJWT({ username: 'someone', permissions: { sitewidePermissions: [], groupPermissions: [] }, userProfileId: PROFILE_ID })
    const res = await submit(A_RESPONSE(), withKey({ authorization: session }))
    expect(res.status).toBe(401)
    expect(posted).toHaveLength(0)
  })
})

describe('a survey login is not an operator session (audit run-3 #4, #2)', () => {
  const saved = process.env.T_USER1
  beforeAll(() => { process.env.T_USER1 = 'user1' })
  afterAll(() => { process.env.T_USER1 = saved })

  it('an operator session for T_USER1 is still the superuser (admit)', async () => {
    const { createLoginJWT } = require('./auth-utils')
    const session = createLoginJWT({ username: 'user1', permissions: { sitewidePermissions: [], groupPermissions: [] } })
    const res = await request(app).get('/probe/session').set('Authorization', session)
    expect(res.status).toBe(200)
    expect(res.body.isSuperAdmin).toBe(true)
  })

  it('a survey login with access code user1 is refused by every session gate', async () => {
    const login = await signIn('user1')
    expect(login.status).toBe(200)
    const res = await request(app).get('/probe/session').set('Authorization', login.body.data.token)
    expect(res.status).toBe(401)
  })

  it('a survey login is refused as a session cookie too', async () => {
    const token = (await signIn(SHORT_CODE)).body.data.token
    const res = await request(app).get('/probe/session').set('Cookie', `Authorization=${token}`)
      .set('Origin', `https://${process.env.T_HOST_NAME || 'localhost'}`)
    expect(res.status).toBe(401)
  })
})
