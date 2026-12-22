import { DashboardService } from './dashboard.service'

/**
 * `getCurriculaForms` caches curriculum form.html fetches so reports do not refetch the same
 * files; the cache lives in the one method, not in its many callers.
 */
describe('DashboardService.getCurriculaForms', () => {

  let urls: string[]

  /** Only `http` is touched by this method, so the other six injectables stay null. */
  function serviceOver (respond: (url: string) => Promise<string>) {
    urls = []
    const http: any = {
      get: (url: string) => ({
        toPromise: () => { urls.push(url); return respond(url) }
      })
    }
    return new DashboardService(http, null, null, null, null, null, null)
  }

  function after (ms = 0) {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  it('fetches a curriculum form once, however many times it is asked for', async () => {
    const service = serviceOver(async () => '<tangy-form id="a"></tangy-form>')
    const first = await service.getCurriculaForms('form-abc')
    const second = await service.getCurriculaForms('form-abc')
    const third = await service.getCurriculaForms('form-abc')
    expect(first).toBe('<tangy-form id="a"></tangy-form>')
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(urls).toEqual(['./assets/form-abc/form.html'])
  })

  // The report fires its reads in PARALLEL -- one per subject per class variant -- so caching the
  // resolved value alone would still let the whole first wave through. The cache holds the
  // in-flight promise, which is what collapses the waterfall.
  it('collapses concurrent reads of the same form into one request', async () => {
    const service = serviceOver(async () => { await after(5); return 'html' })
    const all = await Promise.all([
      service.getCurriculaForms('form-abc'),
      service.getCurriculaForms('form-abc'),
      service.getCurriculaForms('form-abc'),
      service.getCurriculaForms('form-abc')
    ])
    expect(all).toEqual(['html', 'html', 'html', 'html'])
    expect(urls.length).toBe(1)
  })

  it('keeps the curricula apart', async () => {
    const service = serviceOver(async (url: string) => url)
    expect(await service.getCurriculaForms('form-one')).toBe('./assets/form-one/form.html')
    expect(await service.getCurriculaForms('form-two')).toBe('./assets/form-two/form.html')
    expect(await service.getCurriculaForms('form-one')).toBe('./assets/form-one/form.html')
    expect(urls).toEqual(['./assets/form-one/form.html', './assets/form-two/form.html'])
  })

  /**
   * A cached rejection must not stick: otherwise one failed read hands the same failure back
   * for the rest of the session without retrying the network.
   */
  it('does not cache a failed fetch', async () => {
    let attempt = 0
    const service = serviceOver(async () => {
      attempt++
      if (attempt === 1) { throw new Error('offline') }
      return 'html'
    })
    let caught: any = null
    try { await service.getCurriculaForms('form-abc') } catch (e) { caught = e }
    expect(caught).toBeTruthy()
    // The rejection handler runs as a microtask, so let it land before asking again.
    await after(0)
    expect(await service.getCurriculaForms('form-abc')).toBe('html')
    expect(urls.length).toBe(2)
  })
})
