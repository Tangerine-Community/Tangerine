/**
 * Each rule below has one door. A runtime file outside the door's allowlist that touches the
 * guarded name fails here. Comments are ignored; spec, test and built `ui/` files are skipped.
 */
const fs = require('fs')
const path = require('path')

const REPO = path.join(__dirname, '..', '..', '..')
const ROOTS = ['server/src', 'shared']

function runtimeFiles (dir, out = []) {
  for (const name of fs.readdirSync(path.join(REPO, dir))) {
    const rel = `${dir}/${name}`
    if (name === 'node_modules' || name === 'ui' || name.startsWith('.')) continue
    if (fs.statSync(path.join(REPO, rel)).isDirectory()) runtimeFiles(rel, out)
    else if (/\.(js|ts)$/.test(name) && !/\.(spec|integration|test)\./.test(name)) out.push(rel)
  }
  return out
}

const FILES = ROOTS.flatMap(r => runtimeFiles(r))
const code = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/**
 * @param {RegExp} pattern code that only the door may contain
 * @param {string[]} allowed repo-relative files that are the door
 * @returns {string[]} files outside `allowed` that match
 */
const outsideDoor = (pattern, allowed) => FILES.filter(f => !allowed.includes(f) && pattern.test(code(f)))

describe('single doors', () => {
  it('finds the runtime files', () => {
    expect(FILES).toContain('server/src/routes/device-credential-issue-doc-readers.js')
    expect(FILES).toContain('shared/sync/resolve-pull-scope.js')
  })

  it('syncTrustState is touched only by the trust reader, its writers and the profile stamp guard', () => {
    expect(outsideDoor(/syncTrustState/, [
      'server/src/routes/device-credential-issue-doc-readers.js',
      'server/src/routes/device-credential-issue.js',
      'server/src/routes/upload-author-gate.js',
      'server/src/modules/roster/services/teachers.js',
      'server/src/security/validate-doc-update.js',
      'server/src/scripts/prove-teacher-import.js',
      'shared/sync/resolve-pull-scope.js'
    ])).toEqual([])
  })

  it('syncTrustState is assigned only by applyTrustState and the profile stamp guard', () => {
    expect(outsideDoor(/\.syncTrustState\s*=(?!=)|\[\s*['"]syncTrustState['"]\s*\]\s*=(?!=)/, [
      'server/src/routes/device-credential-issue-doc-readers.js',
      'server/src/routes/upload-author-gate.js',
      'server/src/scripts/prove-teacher-import.js'
    ])).toEqual([])
  })

  it('jsonwebtoken is used only by the session and device credential modules', () => {
    expect(outsideDoor(/require\(\s*['"]jsonwebtoken['"]\s*\)|from\s+['"]jsonwebtoken['"]/, [
      'server/src/auth-utils.js',
      'server/src/device-credential.js'
    ])).toEqual([])
  })

  it('membership claims are read only by isGroupMember and the session middleware', () => {
    expect(outsideDoor(/user\s*\)?\s*\.\s*(memberships|groupPermissions)\b|permissions\s*:\s*\{[^}]*groupPermissions\s*[=,}]/, [
      'server/src/middleware/permitted.js',
      'server/src/middleware/is-authenticated.js',
      'server/src/middleware/allow-if-user1.js',
      'server/src/auth.js',
      'server/src/auth-utils.js'
    ])).toEqual([])
  })

  it('a body group is read only through groupIdOf', () => {
    expect(outsideDoor(/req\.body\.group\b|req\.body\[\s*['"]group['"]\s*\]|\{[^}\n]*\bgroup\b[^}\n]*\}\s*=\s*req\.body/, [
      'server/src/middleware/permitted.js'
    ])).toEqual([])
  })
})
