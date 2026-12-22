/**
 * `direction: 'down'` is no longer an option the editor offers, but must still work as a stored value (pull-capable in `resolvePullScope`).
 * Both halves are asserted separately: the reader still honours it, the writer no longer offers it.
 */
const fs = require('fs')
const path = require('path')
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')

const ME = 'profile-me'
const SCHOOL = { level: 'School', value: 'school-1' }

const scopeOf = (direction) => resolvePullScope({
  userProfileId: ME,
  getTrustDoc: async () => ({
    _id: 'user-trust:' + ME,
    syncTrustState: 'trusted',
    syncScope: [{ path: [SCHOOL], direction }]
  }),
  getProfile: async () => ({ _id: ME })
})

const editorTemplate = () => fs.readFileSync(path.join(__dirname,
  '../../../editor/src/app/groups/group-user-sync-scope/group-user-sync-scope.component.html'), 'utf8')

describe('a stored `down` entry keeps working after the option was removed', () => {
  describe('the reader still honours it', () => {
    it('treats `down` as pull-capable, exactly as before', async () => {
      const scope = await scopeOf('down')
      expect(scope.pullOwnRecordsOnly).toBe(false)
      expect(scope.deviceSyncLocations).toHaveLength(1)
      expect(scope.deviceSyncLocations[0].value.slice(-1).pop()).toEqual(SCHOOL)
    })

    it('gives `down` and `both` the same resolved pull scope, which is why the option was redundant', async () => {
      const down = await scopeOf('down')
      const both = await scopeOf('both')
      expect(down.deviceSyncLocations).toEqual(both.deviceSyncLocations)
      expect(down.pullOwnRecordsOnly).toBe(both.pullOwnRecordsOnly)
    })

    // The refuse case, so this is not just "everything is pull-capable".
    it('still refuses `up`, which is the one direction that genuinely does not pull', async () => {
      const scope = await scopeOf('up')
      expect(scope.pullOwnRecordsOnly).toBe(true)
      expect(scope.deviceSyncLocations).toHaveLength(0)
    })
  })

  describe('the writer no longer offers it', () => {
    it('does not offer `down` when adding a new entry', () => {
      const html = editorTemplate()
      const picker = html.slice(html.indexOf('[(ngModel)]="draftDirection"'))
      const block = picker.slice(0, picker.indexOf('</mat-select>'))
      expect(block).toContain('value="up"')
      expect(block).toContain('value="both"')
      expect(block).not.toContain('value="down"')
    })

    it('offers `down` on an existing row ONLY when that row already holds it', () => {
      const html = editorTemplate()
      expect(html).toContain('<mat-option value="down" *ngIf="entry.direction === \'down\'"')
    })

    it('no longer promises a read-only manager case the product does not have', () => {
      expect(editorTemplate()).not.toContain('read-only manager case')
    })
  })
})
