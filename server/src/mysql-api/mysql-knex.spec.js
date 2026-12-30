/**
 * The MySQL connection over the real wire protocol: the installed mysql2 and knex against a small
 * in-process MySQL server. `queries` holds the SQL text as the server received it.
 */
const mysql2 = require('mysql2')
const api = require('./mysql-knex.js')

let server
let port
let queries
let sockets

beforeAll(async () => {
  sockets = []
  server = mysql2.createServer()
  server.on('connection', conn => {
    sockets.push(conn)
    conn.on('error', () => {})
    conn.serverHandshake({ protocolVersion: 10, serverVersion: '8.0.0', connectionId: 1, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff ^ 0x800 })
    conn.on('query', sql => {
      conn.sequenceId = 1
      queries.push(sql)
      const name = /solution/.test(sql) ? 'solution' : 'ID'
      conn.writeTextResult([{ [name]: name === 'ID' ? 'a' : 2 }], [{ catalog: 'def', schema: '', table: '', orgTable: '', name, orgName: name, characterSet: 33, columnLength: 50, columnType: name === 'ID' ? 253 : 3, flags: 0, decimals: 0 }])
      conn.sequenceId = 0
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server._server.address().port
})

afterAll(async () => {
  sockets.forEach(c => c.stream.destroy())
  await new Promise(resolve => server.close(resolve))
})

beforeEach(async () => {
  queries = []
  await api.initializeConnection('groupabc', { host: '127.0.0.1', port, user: 'u', password: 'p' })
})
afterEach(() => api.closeConnection())

it('connects and reads a number back', async () => {
  expect(await api.testMySQLConnection()).toBe(true)
})

it('reports false when nothing answers', async () => {
  await api.closeConnection()
  await api.initializeConnection('groupabc', { host: '127.0.0.1', port: 1, user: 'u', password: 'p' })
  expect(await api.testMySQLConnection()).toBe(false)
})

it('quotes the table name and returns the rows', async () => {
  const [rows] = await api.getTableData('groupabc', 'my_form', ['ID'])
  expect(queries.find(q => /my_form/.test(q))).toMatch(/^SELECT ID FROM `groupabc`\.`my_form`/)
  expect(rows.map(r => r.ID)).toEqual(['a'])
})
