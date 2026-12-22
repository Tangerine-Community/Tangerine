/**
 * Request data and group/database identifiers must never be concatenated into a string a shell parses
 * (use `execFile` with an argument array, an fs call, or an allow-listed identifier).
 * Scans the source rather than exercising routes, so it fails in any file that reintroduces the pattern.
 */
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..')

// TypeScript counts: the NestJS half (controllers, `group.service.ts`) is TypeScript and shells out heavily.
function sourceFilesUnder (dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') { continue }
      out.push(...sourceFilesUnder(full))
    } else if (/\.(js|ts)$/.test(entry.name) && !/\.spec\.(js|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

// Source with line comments removed, so a commented-out example never fails the build.
function liveSource (file) {
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map(l => l.replace(/(^|\s)\/\/.*/, '$1'))
    .join(String.fromCharCode(10))
}

// Source with both comment kinds removed, so documentation of a replaced exec() call is not read as code.
function codeOnly (file) {
  return liveSource(file).replace(/\/\*[\s\S]*?\*\//g, ' ')
}

// A call to child_process' exec, as opposed to `someRegex.exec(...)`, which is unrelated and common.
const SHELL_EXEC = /(^|[^.\w])exec(Sync)?\s*\(/m
const usesShellExec = (file) => {
  const src = codeOnly(file)
  return /require\(['"]child_process['"]\)/.test(src) && SHELL_EXEC.test(src)
}

const files = sourceFilesUnder(SRC)
const rel = f => path.relative(SRC, f).split('\\').join('/')

describe('shell command construction', () => {
  it('scans a real set of files (a zero-file glob would pass vacuously)', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it('scans the TypeScript half too, which is where the group service lives', () => {
    expect(files.map(rel)).toContain('shared/services/group/group.service.ts')
  })

  it('never interpolates request data into a shell command', () => {
    // exec/execSync taking a template literal that mentions req.params, req.body, req.query or a
    // filename from an upload.
    const pattern = /\bexec(Sync)?\s*\(\s*`[^`]*\$\{[^}]*\b(req\.(params|body|query)|originalname)\b/
    const offenders = files.filter(f => pattern.test(liveSource(f))).map(rel)
    expect(offenders).toEqual([])
  })

  // Request-facing files (incl. the NestJS `core/` and `shared/services/`) may not use `exec` at all;
  // `dat-output` keeps one server-owned pipeline with nothing from a request in it.
  const REQUEST_FACING = f => /^(routes|modules|reporting|core|shared\/services)\//.test(rel(f)) || rel(f) === 'releases.js'
  // `app.service.ts` runs once at boot from environment variables and is not request-facing.
  const SHELL_EXEMPT = ['modules/dat-output/index.js']

  it('no request-facing file launches a command through a shell at all', () => {
    // The rule above only sees `req.body` inside the template literal; a command assigned to a local slips through.
    const offenders = files
      .filter(REQUEST_FACING)
      .filter(f => !SHELL_EXEMPT.includes(rel(f)))
      .filter(usesShellExec)
      .map(rel)
    expect(offenders).toEqual([])
  })

  // Deliberately not a rule: no template literal in any exec (operator-run `scripts/` and `upgrade/` are exempt).
  it('does not reach for sanitize-filename as if it were a shell guard', () => {
    // `;`, `&&`, backticks and `$( )` are legal in a filename, so sanitize-filename removes none of them.
    const offenders = files
      .filter(f => !SHELL_EXEMPT.includes(rel(f)))
      .filter(f => /require\(['"]sanitize-filename['"]\)/.test(liveSource(f)))
      .filter(usesShellExec)
      .map(rel)
    expect(offenders).toEqual([])
  })

  it('never builds DROP/CREATE DATABASE by string concatenation without an identifier check', () => {
    const dangerous = /(DROP|CREATE)\s+DATABASE\s+(\$\{|'\s*\+|"\s*\+)/
    const offenders = files
      .filter(f => !f.endsWith(path.join('util', 'safe-names.js')))
      .filter(f => {
        const src = liveSource(f)
        if (!dangerous.test(src)) { return false }
        // Allowed when the identifier passed through the allow-list in the same file.
        return !src.includes('assertSafeSqlIdentifier')
      })
      .map(rel)
    expect(offenders).toEqual([])
  })

  it('keeps the MySQL password out of command arguments', () => {
    const offenders = files.filter(f => /-p"?\$\{process\.env\.T_MYSQL_PASSWORD\}/.test(liveSource(f))).map(rel)
    expect(offenders).toEqual([])
  })
})

describe('upload destinations', () => {
  it('every route that writes into the group content tree sanitises the name it was given', () => {
    const writers = files
      .filter(f => rel(f).startsWith('routes/'))
      .filter(f => /originalname/.test(liveSource(f)))
    expect(writers.length).toBeGreaterThan(0)
    const unsanitised = writers
      .filter(f => !liveSource(f).includes('safeUploadFilename'))
      .map(rel)
    expect(unsanitised).toEqual([])
  })

  it('validates the group parameter centrally, for every route that declares one', () => {
    // app.param fires before the handler on any route carrying these names, so a reader that
    // interpolates the segment into a read path is covered without a per-file assert.
    const app = liveSource(path.join(SRC, 'express-app.js'))
    expect(app).toContain("app.param('group', validateGroupParam)")
    expect(app).toContain("app.param('groupId', validateGroupParam)")
    expect(app).toContain("app.param('groupName', validateGroupParam)")
    expect(app).toContain('isSafeGroupId')
  })

  it('routes that CREATE or DELETE on disk validate the group themselves as well', () => {
    // These can be called directly, and their mistakes are destructive rather than merely
    // revealing, so they do not get to rely on the router having run first.
    const mustSelfCheck = ['routes/group-client-upload.js', 'routes/group-media-upload.js']
    const missing = mustSelfCheck.filter(r => !liveSource(path.join(SRC, r)).includes('assertSafeGroupId'))
    expect(missing).toEqual([])
  })

  it('no route shells out to copy or move content into a group directory', () => {
    const offenders = files
      .filter(f => rel(f).startsWith('routes/'))
      .filter(f => /\b(exec|execSync)\s*\(\s*`[^`]*\b(cp|mv|rm)\b/.test(liveSource(f)))
      .map(rel)
    expect(offenders).toEqual([])
  })
})
