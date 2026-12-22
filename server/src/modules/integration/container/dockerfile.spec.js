// The worker image must contain every file its require graph reaches; the Dockerfile copies only
// `shared/` and the integration module, so a require escaping both is MODULE_NOT_FOUND at container start.
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../../../../..')
const ENTRY = path.join(__dirname, 'action.js')

/** Absolute source paths the Dockerfile copies into the image. */
function copiedPaths (dockerfile) {
  return [...dockerfile.matchAll(/^COPY\s+(\S+)\s+\S+/gm)].map(m => path.resolve(ROOT, m[1]))
}

/** The file a relative require resolves to, or null. */
function resolveRequire (from, spec) {
  const base = path.resolve(path.dirname(from), spec)
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

/** Every file reachable from `entry` by relative require, `entry` included. */
function requireGraph (entry) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const resolved = resolveRequire(file, match[1])
      if (resolved) queue.push(resolved)
      else throw new Error(`${path.relative(ROOT, file)} requires ${match[1]}, which does not exist`)
    }
  }
  return [...seen]
}

const isInside = (dir, file) => file === dir || file.startsWith(dir + path.sep)

describe('the integration worker Dockerfile', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, 'Dockerfile'), 'utf8')

  it('copies every file the worker requires', () => {
    const copied = copiedPaths(dockerfile)
    expect(copied.length).toBeGreaterThan(0)
    const missing = requireGraph(ENTRY)
      .filter(file => !copied.some(dir => isInside(dir, file)))
      .map(file => path.relative(ROOT, file).split(path.sep).join('/'))
    expect(missing).toEqual([])
  })
})
