/**
 * The Teachers tab's Profile column, tested against the real `teachers-tab.js` read as text.
 * A dry run returns no id for a profile that Apply has not created yet.
 */
const fs = require('fs')
const path = require('path')

const raw = fs.readFileSync(path.join(__dirname, 'teachers-tab.js'), 'utf8').replace(/\r\n/g, '\n')

function method (name) {
  const m = raw.match(new RegExp(`\\n  ${name} \\((\\w+)\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`))
  if (!m) throw new Error(`teachers-tab.js no longer has ${name}(arg) as this harness expects`)
  // eslint-disable-next-line no-new-func
  return new Function(m[1], m[2])
}

describe('teachers-tab Profile column', () => {
  const profileText = method('profileText')

  it('shows New for a profile the preview has not created yet', () => {
    expect(profileText({ profileId: null, action: 'created' })).toBe('New')
  })

  it('shows the stored id of a profile that exists (admit case)', () => {
    expect(profileText({ profileId: 'profile-1', action: 'exists' })).toBe('profile-1')
  })

  it('renders the Profile column through profileText', () => {
    expect(raw).toContain('${this.profileText(account)}')
  })
})
