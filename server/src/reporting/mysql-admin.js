/**
 * The two administrative MySQL statements the reporting cache needs: the identifier is allow-listed, the
 * command runs via execFile with an argument array, and the password travels in MYSQL_PWD, never argv.
 */
const util = require('util')
const execFile = util.promisify(require('child_process').execFile)
const { assertSafeSqlIdentifier } = require('../util/safe-names.js')

function mysqlEnv () {
  const env = { ...process.env }
  if (process.env.T_MYSQL_PASSWORD) { env.MYSQL_PWD = process.env.T_MYSQL_PASSWORD }
  return env
}

async function runStatement (statement, host) {
  return execFile(
    'mysql',
    ['-u', process.env.T_MYSQL_USER, '-h', host || 'mysql', '-e', statement],
    { env: mysqlEnv() }
  )
}

async function dropDatabase (dbName, host) {
  assertSafeSqlIdentifier(dbName)
  return runStatement(`DROP DATABASE ${dbName};`, host)
}

async function createDatabase (dbName, host) {
  assertSafeSqlIdentifier(dbName)
  return runStatement(`CREATE DATABASE ${dbName};`, host)
}

module.exports = { dropDatabase, createDatabase }
