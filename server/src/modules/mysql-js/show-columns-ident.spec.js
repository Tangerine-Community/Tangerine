// Audit run-3: a device-written formId becomes the MySQL table name, and getColumns concatenated it
// raw into SHOW COLUMNS. Every table-name site in both mysql modules must go through sql-ident.js.
const fs = require('fs')
const path = require('path')
const { insertDocument } = require('./index.js')

function recordingKnex () {
  const sql = []
  const inserted = []
  const knex = function (table) {
    return {
      insert (data) {
        return { onConflict () { return { merge: async () => { inserted.push({ table, data }) } } } }
      }
    }
  }
  knex.raw = async (text, bindings) => { sql.push({ text, bindings }); return [[{ Field: 'ID' }]] }
  knex.schema = { withSchema: () => ({ alterTable: async () => {} }) }
  knex._sql = sql
  knex._inserted = inserted
  return knex
}

describe('mysql-js insertDocument table name', () => {
  // The admit case: an ordinary formId still reaches SHOW COLUMNS and the upsert, as one identifier.
  it('admits a normal formId', async () => {
    const knex = recordingKnex()
    await insertDocument('group-abc', knex, 'my_form', { ID: 'a' }, 'ID')
    expect(knex._sql).toEqual([{ text: 'SHOW COLUMNS IN `my_form` FROM `groupabc`', bindings: undefined }])
    expect(knex._inserted).toEqual([{ table: 'groupabc.my_form', data: { ID: 'a' } }])
  })

  for (const evil of [
    'x FROM groupabc WHERE (SELECT SLEEP(5))',
    'x` FROM mysql.user; -- ',
    "x' OR '1'='1",
    'x;DROP TABLE y',
    'other.table'
  ]) {
    it(`refuses ${JSON.stringify(evil)} before any SQL is sent`, async () => {
      const knex = recordingKnex()
      await expect(insertDocument('group-abc', knex, evil, { ID: 'a' }, 'ID')).rejects.toThrow(/Unsafe MySQL table name/)
      expect(knex._sql).toEqual([])
      expect(knex._inserted).toEqual([])
    })
  }
})

describe('every SHOW COLUMNS / qualified-table site in the mysql modules', () => {
  const files = [
    'mysql-js/index.js',
    'mysql-js/rebuild-mysql-db.js',
    'mysql-js/rebuild-mysql-participant-table.js',
    'mysql/rebuild-mysql-db.js',
    'mysql/rebuild-mysql-participant-table.js'
  ]
  for (const file of files) {
    it(`${file} builds no table-name SQL by concatenation`, () => {
      const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
      expect(src).not.toMatch(/SHOW COLUMNS IN '\s*\+/)
      expect(src).not.toMatch(/\+\s*'\.'\s*\+\s*tableName/)
      expect(src).toMatch(/sql-ident\.js/)
    })
  }
})
