const { moduleStatus, enableRefusal, siteWideRefusal } = require('./module-status.js')
const { readManifest } = require('./manifest.js')

const csv = { id: 'csv', kind: 'system' }
const mysqlJs = { id: 'mysql-js', kind: 'system' }
const integration = { id: 'integration', kind: 'system', switch: 'T_INTEGRATION_CONTAINER', perGroup: true }
const xlsform = { id: 'xlsform' }

describe('moduleStatus', () => {
  it('a system module in T_MODULES is on and not per group', () => {
    expect(moduleStatus(csv, { enabledModules: ['csv'], env: {} })).toEqual({ kind: 'system', on: true, perGroup: false })
  })

  it('a system module missing from T_MODULES is off', () => {
    expect(moduleStatus(mysqlJs, { enabledModules: ['csv'], env: {} }).on).toBe(false)
  })

  it('integration follows its switch, not T_MODULES', () => {
    expect(moduleStatus(integration, { enabledModules: ['integration'], env: {} })).toEqual({ kind: 'system', on: false, perGroup: true })
    expect(moduleStatus(integration, { enabledModules: [], env: { T_INTEGRATION_CONTAINER: 'true' } }).on).toBe(true)
  })

  it('a manifest without kind is a group module', () => {
    expect(moduleStatus(xlsform, { enabledModules: [], env: {} }).kind).toBe('group')
  })
})

describe('enableRefusal', () => {
  const ctx = (env = {}) => ({ enabledModules: ['csv'], env })

  it('refuses a system module that is not per group', () => {
    expect(enableRefusal(csv, ctx())).toEqual({ status: 409, code: 'SYSTEM_MODULE' })
  })

  it('refuses integration while its switch is off', () => {
    expect(enableRefusal(integration, ctx())).toEqual({ status: 409, code: 'NEEDS_SERVER_SETUP' })
  })

  it('admits integration once its switch is on', () => {
    expect(enableRefusal(integration, ctx({ T_INTEGRATION_CONTAINER: 'true' }))).toBeNull()
  })

  it('admits a group module', () => {
    expect(enableRefusal(xlsform, ctx())).toBeNull()
  })
})

describe('siteWideRefusal', () => {
  it('refuses every system module, per-group ones included', () => {
    expect(siteWideRefusal(integration)).toEqual({ status: 409, code: 'SYSTEM_MODULE' })
    expect(siteWideRefusal(csv)).toEqual({ status: 409, code: 'SYSTEM_MODULE' })
  })

  it('admits a group module', () => {
    expect(siteWideRefusal(xlsform)).toBeNull()
  })
})

describe('manifests on disk', () => {
  const ids = ['csv', 'mysql-js', 'integration', 'xlsform', 'roster', 'form-sharing']

  it.each(ids)('%s carries name, description, needs, where and help', (id) => {
    const m = readManifest(id)
    for (const field of ['name', 'description', 'needs', 'where', 'help']) {
      expect(typeof m[field]).toBe('string')
      expect(m[field].trim()).not.toBe('')
    }
  })

  it.each(ids)('%s has no docs path; links go through help ids', (id) => {
    expect(readManifest(id)).not.toHaveProperty('docs')
  })

  it('csv, mysql-js and integration are system modules; the rest are not', () => {
    for (const id of ['csv', 'mysql-js', 'integration']) expect(readManifest(id).kind).toBe('system')
    for (const id of ['xlsform', 'roster', 'form-sharing']) expect(readManifest(id).kind).toBeUndefined()
  })
})

