/**
 * Editor print stimuli screen: every grid in the form prints its options, in rows of `columns`.
 *
 * The screen checked for the tag `TANGY-UNTIMED`, but the element is `tangy-untimed-grid`, so an
 * untimed grid printed as an empty page (seen on the rig 2026-11-12, form "Awali Silabi").
 */
import { markGridItems } from '../../editor/src/app/groups/print-stimuli-screen/stimuli-grids'

const options = (n) => Array.from({ length: n }, (_, i) => ({ label: `s${i + 1}`, value: `${i + 1}` }))
const metaWith = (input) => ({ items: [{ inputs: [{ tagName: 'TANGY-BOX', name: 'intro', value: '' }, input] }] })

describe('print stimuli screen grids', () => {
  it('prints an untimed grid in rows of its columns', () => {
    const grid = markGridItems(metaWith({ tagName: 'TANGY-UNTIMED-GRID', name: 'syl', columns: 4, value: options(9) })).items[0].inputs[1]
    expect(grid.gridItem).toBe(true)
    expect(grid.gridParts.map(row => row.map(o => o.label))).toEqual([['s1', 's2', 's3', 's4'], ['s5', 's6', 's7', 's8'], ['s9']])
  })

  it('prints a timed grid', () => {
    const grid = markGridItems(metaWith({ tagName: 'TANGY-TIMED', name: 'letters', columns: 2, value: options(4) })).items[0].inputs[1]
    expect(grid.gridParts.length).toBe(2)
  })

  it('leaves other inputs alone', () => {
    const box = markGridItems(metaWith({ tagName: 'TANGY-TIMED', name: 'x', columns: 1, value: options(1) })).items[0].inputs[0]
    expect(box.gridItem).toBeUndefined()
  })
})
