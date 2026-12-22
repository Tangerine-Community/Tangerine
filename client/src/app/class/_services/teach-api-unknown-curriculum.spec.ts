import { TeachApiService } from './teach-api.service'

/**
 * Companion to dashboard-unknown-curriculum.spec.ts: report builders read titles through `formTitle`,
 * which returns null for a curriculum this release does not carry, and callers skip it.
 */
describe('TeachApiService.formTitle', () => {

  /** Only `tangyFormsInfoService` is touched here, so the other six injectables stay null. */
  function serviceKnowing (titles: { [formId: string]: string }) {
    const tangyFormsInfoService: any = {
      getFormInfo: async (id: string) => titles[id] ? { id, title: titles[id] } : undefined
    }
    return new TeachApiService(null, null, null, null, tangyFormsInfoService, null, null)
  }

  it('returns the title of a form this release carries', async () => {
    const service: any = serviceKnowing({ 'form-abc': 'Grade 3 English' })
    expect(await service.formTitle('form-abc')).toBe('Grade 3 English')
  })

  it('returns null for a form this release does not carry instead of throwing', async () => {
    const service: any = serviceKnowing({ 'form-abc': 'Grade 3 English' })
    expect(await service.formTitle('form-gone')).toBe(null)
  })

  // getFormInfo can also hand back a record with no title at all; that is equally undrawable.
  it('returns null when the form info carries no title', async () => {
    const service: any = serviceKnowing({})
    service.tangyFormsInfoService = { getFormInfo: async (id: string) => ({ id }) }
    expect(await service.formTitle('form-untitled')).toBe(null)
  })

})
