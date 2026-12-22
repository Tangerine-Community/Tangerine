/**
 * The character rule for a new username, one copy shared by the client wizard and the server (`server/src/username-policy.js` re-exports it).
 * Creation only: never on a sign-in path, where `normalizeUsername` (trim + lowercase) stays the only step.
 * A space becomes an underscore when typed; the roster CSV import does not soften and refuses the row.
 */

/**
 * Letters, digits and the three separators; must start with a letter or digit; 3 to 64 characters.
 * Applied to the NORMALIZED (lower-cased) name, which is what actually gets stored.
 * Anchored, and no global flag — a stateful regex alternates between calls.
 */
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/

/**
 * The rule in words, so every screen and API error says the same thing. It says `a-z`, not `letters`, because accented letters are refused.
 */
const USERNAME_RECIPE = 'Use 3-64 characters: letters a-z, digits, dot, dash or underscore, ' +
  'starting with a letter or digit. Spaces become underscores.'

/**
 * Why a name was refused. Each is a translation key: whole fixed sentences, never concatenated (`t()` is an
 * exact-string lookup); the offending character is appended outside the translated text.
 */
const USERNAME_PROBLEM = {
  required: 'Enter a username.',
  // No full stop: the composer appends ` "x".` after the translated sentence.
  character: 'A username cannot contain the character',
  tooShort: 'A username needs at least 3 characters.',
  tooLong: 'A username cannot be longer than 64 characters.',
  start: 'A username has to start with a letter or a digit.'
}

/** Anything the pattern will not admit. Applied to the SANITIZED name, so it is already lower-case. */
const USERNAME_STRAY_CHARACTER = /[^a-z0-9._-]/

/**
 * Which of the four things is wrong with a sanitized name the pattern refused.
 * The character test runs first and the first-position test is the fallthrough (a dot is legal but not first).
 *
 * @param {string} sanitized
 * @returns {{problem: string, offender?: string}}
 */
function describeUsernameProblem (sanitized) {
  const stray = sanitized.match(USERNAME_STRAY_CHARACTER)
  if (stray) { return { problem: USERNAME_PROBLEM.character, offender: stray[0] } }
  if (sanitized.length < 3) { return { problem: USERNAME_PROBLEM.tooShort } }
  if (sanitized.length > 64) { return { problem: USERNAME_PROBLEM.tooLong } }
  return { problem: USERNAME_PROBLEM.start }
}

/**
 * The refusal as one line of text: what is wrong, then the rule.
 *
 * @param {object} verdict a `validateNewUsername` verdict
 * @param {function} [translate] a translator taking one whole sentence; identity when absent, which
 *   is what the server uses -- it has no language table and answers in English.
 * @returns {string} empty for a verdict that was admitted
 */
function usernameProblemMessage (verdict, translate) {
  const say = typeof translate === 'function' ? translate : (text) => text
  if (!verdict || verdict.ok || !verdict.problem) { return '' }
  const cause = verdict.offender
    ? say(verdict.problem) + ' "' + verdict.offender + '".'
    : say(verdict.problem)
  return cause + ' ' + say(USERNAME_RECIPE)
}

/**
 * What a typed name becomes before it is judged: trimmed, inner whitespace runs to one underscore, lower-cased.
 * Nothing else is touched, so an invalid character is reported rather than deleted.
 *
 * @param {*} username
 * @returns {string}
 */
function sanitizeNewUsername (username) {
  return String(username === undefined || username === null ? '' : username)
    .trim()
    .replace(/\s+/g, '_')
    .toLowerCase()
}

/**
 * @param {*} username
 * @returns {{ok: true, username: string} | {ok: false, reason: string, problem: string, offender?: string}}
 *   `reason` is `username_required` or `username_invalid`; render `problem` / `offender` with `usernameProblemMessage`.
 */
function validateNewUsername (username) {
  const sanitized = sanitizeNewUsername(username)
  if (sanitized.length === 0) {
    return { ok: false, reason: 'username_required', problem: USERNAME_PROBLEM.required }
  }
  if (!USERNAME_PATTERN.test(sanitized)) {
    return Object.assign({ ok: false, reason: 'username_invalid' }, describeUsernameProblem(sanitized))
  }
  return { ok: true, username: sanitized }
}

module.exports = {
  USERNAME_PATTERN,
  USERNAME_RECIPE,
  USERNAME_PROBLEM,
  sanitizeNewUsername,
  validateNewUsername,
  usernameProblemMessage
}
