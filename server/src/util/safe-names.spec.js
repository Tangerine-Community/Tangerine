/**
 * safe-names: allow-list validators between user-supplied text and a shell, a filesystem path or a SQL identifier.
 * The rule is allow-list, never escape-list (escaping cannot enumerate every shell metacharacter).
 */
const {
  isSafeGroupId,
  assertSafeGroupId,
  safeUploadFilename,
  isSafeSqlIdentifier,
  assertSafeSqlIdentifier
} = require('./safe-names.js')

describe('isSafeGroupId', () => {
  it('accepts the group ids Tangerine actually creates', () => {
    expect(isSafeGroupId('group-6559da27-09d9-483a-8181-ce0f5cf0c419')).toBe(true)
    expect(isSafeGroupId('group-demo')).toBe(true)
    expect(isSafeGroupId('group_A2')).toBe(true)
  })

  it('refuses path traversal', () => {
    expect(isSafeGroupId('../../etc')).toBe(false)
    expect(isSafeGroupId('group-a/../../root')).toBe(false)
    expect(isSafeGroupId('..')).toBe(false)
    expect(isSafeGroupId('.')).toBe(false)
  })

  it('refuses separators, so a value can never widen the path it sits in', () => {
    expect(isSafeGroupId('group-a/media')).toBe(false)
    expect(isSafeGroupId('group-a\\media')).toBe(false)
    expect(isSafeGroupId('/absolute')).toBe(false)
  })

  it('refuses shell metacharacters', () => {
    expect(isSafeGroupId('g; rm -rf /')).toBe(false)
    expect(isSafeGroupId('g && curl evil.example')).toBe(false)
    expect(isSafeGroupId('g$(id)')).toBe(false)
    expect(isSafeGroupId('g`id`')).toBe(false)
    expect(isSafeGroupId('g|tee /tmp/x')).toBe(false)
    expect(isSafeGroupId('g\nid')).toBe(false)
  })

  // A group id becomes a CouchDB database name (`new DB(groupId)`), and every database whose name
  // starts with `_` is a CouchDB system database. GET /api/_users/roster/status answered 200 on the
  // rig on 2026-11-02, so a superuser roster write could land in `_users`.
  it('refuses a leading underscore, so a group can never name a CouchDB system database', () => {
    expect(isSafeGroupId('_users')).toBe(false)
    expect(isSafeGroupId('_replicator')).toBe(false)
    expect(isSafeGroupId('_global_changes')).toBe(false)
    expect(isSafeGroupId('group-a3a2a054-ff74-4d4c-83c4-11f5d09be847')).toBe(true)
  })

  // Every group has companion databases named `<groupId>-<suffix>`. A route that takes the group
  // from the URL and opens `new DB(groupId)` would open the companion itself, so on the rig on
  // 2026-11-02 GET /api/<group>-accounts/roster/status answered 200 as superuser.
  it('refuses a companion database name, so a group can never name another group\'s database', () => {
    const group = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'
    for (const suffix of [
      '-reporting', '-reporting-sanitized', '-devices', '-accounts', '-log', '-conflict-revs',
      '-csv-templates', '-integration', '-logstash', '-mysql', '-mysql-sanitized',
      '-synapse', '-synapse-sanitized', '-rshiny', '-rshiny-sanitized', '-sanitized'
    ]) {
      expect([suffix, isSafeGroupId(`${group}${suffix}`)]).toEqual([suffix, false])
    }
    expect(isSafeGroupId(group)).toBe(true)
    expect(isSafeGroupId('group-demo')).toBe(true)
    expect(isSafeGroupId('group-log-review')).toBe(true)
  })

  // The site databases sit beside the group databases and pass the character rule. On the rig on
  // 2026-11-12 the upload token read a whole `users` doc (password hash included) through
  // GET /api/users/<id>, and POST /api/users/upload wrote into `users`. Audit run-3 #19.
  it('refuses the site database names, so a group route can never open users, groups, app or csv_datasets', () => {
    for (const name of ['users', 'groups', 'app', 'csv_datasets']) {
      expect([name, isSafeGroupId(name)]).toEqual([name, false])
    }
    expect(isSafeGroupId('group-a3a2a054-ff74-4d4c-83c4-11f5d09be847')).toBe(true)
    expect(isSafeGroupId('group-users')).toBe(true)
    expect(isSafeGroupId('users-group')).toBe(true)
  })

  it('refuses empty, non-string and over-long values', () => {
    expect(isSafeGroupId('')).toBe(false)
    expect(isSafeGroupId(undefined)).toBe(false)
    expect(isSafeGroupId(null)).toBe(false)
    expect(isSafeGroupId(['group-a'])).toBe(false)
    expect(isSafeGroupId('g'.repeat(200))).toBe(false)
  })

  it('assertSafeGroupId throws on a rejected value and returns the value on a good one', () => {
    expect(() => assertSafeGroupId('../etc')).toThrow(/group/i)
    expect(assertSafeGroupId('group-demo')).toBe('group-demo')
  })
})

