const { sanitizeNewUsername, validateNewUsername, usernameProblemMessage, USERNAME_PATTERN, USERNAME_RECIPE, USERNAME_PROBLEM } = require('./username-policy.js')
const teacherIdentity = require('./modules/roster/services/teacher-identity.js')

/**
 * The character rule for a NEW username: letters, digits, dot, underscore and hyphen, 3 to 64 characters, starting with a letter or
 * digit; a space becomes an underscore. Creation only, never called on a sign-in path (existing names must keep working).
 */

describe('sanitizeNewUsername — what a typed name becomes', () => {

  it('turns a space into an underscore rather than refusing it', () => {
    expect(sanitizeNewUsername('jane doe')).toBe('jane_doe')
  })

  it('collapses a run of whitespace into ONE underscore', () => {
    expect(sanitizeNewUsername('jane   doe')).toBe('jane_doe')
    expect(sanitizeNewUsername('jane\tdoe')).toBe('jane_doe')
  })

  it('trims the ends instead of turning them into underscores', () => {
    expect(sanitizeNewUsername('  jane doe  ')).toBe('jane_doe')
  })

  it('lower-cases, because that is the form the account store holds', () => {
    expect(sanitizeNewUsername('Jane Doe')).toBe('jane_doe')
  })

  it('changes nothing else, so an invalid character survives to be reported', () => {
    expect(sanitizeNewUsername('jane@doe')).toBe('jane@doe')
  })

  it('is safe on nothing at all', () => {
    expect(sanitizeNewUsername(undefined)).toBe('')
    expect(sanitizeNewUsername(null)).toBe('')
    expect(sanitizeNewUsername('   ')).toBe('')
  })
})

describe('validateNewUsername — what is admitted', () => {

  // THE ADMIT CASE FIRST. A rule that refuses everything passes every refusal test ever written.
  it.each([
    ['janedoe'],
    ['jane.doe'],
    ['jane_doe'],
    ['jane-doe'],
    ['qwerty12'],
    ['25552938'],
    ['jane.doe_01'],
    ['abc']
  ])('admits %s', (username) => {
    const result = validateNewUsername(username)
    expect(result.ok).toBe(true)
    expect(result.username).toBe(username)
  })

  it('admits a name typed with a space, and hands back the underscored form to store', () => {
    const result = validateNewUsername('jane doe')
    expect(result.ok).toBe(true)
    expect(result.username).toBe('jane_doe')
  })

  it('admits a name typed with capitals, and hands back the stored form', () => {
    expect(validateNewUsername('Qwerty12')).toEqual({ ok: true, username: 'qwerty12' })
  })

  it('admits the shape the tablet suggests after a username clash', () => {
    // The self-registration wizard offers `name_01`, `name_02` … when the server says a name is
    // taken. Every suggestion it can produce has to pass this rule, or the clash prompt would offer
    // the user a name the server then refuses.
    expect(validateNewUsername('janedoe_01').ok).toBe(true)
    expect(validateNewUsername('jane_doe_02').ok).toBe(true)
  })

  it('admits the shape the roster import derives from a full name', () => {
    expect(validateNewUsername('jose.pena').ok).toBe(true)
  })
})

describe('validateNewUsername — what is refused', () => {

  it.each([
    ['jane@doe.com'],
    ['jane!'],
    ['jane/doe'],
    ['jane\\doe'],
    ['../etc'],
    ['jane:doe'],
    ['jane"doe'],
    ['José'],
    ['<script>'],
    ['jane%20doe'],
    ['*']
  ])('refuses %s', (username) => {
    const result = validateNewUsername(username)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('username_invalid')
  })

  it('refuses an empty name with its own reason, not the character one', () => {
    for (const empty of ['', '   ', undefined, null]) {
      const result = validateNewUsername(empty)
      expect(result.ok).toBe(false)
      expect(result.reason).toBe('username_required')
    }
  })

  it('refuses a name too short to be told to somebody out loud', () => {
    expect(validateNewUsername('ab').reason).toBe('username_invalid')
  })

  it('refuses a name longer than the store should hold', () => {
    expect(validateNewUsername('a'.repeat(65)).reason).toBe('username_invalid')
    expect(validateNewUsername('a'.repeat(64)).ok).toBe(true)
  })

  it('refuses a name that starts with a separator, which reads as a typo every time', () => {
    expect(validateNewUsername('.jane').reason).toBe('username_invalid')
    expect(validateNewUsername('_jane').reason).toBe('username_invalid')
    expect(validateNewUsername('-jane').reason).toBe('username_invalid')
  })

  it('refuses a name that is only separators — there is no person in it', () => {
    expect(validateNewUsername('...').reason).toBe('username_invalid')
    expect(validateNewUsername('___').reason).toBe('username_invalid')
  })
})

