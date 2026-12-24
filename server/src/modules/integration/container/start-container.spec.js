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

describe('start.sh', () => {
  const startSh = fs.readFileSync(path.join(__dirname, '../../../../../start.sh'), 'utf8')

  it('starts the worker once, after the CouchDB and Tangerine containers', () => {
    const calls = startSh.split('./server/src/modules/integration/container/start-container.sh').length - 1
    const worker = startSh.indexOf('./server/src/modules/integration/container/start-container.sh')
    const couchdb = startSh.indexOf('eval "$CMD"')
    const tangerine = startSh.indexOf('eval ${CMD}')
    expect(calls).toBe(1)
    expect(couchdb).toBeGreaterThan(-1)
    expect(tangerine).toBeGreaterThan(couchdb)
    expect(worker).toBeGreaterThan(tangerine)
  })
})