describe('safeUploadFilename', () => {
  it('keeps an ordinary filename intact', () => {
    expect(safeUploadFilename('photo.jpg')).toBe('photo.jpg')
    expect(safeUploadFilename('My Recording 2.m4a')).toBe('My Recording 2.m4a')
    expect(safeUploadFilename('form-abc_123.html')).toBe('form-abc_123.html')
  })

  it('strips any directory component, so an upload cannot choose where it lands', () => {
    expect(safeUploadFilename('../../../tangerine/server/src/express-app.js')).toBe('express-app.js')
    expect(safeUploadFilename('/etc/passwd')).toBe('passwd')
    expect(safeUploadFilename('..\\..\\windows\\system32\\evil.dll')).toBe('evil.dll')
  })

  it('removes shell metacharacters instead of escaping them', () => {
    const out = safeUploadFilename('x; touch /tmp/pwned.txt')
    expect(out).not.toMatch(/[;&|`$()<>\n\r]/)
    expect(safeUploadFilename('a`id`.png')).not.toMatch(/[`]/)
    expect(safeUploadFilename('a$(id).png')).not.toMatch(/[$()]/)
    expect(safeUploadFilename('a\nb.png')).not.toMatch(/[\n]/)
  })

  it('never returns a dotfile, an empty name, or a traversal token', () => {
    expect(safeUploadFilename('.htaccess')).not.toMatch(/^\./)
    expect(safeUploadFilename('..')).not.toBe('..')
    expect(safeUploadFilename('...')).not.toMatch(/^\.+$/)
    expect(safeUploadFilename('')).toBeTruthy()
    expect(safeUploadFilename(';;;;')).toBeTruthy()
    expect(safeUploadFilename(undefined)).toBeTruthy()
  })

  it('caps the length so a name cannot blow the path limit', () => {
    expect(safeUploadFilename('a'.repeat(600) + '.jpg').length).toBeLessThanOrEqual(128)
  })

  it('is idempotent — sanitising a sanitised name changes nothing', () => {
    const once = safeUploadFilename('x; rm -rf / .jpg')
    expect(safeUploadFilename(once)).toBe(once)
  })
})

describe('isSafeSqlIdentifier', () => {
  it('accepts the reporting database names the platform generates', () => {
    expect(isSafeSqlIdentifier('group_6559da27_09d9_483a')).toBe(true)
    expect(isSafeSqlIdentifier('tangerine_demo')).toBe(true)
  })

  it('refuses statement breakouts', () => {
    expect(isSafeSqlIdentifier('db; DROP DATABASE other')).toBe(false)
    expect(isSafeSqlIdentifier('db`; DROP DATABASE other; --')).toBe(false)
    expect(isSafeSqlIdentifier("db' OR '1'='1")).toBe(false)
    expect(isSafeSqlIdentifier('db-with-dash')).toBe(false)
    expect(isSafeSqlIdentifier('')).toBe(false)
  })

  it('assertSafeSqlIdentifier throws rather than returning a dangerous name', () => {
    expect(() => assertSafeSqlIdentifier('x; DROP DATABASE y')).toThrow(/identifier/i)
    expect(assertSafeSqlIdentifier('tangerine_demo')).toBe('tangerine_demo')
  })
})