describe('the pattern itself', () => {

  it('is anchored at both ends, so a valid fragment cannot smuggle the rest in', () => {
    expect(USERNAME_PATTERN.test('jane\ndoe')).toBe(false)
    expect(USERNAME_PATTERN.test('jane doe')).toBe(false)
  })

  it('carries no global flag, which would make repeated tests alternate', () => {
    expect(USERNAME_PATTERN.global).toBe(false)
    expect(USERNAME_PATTERN.test('janedoe')).toBe(true)
    expect(USERNAME_PATTERN.test('janedoe')).toBe(true)
  })

  it('is the SAME object the roster import enforces, not a second copy of the same idea', () => {
    // Two patterns for one concept is how the password policy drifted (finding 59). The roster
    // module re-exports this one; if somebody re-declares its own, this fails.
    expect(teacherIdentity.USERNAME_PATTERN).toBe(USERNAME_PATTERN)
  })
})
describe('validateNewUsername - WHY it refused (finding 85)', () => {

  // THE ADMIT CASE FIRST. A verdict that always carries a complaint passes every test below.
  it.each([['janedoe'], ['jane.doe'], ['jane doe'], ['a'.repeat(64)]])(
    'says nothing at all about %s, because nothing is wrong with it', (username) => {
      const result = validateNewUsername(username)
      expect(result.ok).toBe(true)
      expect(usernameProblemMessage(result)).toBe('')
    })

  // (b) One generic sentence for six different mistakes is what finding 85 is about: a teacher who
  // typed an apostrophe was told the recipe and left to work out which of her characters broke it.
  it.each([
    ['jane@doe.com', '@'],
    ['jane/doe', '/'],
    ["o'brien", "'"],
    ['<script>', '<'],
    ['Jos\u00e9', '\u00e9'],
    ['jane%20doe', '%'],
    ['jane doe!', '!']
  ])('names the character that refused %s', (username, offender) => {
    const result = validateNewUsername(username)
    expect(result.ok).toBe(false)
    expect(usernameProblemMessage(result)).toContain(offender)
  })

  it('names the FIRST offending character rather than listing every one', () => {
    // A person fixes one character and tries again. A list reads as six separate problems.
    const message = usernameProblemMessage(validateNewUsername('jane@doe#co'))
    expect(message).toContain('@')
    expect(message).not.toContain('#')
  })

  it('blames the length, not a character, when every character is legal', () => {
    // The recipe already says "3-64", so `toContain('3')` would pass against the generic message
    // this finding is about. Assert the phrase only the specific sentence carries.
    const tooShort = usernameProblemMessage(validateNewUsername('ab'))
    expect(tooShort).toContain('at least 3')
    expect(tooShort).not.toContain('cannot contain')
    const tooLong = usernameProblemMessage(validateNewUsername('a'.repeat(65)))
    expect(tooLong).toContain('longer than 64')
    expect(tooLong).not.toContain('cannot contain')
  })

  // The sharp one. A dot IS a legal character; it is only illegal FIRST. A message that reads the
  // rule off the character set would tell her a dot cannot be used and then admit `jane.doe`.
  it.each([['.jane'], ['_jane'], ['-jane'], ['...']])(
    'blames the first position, not the dot, for %s', (username) => {
      // Not `toContain('start')` -- the recipe says "starting with a letter or digit", so the
      // generic message would pass that and the test would prove nothing.
      const message = usernameProblemMessage(validateNewUsername(username))
      expect(message).toContain('has to start')
      expect(message).not.toContain('cannot contain')
    })

  it('gives an empty name its own sentence, not the character one', () => {
    for (const empty of ['', '   ', undefined, null]) {
      const message = usernameProblemMessage(validateNewUsername(empty))
      expect(message).toContain('Enter a username')
      expect(message).not.toContain('cannot contain')
    }
  })

  it('still carries the whole rule, so the screen never shows a complaint without the remedy', () => {
    for (const bad of ['jane@doe', 'ab', '.jane', '']) {
      expect(usernameProblemMessage(validateNewUsername(bad))).toContain(USERNAME_RECIPE)
    }
  })

  // (c) The recipe said "letters" while refusing an accented one. In a Swahili deployment that
  // reads as a bug in the software rather than a rule about the name.
  it('claims only the letters it actually admits', () => {
    expect(USERNAME_RECIPE).toContain('a-z')
    expect(validateNewUsername('rehem\u00e1').ok).toBe(false)
  })
  // The sentence is the translation key: `t()` is an exact-string lookup, so look up each message whole and append the offending character outside it.
  it('looks up each whole sentence, never a fragment of one', () => {
    const seen = []
    const say = (text) => { seen.push(text); return '<' + text + '>' }
    const rendered = usernameProblemMessage(validateNewUsername('jane@doe'), say)
    expect(seen).toEqual([USERNAME_PROBLEM.character, USERNAME_RECIPE])
    expect(rendered).toBe('<' + USERNAME_PROBLEM.character + '> "@". <' + USERNAME_RECIPE + '>')
  })

  it('translates a cause that carries no character the same way', () => {
    const say = (text) => text === USERNAME_PROBLEM.tooShort ? 'Ni fupi mno.' : 'RECIPE'
    expect(usernameProblemMessage(validateNewUsername('ab'), say)).toBe('Ni fupi mno. RECIPE')
  })

  it('answers in English when there is no translator, which is what the server does', () => {
    expect(usernameProblemMessage(validateNewUsername('jane@doe'))).toBe(
      'A username cannot contain the character "@". ' + USERNAME_RECIPE)
  })
})
