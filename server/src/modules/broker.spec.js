/**
 * The capability broker's pure decision layer: fail-closed, a module may reach only its group's own databases
 * and the ops it declared (never `_users`, another group, or an ungranted op). The live proxy is not tested here.
 */

const { authorizeCapability } = require('./broker.js')

// A grant handed to roster-import when enabled for group-sunrise: read+write its own group DBs only.
const grant = {
  moduleId: 'roster-import',
  groupId: 'group-sunrise',
  capabilities: [
    { db: 'group-sunrise', ops: ['read', 'write'] },
    { db: 'group-sunrise-reporting', ops: ['read'] }
  ]
}

describe('authorizeCapability -- least-privilege, fail-closed', () => {

  it('allows a granted op on a granted db', () => {
    expect(authorizeCapability(grant, { db: 'group-sunrise', op: 'write' })).toBe(true)
    expect(authorizeCapability(grant, { db: 'group-sunrise-reporting', op: 'read' })).toBe(true)
  })

  it('denies an op not granted on that db (read-only reporting)', () => {
    expect(authorizeCapability(grant, { db: 'group-sunrise-reporting', op: 'write' })).toBe(false)
  })

  it('denies another group entirely (no cross-group reach)', () => {
    expect(authorizeCapability(grant, { db: 'group-harbour', op: 'read' })).toBe(false)
  })

  it('denies the system databases', () => {
    expect(authorizeCapability(grant, { db: '_users', op: 'read' })).toBe(false)
    expect(authorizeCapability(grant, { db: '_replicator', op: 'read' })).toBe(false)
  })

  it('denies when the grant is missing or empty (fail closed)', () => {
    expect(authorizeCapability(null, { db: 'group-sunrise', op: 'read' })).toBe(false)
    expect(authorizeCapability({ capabilities: [] }, { db: 'group-sunrise', op: 'read' })).toBe(false)
  })

  it('denies a malformed request', () => {
    expect(authorizeCapability(grant, {})).toBe(false)
    expect(authorizeCapability(grant, { db: 'group-sunrise' })).toBe(false)
  })
})
