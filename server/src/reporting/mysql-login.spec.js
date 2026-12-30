/**
 * mysql2 3.26.0 and later refuse a full caching_sha2_password login without TLS unless the connection
 * allows it. mysql-setup.sh creates such a user, so every connection must set allowPublicKeyRetrieval.
 */
const fs = require('fs')
const path = require('path')
const MYSQL2 = path.dirname(require.resolve('mysql2'))
const ConnectionConfig = require(path.join(MYSQL2, 'lib/connection_config.js'))
const cachingSha2 = require(path.join(MYSQL2, 'lib/auth_plugins/caching_sha2_password.js'))

const SRC = path.join(__dirname, '..')
const FULL_LOGIN = Buffer.from([4])
const ASK_FOR_KEY = Buffer.from([2])

const files = fs.readdirSync(SRC, { recursive: true })
  .filter(name => name.endsWith('.js') && !name.endsWith('.spec.js') && !/node_modules/.test(name))
  .map(name => ({ name: name.replace(/\\/g, '/'), text: fs.readFileSync(path.join(SRC, name), 'utf8') }))
  .filter(({ text }) => /client:\s*['"]mysql2['"]/.test(text))

/** @param {object} options connection options @returns the login's reply when the server wants a full login */
function fullLogin (options) {
  const config = new ConnectionConfig({ host: 'mysql', port: 3306, user: 'admin', password: 'p', ...options })
  const login = cachingSha2()({ connection: { config } })
  login(Buffer.alloc(20, 1))
  return login(FULL_LOGIN)
}

it('finds the files that connect to MySQL', () => {
  expect(files.map(f => f.name)).toEqual(expect.arrayContaining(['modules/mysql-js/index.js', 'mysql-api/mysql-knex.js']))
})

it.each(files.map(f => [f.name, f.text]))('%s allows the login on every connection', (name, text) => {
  const connections = text.split(/client:\s*['"]mysql2['"]/).slice(1).map(part => part.slice(0, part.indexOf('}\n') + 1))
  connections.forEach(c => expect(c).toMatch(/allowPublicKeyRetrieval: true/))
})

it('the installed mysql2 completes a full login with the option, and refuses without it', () => {
  expect(fullLogin({ allowPublicKeyRetrieval: true })).toEqual(ASK_FOR_KEY)
  expect(() => fullLogin({})).toThrow(expect.objectContaining({ code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' }))
})
