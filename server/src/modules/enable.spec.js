/**
 * The pure per-group enable decision: alreadyEnabled (no-op), restartRequired (`nest` modules cannot be
 * hot-added), missingProvides (a `uses` API needs an enabled `provides` module; fail closed).
 */

const { planEnable } = require('./enable.js')

const rosterCore = { id: 'roster', type: 'system', runtime: 'nest', provides: ['roster'] }
const rosterImport = { id: 'roster-import', type: 'extension', runtime: 'hooks', uses: ['roster'] }
const csv = { id: 'csv', type: 'system', runtime: 'hooks', provides: [] }

describe('planEnable -- the per-group enable decision', () => {

  it('a hooks module with no prereqs can enable without a restart', () => {
    const plan = planEnable(csv, { enabledManifests: [] })
    expect(plan.canEnable).toBe(true)
    expect(plan.restartRequired).toBe(false)
    expect(plan.missingProvides).toEqual([])
    expect(plan.alreadyEnabled).toBe(false)
  })

  it('a nest module reports restartRequired', () => {
    expect(planEnable(rosterCore, { enabledManifests: [] }).restartRequired).toBe(true)
  })

  it('an extension cannot enable while the API it uses is unprovided', () => {
    const plan = planEnable(rosterImport, { enabledManifests: [csv] })
    expect(plan.canEnable).toBe(false)
    expect(plan.missingProvides).toEqual(['roster'])
  })

  it('the same extension enables once its provider is enabled', () => {
    const plan = planEnable(rosterImport, { enabledManifests: [rosterCore] })
    expect(plan.canEnable).toBe(true)
    expect(plan.missingProvides).toEqual([])
  })

  it('enabling an already-enabled module is a no-op (idempotent)', () => {
    const plan = planEnable(rosterCore, { enabledManifests: [rosterCore] })
    expect(plan.alreadyEnabled).toBe(true)
    expect(plan.canEnable).toBe(true)
  })
})

describe('roster manifest -- routes are mounted at boot', () => {
  const roster = require('./roster/manifest.json')

  it('enabling roster for a group needs no server restart', () => {
    expect(planEnable(roster, { enabledManifests: [] }).restartRequired).toBe(false)
  })

  it('the roster Needs text does not ask for a restart', () => {
    expect(roster.needs).not.toMatch(/restart/i)
  })
})
