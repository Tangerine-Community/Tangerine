/**
 * The route table, parsed from `express-app.js` source (requiring it under jest would start CouchDB connections);
 * specs assert their own yield (`length > 30`) so a parser matching nothing fails. Each route's controls are
 * resolved to their policies (`security/policy.js`), not matched by gate name.
 */
const fs = require('fs')
const path = require('path')
const { policyOf } = require('./policy.js')

const APP_PATH = path.join(__dirname, '..', 'express-app.js')

/**
 * Line comments are stripped: a commented-out registration is not a route, and comment prose naming a
 * middleware would otherwise read as a control that is not there. Line comments only -- a regex sweep
 * for block comments eats the rest of the file the moment one JSDoc block is unbalanced.
 */
function readSource () {
  return fs.readFileSync(APP_PATH, 'utf8')
    .split(/\r?\n/).map(l => l.replace(/(^|\s)\/\/.*/, '$1')).join('\n')
}

/** Any path parameter that names a group. */
const GROUP_PARAM = /:group(Id|Name)?\b/

/**
 * The arguments of ONE registration, from just after the path literal to the `)` that closes it.
 * Balances parentheses rather than reading to the next registration: reading ahead lets a gate on the
 * FOLLOWING route count as a gate on this one, which once marked an ungated route as guarded.
 */
function middlewareText (source, from) {
  let depth = 1
  for (let i = from; i < source.length; i++) {
    const ch = source[i]
    if (ch === '(') { depth++ } else if (ch === ')') {
      depth--
      if (depth === 0) { return source.slice(from, i) }
    }
  }
  return source.slice(from)
}

/** Every route registration, with the text of its middleware arguments. */
function routeRegistrations (source = readSource()) {
  const out = []
  const re = /app\.(get|post|put|patch|delete|use)\(\s*'([^']+)'/g
  let m
  while ((m = re.exec(source)) !== null) {
    out.push({
      method: m[1].toUpperCase(),
      path: m[2],
      middleware: middlewareText(source, re.lastIndex)
    })
  }
  return out
}

/**
 * `alias -> module path` for every local require in express-app.js, so a control can be resolved
 * without a hand-maintained table that would need updating whenever somebody renames a variable.
 */
function requireAliases (source = readSource()) {
  const aliases = new Map()
  const re = /(?:var|const|let)\s+([A-Za-z0-9_$]+)\s*=\s*require\(\s*'(\.[^']+)'\s*\)/g
  let m
  while ((m = re.exec(source)) !== null) { aliases.set(m[1], m[2]) }
  // Destructured requires: `const {belongsToGroup, permitOnGroupIf} = require('./middleware/permitted.js')`
  const reD = /(?:var|const|let)\s*\{([^}]+)\}\s*=\s*require\(\s*'(\.[^']+)'\s*\)/g
  while ((m = reD.exec(source)) !== null) {
    m[1].split(',').map(s => s.trim()).filter(Boolean).forEach(part => {
      // Supports `a` and `a: b`.
      const [source_, local] = part.split(':').map(x => x.trim())
      aliases.set(local || source_, { module: m[2], member: source_ })
    })
  }
  return aliases
}

/** Identifiers appearing as controls in a registration's argument text, in order. */
function controlIdentifiers (middleware) {
  const names = new Set()
  const re = /([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*\(|\s*,|\s*\)|\s*$)/g
  let m
  while ((m = re.exec(middleware)) !== null) { names.add(m[1]) }
  return [...names]
}

/**
 * The policies a route's controls carry. Requiring a control module is cheap and side-effect free;
 * anything that cannot be resolved (an inline function, a handler, a route module) is simply not a
 * policy and is skipped -- the specs assert on what IS found, never on the absence of a name.
 */
function policiesForRoute (route, aliases = requireAliases()) {
  const found = []
  for (const name of controlIdentifiers(route.middleware)) {
    const entry = aliases.get(name)
    if (!entry) { continue }
    let mod
    try {
      mod = typeof entry === 'string'
        ? require(path.join(__dirname, '..', entry))
        : require(path.join(__dirname, '..', entry.module))[entry.member]
    } catch (e) { continue }
    const policy = policyOf(mod)
    if (policy && !found.some(p => p.name === policy.name)) { found.push(policy) }
  }
  return found
}

module.exports = {
  APP_PATH,
  GROUP_PARAM,
  readSource,
  routeRegistrations,
  requireAliases,
  controlIdentifiers,
  policiesForRoute
}
