import { DashboardService } from './dashboard.service'

/** A curriculum whose form is missing from forms.json is skipped; the rest of the class still opens. */
describe('DashboardService.populateCurrentCurriculums', () => {

  /** Only `tangyFormsInfoService` is touched here, so the other six injectables stay null. */
  function serviceKnowing (titles: { [formId: string]: string }) {
    const tangyFormsInfoService: any = {
      getFormInfo: async (id: string) => titles[id] ? { id, title: titles[id] } : undefined
    }
    return new DashboardService(null, null, tangyFormsInfoService, null, null, null, null)
  }

  function classWith (...formIds: string[]) {
    return {
      items: [{
        inputs: [{
          name: 'curriculum',
          value: formIds.map(name => ({ name, value: 'on' }))
        }]
      }]
    }
  }

  it('labels the curricula the release knows', async () => {
    const service = serviceKnowing({ 'form-abc': 'Grade 3 English' })
    const curricula = await service.populateCurrentCurriculums(classWith('form-abc'))
    expect(curricula.length).toBe(1)
    expect(curricula[0].label).toBe('Grade 3 English')
    expect(curricula[0].labelSafe).toBe('Grade3English')
  })

  it('skips a curriculum whose form is not in this release instead of throwing', async () => {
    const service = serviceKnowing({ 'form-abc': 'Grade 3 English' })
    const curricula = await service.populateCurrentCurriculums(classWith('form-gone', 'form-abc'))
    expect(curricula.length).toBe(1)
    expect(curricula[0].name).toBe('form-abc')
  })

  // The crash was every class, not one: a class whose ONLY subject is missing must still open,
  // with an empty subject list, rather than take the screen down.
  it('returns an empty list when none of the curricula resolve', async () => {
    const service = serviceKnowing({})
    const curricula = await service.populateCurrentCurriculums(classWith('form-gone'))
    expect(curricula).toEqual([])
  })

})
