import { HistoricalReleasesPwaLiveComponent } from './historical-releases-pwa-live/historical-releases-pwa-live.component'
import { HistoricalReleasesPwaTestComponent } from './historical-releases-pwa-test/historical-releases-pwa-test.component'
import { HistoricalReleasesApkLiveComponent } from './historical-releases-apk-live/historical-releases-apk-live.component'
import { HistoricalReleasesApkTestComponent } from './historical-releases-apk-test/historical-releases-apk-test.component'

/**
 * The four release-history screens read releases via the can_access_releases-gated GET /nest/group/releases/:groupId;
 * the general group read no longer carries buildIds, so a screen using it would render an empty table.
 */
const GROUP = 'group-sunrise'
const RELEASES = [
  { build: 'PWA', releaseType: 'prod', date: 1000, buildId: 'p-old' },
  { build: 'PWA', releaseType: 'prod', date: 3000, buildId: 'p-new' },
  { build: 'PWA', releaseType: 'qa', date: 2000, buildId: 'p-qa' },
  { build: 'APK', releaseType: 'prod', date: 4000, buildId: 'a-prod' },
  { build: 'APK', releaseType: 'qa', date: 5000, buildId: 'a-qa' },
]

function make (Screen: any, getReleases: (groupId: string) => Promise<any[]>) {
  const calls: string[] = []
  const groupsService: any = {
    getReleases: async (groupId: string) => { calls.push(`releases:${groupId}`); return getReleases(groupId) },
    getGroupInfo: async (groupId: string) => { calls.push(`read:${groupId}`); return { _id: groupId } },
  }
  const route: any = { snapshot: { paramMap: { get: () => GROUP } } }
  const component = new Screen(groupsService, route, <any>{ nativeWindow: window })
  return { component, calls }
}

const SCREENS: Array<[string, any, string[]]> = [
  ['PWA live', HistoricalReleasesPwaLiveComponent, ['p-new', 'p-old']],
  ['PWA test', HistoricalReleasesPwaTestComponent, ['p-qa']],
  ['APK live', HistoricalReleasesApkLiveComponent, ['a-prod']],
  ['APK test', HistoricalReleasesApkTestComponent, ['a-qa']],
]

for (const [name, Screen, expected] of SCREENS) {
  describe(`Release history — ${name}`, () => {
    it('reads the gated release-history route for this group, not the general group read', async () => {
      const { component, calls } = make(Screen, async () => RELEASES)
      await component.ngOnInit()
      expect(calls).toEqual([`releases:${GROUP}`])
    })

    it('ADMIT: lists only its own build and channel, newest first', async () => {
      const { component } = make(Screen, async () => RELEASES)
      await component.ngOnInit()
      expect(component.groupsData.data.map((r: any) => r.buildId)).toEqual(expected)
    })

    it('a refused read (403) does not render anyone else\'s data -- the screen stops', async () => {
      const { component } = make(Screen, async () => { throw { status: 403 } })
      await expectAsync(component.ngOnInit()).toBeRejected()
      expect(component.groupsData).toBeUndefined()
    })
  })
}
