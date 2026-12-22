/**
 * GET /users/userExists/:username answered HTTP 200 `{statusCode:500, data:true}` when the users
 * database could not be read, and the editor read `data` -- so an outage showed as "Username
 * Unavailable". The check now answers 503, the status every route uses for "try again later".
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('./auth.js', () => ({
  doesUserExist: jest.fn(),
  hashPassword: jest.fn(),
  USERS_DB: { put: jest.fn() },
  isSuperAdmin: jest.fn(),
  findUserByUsername: jest.fn(),
  areCredentialsValid: jest.fn()
}))

const request = require('supertest')
const express = require('express')
const auth = require('./auth.js')
const { checkIfUserExistByUsername } = require('./users.js')

const app = express()
app.get('/users/userExists/:username', checkIfUserExistByUsername)
const ask = (name) => request(app).get(`/users/userExists/${name}`)

test('the users database cannot be read: 503, not a 200 that says the name is taken', async () => {
  auth.doesUserExist.mockRejectedValue(new Error('down'))
  const res = await ask('jane_doe')
  expect(res.status).toBe(503)
  expect(res.body.data).toBeUndefined()
})

test('ADMIT: a free username answers 200 data:false', async () => {
  auth.doesUserExist.mockResolvedValue(false)
  const res = await ask('jane_doe')
  expect(res.status).toBe(200)
  expect(res.body).toEqual({ statusCode: 200, data: false })
})

test('ADMIT: a taken username answers 200 data:true', async () => {
  auth.doesUserExist.mockResolvedValue(true)
  const res = await ask('jane_doe')
  expect(res.status).toBe(200)
  expect(res.body).toEqual({ statusCode: 409, data: true })
})
