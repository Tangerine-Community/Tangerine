// The worker must reach CouchDB under whatever name start.sh gave that container (T_COUCHDB_CONTAINER_NAME,
// e.g. "<T_CONTAINER_NAME>-couchdb" on a hub), always aliased "couchdb" so the configured URLs keep working.
const fs = require('fs')
const path = require('path')

describe('start-container.sh', () => {
  const script = fs.readFileSync(path.join(__dirname, 'start-container.sh'), 'utf8')

  it('links the CouchDB container named by T_COUCHDB_CONTAINER_NAME, aliased couchdb', () => {
    expect(script).toMatch(/--link "\$\{T_COUCHDB_CONTAINER_NAME:-couchdb\}:couchdb"/)
    expect(script).not.toMatch(/--link couchdb:couchdb/)
  })
})
