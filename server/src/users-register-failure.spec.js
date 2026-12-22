/**
 * registerUser: a user that was not created is not answered 200, and a failed hash
 * (`auth.hashPassword` returns undefined on a bcrypt error) is not a password-less account.
 */
const posted = []
let mockHash = async (p) => 'hashed:' + p
let mockPost = async (doc) => { posted.push(doc); return { ok: true } }

jest.mock('../src/auth.js', () => ({
  doesUserExist: jest.fn(async () => false),
  hashPassword: jest.fn((p) => mockHash(p)),
  USERS_DB: { post: jest.fn((doc) => mockPost(doc)) },
  isSuperAdmin: jest.fn(async () => false),
  findUserByUsername: jest.fn(async () => null),
  areCredentialsValid: jest.fn(async () => true)
}), { virtual: true })
jest.mock('../src/password-policy.js', () => ({ validatePassword: () => ({ ok: true }) }), { virtual: true })

const { registerUser } = require('./users.js')

function res () {
  const out = { code: 200, body: null }
  return { status (c) { out.code = c; return this }, send (b) { out.body = b; return this }, out }
}
const body = { username: 'janedoe', password: 'Tangerine#2026' }

beforeEach(() => {
  posted.length = 0
  mockHash = async (p) => 'hashed:' + p
  mockPost = async (doc) => { posted.push(doc); return { ok: true } }
})

it('ADMIT: registers a user with a hashed password', async () => {
  const r = res()
  await registerUser({ body }, r)
  expect(r.out.code).toBe(200)
  expect(posted[0].password).toBe('hashed:Tangerine#2026')
})

it('a hash that came back empty stores NO account and answers 500', async () => {
  mockHash = async () => undefined
  const r = res()
  await registerUser({ body }, r)
  expect(posted).toEqual([])
  expect(r.out.code).toBe(500)
})

it('a failed save answers 500, not 200', async () => {
  mockPost = async () => { throw Object.assign(new Error('couch unavailable'), { status: 500 }) }
  const r = res()
  await registerUser({ body }, r)
  expect(r.out.code).toBe(500)
})
