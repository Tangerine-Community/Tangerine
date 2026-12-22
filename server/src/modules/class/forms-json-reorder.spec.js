/**
 * Reordering forms in the editor must not drop settings from forms.json: the order is applied to
 * entries re-read from forms.json, and every key of every entry is kept.
 */
const { orderFreshForms } = require('../../../../editor/src/app/groups/group-forms/order-forms.ts')

const fresh = [
  { id: 'a', title: 'A', src: './assets/a/form.html', repeatable: true, maxRepeats: 2 },
  { id: 'b', title: 'B', src: './assets/b/form.html', customSyncSettings: { push: true } },
  { id: 'c', title: 'C', src: './assets/c/form.html', archived: true },
]

describe('orderFreshForms', () => {
  it('returns the fresh entries in the dragged order', () => {
    expect(orderFreshForms(fresh, ['c', 'a', 'b']).map(f => f.id)).toEqual(['c', 'a', 'b'])
  })

  it('keeps every key of every entry, including ones the listing never had', () => {
    const out = orderFreshForms(fresh, ['b', 'a', 'c'])
    expect(out).toEqual([fresh[1], fresh[0], fresh[2]])
  })

  it('refuses (null) when a form was added or removed since the listing loaded', () => {
    expect(orderFreshForms(fresh, ['a', 'b'])).toBeNull()
    expect(orderFreshForms(fresh, ['a', 'b', 'c', 'd'])).toBeNull()
    expect(orderFreshForms(fresh, ['a', 'b', 'x'])).toBeNull()
  })

  it('refuses a duplicated id rather than writing a form twice', () => {
    expect(orderFreshForms(fresh, ['a', 'a', 'b'])).toBeNull()
  })
})
