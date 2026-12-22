/**
 * create-group with a content set: the set is copied over the folder (keeping what the modules' groupNew hooks wrote),
 * module forms.json entries are added back on top, and a failure after creation removes the half group and fails the command.
 */
const fs = require('fs')
const path = require('path')
const { moduleFormEntries, keepModuleForms, rollbackGroup, GROUP_DATABASE_SUFFIXES } = require('./content-set-install.js')

describe('moduleFormEntries', () => {
  it('admit: entries the module hooks added are kept', () => {
    const created = [{ id: 'user-profile' }, { id: 'reports' }, { id: 'class-registration' }, { id: 'integration-digest' }]
    expect(moduleFormEntries(created, [{ id: 'user-profile' }]).map(f => f.id)).toEqual(['class-registration', 'integration-digest'])
  })

  it('the base entries group create writes are not modules', () => {
    expect(moduleFormEntries([{ id: 'user-profile' }, { id: 'reports' }], [])).toEqual([])
  })

  it('an entry the content set already lists is not added twice', () => {
    expect(moduleFormEntries([{ id: 'class-registration', title: 'module' }], [{ id: 'class-registration', title: 'set' }])).toEqual([])
  })
})

describe('keepModuleForms', () => {
  it('appends the module entries to the content set list through the forms-list writer', () => {
    const writes = []
    const forms = keepModuleForms('/g/client/forms.json', [{ id: 'user-profile' }, { id: 'class-registration' }], {
      read: () => [{ id: 'user-profile' }, { id: 'set-form' }],
      write: (p, list) => writes.push([p, list])
    })
    expect(forms.map(f => f.id)).toEqual(['user-profile', 'set-form', 'class-registration'])
    expect(writes).toEqual([['/g/client/forms.json', forms]])
  })

  it('writes nothing when there is nothing to add', () => {
    const writes = []
    keepModuleForms('/g/client/forms.json', [{ id: 'user-profile' }], { read: () => [{ id: 'user-profile' }], write: () => writes.push(1) })
    expect(writes).toEqual([])
  })
})

describe('rollbackGroup', () => {
  it('removes the folder, the content link, the groups doc and every group database', async () => {
    const calls = []
    await rollbackGroup('group-x', {
      rm: async (p) => calls.push(['rm', p]),
      removeGroupDoc: async (id) => calls.push(['doc', id]),
      removeDatabase: async (db) => calls.push(['db', db])
    })
    expect(calls).toContainEqual(['rm', '/tangerine/groups/group-x'])
    expect(calls).toContainEqual(['rm', '/tangerine/client/content/groups/group-x'])
    expect(calls).toContainEqual(['doc', 'group-x'])
    for (const suffix of GROUP_DATABASE_SUFFIXES) expect(calls).toContainEqual(['db', `group-x${suffix}`])
  })

  it('one step failing does not stop the others', async () => {
    const calls = []
    await rollbackGroup('group-x', {
      rm: async () => { throw new Error('busy') },
      removeGroupDoc: async (id) => calls.push(['doc', id]),
      removeDatabase: async (db) => calls.push(['db', db])
    })
    expect(calls).toContainEqual(['doc', 'group-x'])
    expect(calls.filter(c => c[0] === 'db').length).toBe(GROUP_DATABASE_SUFFIXES.length)
  })

  it('refuses anything that is not a group id', async () => {
    await expect(rollbackGroup('../etc', { rm: async () => {}, removeGroupDoc: async () => {}, removeDatabase: async () => {} })).rejects.toThrow()
  })
})

describe('bin.js wiring', () => {
  const source = fs.readFileSync(path.join(__dirname, 'bin.js'), 'utf8')

  it('never deletes the folder group create built', () => {
    expect(source).not.toMatch(/rm -r \$\{groupPath\}/)
  })

  it('an undetectable content set fails instead of continuing', () => {
    expect(source).toMatch(/throw new Error\('Could not detect valid content set'\)/)
  })

  it('keeps the module forms and rolls back on failure', () => {
    expect(source).toMatch(/keepModuleForms\(/)
    expect(source).toMatch(/catch \(e\)[\s\S]*rollbackGroup\(/)
  })
})
