/**
 * The username-clash panel on the registration wizard: the "if this was you, sign in" offer must never show for a personal-code registration
 * (a clash there means somebody else holds the name and sign-in would adopt their account); "take another name" stays.
 * A static test (Karma cannot read source text) pinning the *ngIf guard.
 */
const fs = require('fs')
const path = require('path')

const TEMPLATE = path.join(__dirname, '..', '..', '..', 'client', 'src', 'app', 'core', 'auth',
  'self-registration', 'self-registration.component.html')

const template = () => fs.readFileSync(TEMPLATE, 'utf8')

/** The <p> element in the clash panel holding the "This was me" sign-in link, or '' when there is none. */
function paragraphWithSignInLink (html) {
  return html.split('<p').find(chunk => chunk.includes('routerLink="/account-signin"') && chunk.includes('This was me')) || ''
}

describe('the username-clash panel', () => {

  // ADMIT FIRST. The guard test below would pass just as well against a template that no longer
  // offers to sign in at all -- and a manual registration genuinely needs that offer, because no
  // code has spoken there and the clash really may be her own earlier account.
  it('still offers "this was me, sign in" for a manual registration', () => {
    expect(paragraphWithSignInLink(template())).toBeTruthy()
  })

  it('does not offer it in claim mode', () => {
    expect(paragraphWithSignInLink(template())).toContain('!claimMode')
  })

  it('still shows the panel itself in claim mode, so she can take another name', () => {
    // The box is gated on the clash alone. Hiding it in claim mode would leave NEXT disabled with
    // nothing on screen explaining why.
    const box = template().split('\n').find(line => line.includes('class="collision-box"')) || ''
    expect(box).toContain('usernameTakenOnServer')
    expect(box).not.toContain('claimMode')
  })
})
