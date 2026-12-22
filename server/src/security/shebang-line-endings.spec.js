/**
 * A shebang must never carry a CR (the script dies at exec looking for an interpreter named `node\r`).
 * Reads the working tree, not the index: `.gitattributes` eol=lf hides CRLF from git status and diff.
 */
const fs = require('fs')
const path = require('path')

const REPO = path.join(__dirname, '..', '..', '..')

// Directories that hold no source of ours (`worktrees` are other branches' trees); client/ and editor/ are scanned.
const SKIP = new Set(['node_modules', '.git', 'dist', 'builds', 'releases', 'coverage', 'tmp', 'worktrees'])

function filesUnder (dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    // A directory that cannot be read is not a failure of this rule.
    return out
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) { continue }
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) { continue }
      filesUnder(path.join(dir, entry.name), out)
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name))
    }
  }
  return out
}

// The first line, read as bytes. Reading as utf8 and splitting on /\r?\n/ would discard the very
// character this rule exists to find.
function firstLineBytes (file) {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(512)
    const read = fs.readSync(fd, buf, 0, 512, 0)
    const slice = buf.subarray(0, read)
    const nl = slice.indexOf(0x0a)
    return nl === -1 ? slice : slice.subarray(0, nl)
  } finally {
    fs.closeSync(fd)
  }
}

const hasShebang = line => line.length >= 2 && line[0] === 0x23 && line[1] === 0x21
const endsWithCr = line => line.length >= 1 && line[line.length - 1] === 0x0d

let shebangFiles

beforeAll(() => {
  shebangFiles = filesUnder(REPO)
    .filter(file => {
      try {
        return hasShebang(firstLineBytes(file))
      } catch (error) {
        return false
      }
    })
    .map(file => path.relative(REPO, file).split(path.sep).join('/'))
})

describe('shebangs are LF, so the kernel can find the interpreter', () => {
  // Assert the admit case. A walker that silently returns nothing passes every CRLF assertion ever
  // written -- a rename, a new SKIP entry or a changed __dirname depth would make this rule inert
  // and green at the same time. The repo held 120 shebang files on 2026-09-17.
  it('finds the shebang files at all', () => {
    expect(shebangFiles.length).toBeGreaterThan(60)
    expect(shebangFiles).toEqual(expect.arrayContaining([
      'server/src/scripts/generate-csv-data-set/bin.js',
      'server/src/scripts/generate-csv/bin.js',
      'server/src/scripts/reporting-worker-batch.js'
    ]))
  })

  it('detects a CR on a shebang line', () => {
    // The detector itself, proven against a known-bad line. Without this, a broken `endsWithCr`
    // would make the rule below pass on a repo full of CRLF.
    expect(endsWithCr(Buffer.from('#!/usr/bin/env node\r'))).toBe(true)
    expect(endsWithCr(Buffer.from('#!/usr/bin/env node'))).toBe(false)
  })

  it('has no file whose shebang ends in CR', () => {
    const offenders = shebangFiles.filter(file => endsWithCr(firstLineBytes(path.join(REPO, file))))
    expect(offenders).toEqual([])
  })

  // The upgrade runners and the CSV workers are the two groups that have actually broken in
  // production, and they are the two a future `SKIP` entry would most plausibly hide.
  it.each([
    ['server/src/scripts', 20],
    ['server/src/upgrade', 15]
  ])('still covers %s', (prefix, atLeast) => {
    const covered = shebangFiles.filter(file => file.startsWith(prefix + '/'))
    expect(covered.length).toBeGreaterThanOrEqual(atLeast)
  })
})
