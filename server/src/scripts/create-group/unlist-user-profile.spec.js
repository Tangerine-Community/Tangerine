/**
 * `user-profile` is always `listed: false` (platform plumbing opened by its own route; registration does not read the flag).
 * Pinned in all three places that hand a group its forms.json: `group.service.ts`, `create-group/bin.js` (re-asserts after copying) and the content sets.
 */
const fs = require('fs')
const path = require('path')
const { unlistUserProfile } = require('./unlist-user-profile.js')

const REPO = path.join(__dirname, '..', '..', '..', '..')
const CONTENT_SETS = path.join(REPO, 'content-sets')

describe('unlistUserProfile', () => {
  test('sets listed: false on user-profile and touches nothing else', () => {
    const forms = [
      { id: 'user-profile', title: 'User Profile', src: './assets/user-profile/form.html' },
      { id: 'observation', title: 'Observation' },
      { id: 'reports', listed: true }
    ]
    expect(unlistUserProfile(forms)).toBe(true)
    expect(forms).toEqual([
      { id: 'user-profile', title: 'User Profile', src: './assets/user-profile/form.html', listed: false },
      { id: 'observation', title: 'Observation' },
      { id: 'reports', listed: true }
    ])
  })

  test('overrides an explicit listed: true', () => {
    const forms = [{ id: 'user-profile', listed: true }]
    unlistUserProfile(forms)
    expect(forms[0].listed).toBe(false)
  })

  test('reports no change when already unlisted or absent, so the file is not rewritten', () => {
    expect(unlistUserProfile([{ id: 'user-profile', listed: false }])).toBe(false)
    expect(unlistUserProfile([{ id: 'observation' }])).toBe(false)
  })
})

describe('create-group/bin.js re-asserts the flag after copying a content set', () => {
  test('bin.js calls unlistUserProfileIn on the new group\'s forms.json', () => {
    const source = fs.readFileSync(path.join(__dirname, 'bin.js'), 'utf8')
    expect(source).toMatch(/require\('\.\/unlist-user-profile(\.js)?'\)/)
    expect(source).toMatch(/unlistUserProfileIn\(`\$\{groupPath\}\/client\/forms\.json`\)/)
  })
})

describe('the no-content-set path writes user-profile unlisted', () => {
  test('group.service.ts builds the entry with listed: false', () => {
    const source = fs.readFileSync(path.join(REPO, 'server', 'src', 'shared', 'services', 'group', 'group.service.ts'), 'utf8')
    expect(source).toMatch(/id:\s*'user-profile'[\s\S]{0,200}?listed:\s*false/)
  })
})

describe('every content set ships user-profile unlisted', () => {
  const sets = fs.readdirSync(CONTENT_SETS)
    .map(name => path.join(CONTENT_SETS, name, 'client', 'forms.json'))
    .filter(file => fs.existsSync(file))

  test('the default content set is checked', () => {
    expect(sets).toContain(path.join(CONTENT_SETS, 'default', 'client', 'forms.json'))
  })

  test.each(sets.map(file => [path.relative(REPO, file), file]))('%s', (_, file) => {
    const forms = JSON.parse(fs.readFileSync(file, 'utf8'))
    const profile = forms.find(form => form.id === 'user-profile')
    if (profile) expect(profile.listed).toBe(false)
  })
})
