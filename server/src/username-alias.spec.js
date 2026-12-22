/**
 * `suggestAlias`: the free username offered when the typed one is taken. The suffix is random in 10-99
 * and the root never stacks (`name_47`, not `name_01_47`). The helper lives in `shared/identity/`.
 */
const { suggestAlias } = require('../../shared/identity/username-alias.js')

const free = async () => false
// A deterministic rng: always the first slot of whatever is left.
const first = () => 0

describe('suggestAlias', () => {
  it('ADMIT: offers root_NN with NN in 10-99', async () => {
    for (let i = 0; i < 50; i++) {
      const name = await suggestAlias('zzc121', free)
      expect(name).toMatch(/^zzc121_[1-9][0-9]$/)
    }
  })

  it('is random: two tablets that lost the same name are not offered the same alias every time', async () => {
    const seen = new Set()
    for (let i = 0; i < 30; i++) { seen.add(await suggestAlias('zzc121', free)) }
    expect(seen.size).toBeGreaterThan(5)
  })

  it('skips every name the probe reports taken', async () => {
    const taken = new Set()
    for (let n = 10; n <= 98; n++) { taken.add(`zzc121_${n}`) }
    const name = await suggestAlias('zzc121', async c => taken.has(c))
    expect(name).toBe('zzc121_99')
  })

  it('lower-cases the root through the username rule, as the server folds case', async () => {
    expect(await suggestAlias('ZZC121', free, first)).toMatch(/^zzc121_\d\d$/)
  })

  it('falls back to a neutral root when the base cannot be made a legal username', async () => {
    expect(await suggestAlias('@@@', free, first)).toMatch(/^user_\d\d$/)
  })

  it('keeps root plus suffix within the 64-character limit', async () => {
    const name = await suggestAlias('a'.repeat(64), free, first)
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/^a+_\d\d$/)
  })

  it('tries three-digit suffixes once all 90 two-digit ones are taken', async () => {
    const name = await suggestAlias('zzc121', async c => /_\d\d$/.test(c))
    expect(name).toMatch(/^zzc121_[1-9]\d\d$/)
  })

  it('answers empty, never a taken name, when nothing it tries is free', async () => {
    expect(await suggestAlias('zzc121', async () => true)).toBe('')
  })
})
