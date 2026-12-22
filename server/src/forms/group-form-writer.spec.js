const wc = require('../modules/form-sharing/lib/write-copy')
const writer = require('./group-form-writer')

describe('group form writer', () => {
  it('pickId keeps a free id and suffixes a taken one', () => {
    expect(writer.pickId('market', new Set())).toBe('market')
    expect(writer.pickId('market', new Set(['market']), () => 'abc123')).toBe('market-abc123')
  })

  it('setRootId rewrites the root id and leaves the rest', () => {
    const out = writer.setRootId('<tangy-form id="a"><tangy-form-item id="i"></tangy-form-item></tangy-form>', 'b')
    expect(out).toContain('<tangy-form id="b"')
    expect(out).toContain('id="i"')
  })

  it('Form Library re-exports the same queue, ids and writer', () => {
    expect(wc.serialised).toBe(writer.serialised)
    expect(wc.takenIds).toBe(writer.takenIds)
    expect(wc.writeCopy).toBe(writer.writeCopy)
    expect(require('../modules/form-sharing/lib/plan-copy').CopyError).toBe(writer.CopyError)
  })

  it('the element registry lives in forms/ and the old path re-exports it', () => {
    expect(require('./elements').isRegisteredElement).toBe(require('../modules/form-sharing/lib/elements').isRegisteredElement)
    expect(require('./elements').isRegisteredElement('tangy-input')).toBe(true)
  })

  it('refuseWhileEditing names the other editors and admits the caller alone', () => {
    const presence = require('../routes/editor-presence.js')
    const spy = jest.spyOn(presence, 'viewGroup')
    spy.mockReturnValue([{ user: 'me' }])
    expect(() => writer.refuseWhileEditing('g', 'me')).not.toThrow()
    spy.mockReturnValue([{ user: 'me' }, { user: 'ann' }])
    expect(() => writer.refuseWhileEditing('g', 'me')).toThrow(/ann has this group open/)
    try { writer.refuseWhileEditing('g', 'me') } catch (e) { expect(e.code).toBe('LOCKED') }
    spy.mockRestore()
  })
})
