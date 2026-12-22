const { behaviorPercentage } = require('../../../../client/src/app/class/_services/scoring-triplet.ts')

const item = (inputs) => ({ id: 'form-internal-behaviour', inputs })

describe('behaviorPercentage: the behaviour score is the form score normalised to 100', () => {
  it('takes a custom score that already returns 0-100 as the percentage', () => {
    expect(behaviorPercentage(item([
      { name: 'form-internal-behaviour_score', value: 80 },
      { name: 'form-internal-behaviour_score_denominator', value: 100 },
      { name: 'form-internal-behaviour_score_percent', value: 80 }
    ]))).toBe(80)
  })

  it('takes default scoring 6 of 12 as 50, not 6 out of 36', () => {
    expect(behaviorPercentage(item([
      { name: 'form-internal-behaviour_score', value: 6 },
      { name: 'form-internal-behaviour_score_denominator', value: 12 },
      { name: 'form-internal-behaviour_score_percent', value: 50 }
    ]))).toBe(50)
  })

  it('rounds to a whole percent', () => {
    expect(behaviorPercentage(item([
      { name: 'form-internal-behaviour_score', value: 2 },
      { name: 'form-internal-behaviour_score_denominator', value: 3 }
    ]))).toBe(67)
  })

  it('is what the class form writes to the behaviour register', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname,
      '../../../../client/src/app/class/class-form/class-form.component.ts'), 'utf8')
    expect(src).toMatch(/\['internalPercentage'\] = behaviorPercentage\(state\.items\[0\]\)/)
    expect(src).not.toMatch(/\/ 36\)/)
  })

  it('returns null when the form has no scoring section', () => {
    expect(behaviorPercentage(item([{ name: 'q1', value: '2' }]))).toBeNull()
  })
})