describe('containedPath / groupClientPath — a request-supplied path that must stay inside a directory', () => {
  const { containedPath, groupClientPath } = require('./safe-names.js')

  /**
   * A path built from request input must stay inside the directory the server chose; the rule lives once here, next to the group-id allow-list.
   * The group id matters as much as the file path: `app.param` only covers declared route segments, not body or query values.
   */

  describe('containedPath', () => {
    const BASE = '/tangerine/groups/group-a/client'

    it('returns the joined path for an ordinary relative file', () => {
      expect(containedPath(BASE, 'form-1/form.html')).toBe('/tangerine/groups/group-a/client/form-1/form.html')
    })

    it('accepts the `./` prefix the editor actually sends', () => {
      expect(containedPath(BASE, './form-1/form.html')).toBe('/tangerine/groups/group-a/client/form-1/form.html')
    })

    it('normalises an interior `.` without complaint', () => {
      expect(containedPath(BASE, 'a/./b.json')).toBe('/tangerine/groups/group-a/client/a/b.json')
    })

    it('refuses climbing out with `..`', () => {
      expect(() => containedPath(BASE, '../../../etc/crontab')).toThrow(/outside/i)
    })

    it('refuses a `..` that only climbs into a SIBLING — the prefix trap', () => {
      // `/…/client/../client-evil/x` resolves to `/…/client-evil/x`, which starts with the base as a
      // STRING and is not inside it. A `startsWith(base)` check without the separator passes this.
      expect(() => containedPath(BASE, '../client-evil/x')).toThrow(/outside/i)
    })

    it('refuses an absolute path, which ignores the base entirely', () => {
      expect(() => containedPath(BASE, '/etc/crontab')).toThrow(/outside/i)
    })

    it('refuses a path that lands exactly ON the base, which would target the directory itself', () => {
      expect(() => containedPath(BASE, '.')).toThrow(/outside/i)
      expect(() => containedPath(BASE, 'a/..')).toThrow(/outside/i)
    })

    it('refuses a NUL byte, which truncates the name inside the filesystem call', () => {
      expect(() => containedPath(BASE, 'form.html\u0000.txt')).toThrow(/invalid/i)
    })

    it('refuses a missing or non-string path rather than coercing it', () => {
      expect(() => containedPath(BASE, undefined)).toThrow(/invalid/i)
      expect(() => containedPath(BASE, ['a'])).toThrow(/invalid/i)
      expect(() => containedPath(BASE, '')).toThrow(/invalid/i)
    })

    it('is POSIX regardless of the host, because the destination is the Linux container', () => {
      // A backslash is a legal filename character on Linux, so this is ONE oddly-named file inside
      // the group, not a traversal. Resolving with the host's rules would answer differently on a
      // Windows dev machine than in production, and the production answer is the only one that counts.
      expect(containedPath(BASE, 'weird\name.json')).toBe('/tangerine/groups/group-a/client/weird\name.json')
    })
  })

  describe('groupClientPath', () => {
    it('builds the group client path for a valid pair', () => {
      expect(groupClientPath('group-a', './forms.json')).toBe('/tangerine/groups/group-a/client/forms.json')
    })

    it('refuses a group id that would widen the path', () => {
      expect(() => groupClientPath('../../etc', 'x')).toThrow(/group id/i)
      expect(() => groupClientPath('group-a/../group-b', 'x')).toThrow(/group id/i)
    })

    it('refuses a missing group id', () => {
      expect(() => groupClientPath(undefined, 'x')).toThrow(/group id/i)
    })

    it('refuses the file path for the same reasons as containedPath', () => {
      expect(() => groupClientPath('group-a', '../../../etc/crontab')).toThrow(/outside/i)
    })
  })
})

describe('isSafeCallerDocId', () => {
  const { isSafeCallerDocId } = require('./safe-names.js')
  // Teach ids carry a timezone offset; `+` has no meaning in a URL path, so it cannot climb.
  it.each(['attendance-class-1-2026-11-12T08:00:00.000+03:00', 'user-profile-abc', 'b1f0c2de-0000-4000-8000-000000000001'])('admits %j', (id) => {
    expect(isSafeCallerDocId(id)).toBe(true)
  })
  it.each(['../zz', 'a/b', 'zz..x', '_design/x', '', 'a b', undefined])('refuses %j', (id) => {
    expect(isSafeCallerDocId(id)).toBe(false)
  })
})
