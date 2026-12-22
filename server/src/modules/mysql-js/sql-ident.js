// The one place the mysql and mysql-js modules turn a table name into SQL text. A response table is
// named after its formId, which a device writes, and identifiers cannot be bound as ? parameters.
const { escapeId } = require('mysql2')

// Exactly the characters MySQL accepts in an unquoted identifier ([0-9A-Za-z$_] plus U+0080..U+FFFF),
// i.e. every table name the old unquoted SHOW COLUMNS could already read. No dot, quote, backtick,
// space or semicolon, so a name can neither break out of its quoting nor name another schema.
const TABLE_NAME = /^[0-9A-Za-z$_\u0080-￿]{1,64}$/

function safeTableName (name) {
  if (typeof name !== 'string' || !TABLE_NAME.test(name)) {
    throw new Error(`Unsafe MySQL table name: ${JSON.stringify(name)}`)
  }
  return name
}

// `db.table` for knex, which quotes each dot-separated part itself.
function qualifiedTable (dbName, tableName) {
  return dbName + '.' + safeTableName(tableName)
}

function showColumnsSql (tableName, dbName) {
  return 'SHOW COLUMNS IN ' + escapeId(safeTableName(tableName)) + ' FROM ' + escapeId(dbName)
}

module.exports = { safeTableName, qualifiedTable, showColumnsSql }
