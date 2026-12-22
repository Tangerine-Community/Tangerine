/**
 * Cross-group authorization is opt-OUT: every route in express-app.js whose path carries a group parameter
 * must carry a membership gate or appear in the exemption registry (a separate module) with a reason.
 */
const fs = require('fs')
const path = require('path')

const exemptions = require('./group-route-exemptions.js')

const APP_PATH = path.join(__dirname, '..', 'express-app.js')
// Comments are stripped first: a commented-out registration is not a route, and comment prose
// that mentions a middleware name would otherwise read as a guard that is not there.
const source = fs.readFileSync(APP_PATH, 'utf8')
  // Line comments only: a regex sweep for block comments swallows the rest of the file the
  // moment one JSDoc block is unbalanced, and a commented-out route is always a line comment.
  .split(/\r?\n/).map(l => l.replace(/(^|\s)\/\/.*/, '$1')).join(String.fromCharCode(10))

// Anything that binds a request to the group in its own URL; `requireDeviceCredential` counts and is
// stronger than membership (needs a `trusted` record in THIS group's `{groupId}-devices`).
const GATES = ['belongsToGroup', 'permitOnGroupIf', 'permitOnGroupIfAll', 'permitOnGroupIfEither',
  'requireDeviceCredential']

const GROUP_PARAM = /:group(Id|Name)?\b/

/**
 * Every route registration in express-app.js, with the middleware text that follows it. The
 * middleware list runs from the path literal to the start of the next registration, which is
 * enough to see which gate — if any — is present, without booting the app or its DB connections.
 */
function routeRegistrations () {
  const starts = []
  const re = /app\.(get|post|put|patch|delete|use)\(\s*'([^']+)'/g
  let m
  while ((m = re.exec(source)) !== null) {
    starts.push({ method: m[1].toUpperCase(), path: m[2], at: m.index, argsFrom: re.lastIndex })
  }
  return starts.map(r => ({
    method: r.method,
    path: r.path,
    middleware: middlewareText(r.argsFrom)
  }))
}

/**
 * The arguments of ONE registration, balancing parentheses to its closing `)`; reading to the next
 * registration would let a gate on the following route count as a gate on this one.
 */
function middlewareText (from) {
  let depth = 1
  for (let i = from; i < source.length; i++) {
    const ch = source[i]
    if (ch === '(') { depth++ }
    else if (ch === ')') {
      depth--
      if (depth === 0) { return source.slice(from, i) }
    }
  }
  return source.slice(from)
}

const groupRoutes = routeRegistrations().filter(r => GROUP_PARAM.test(r.path))
const key = r => `${r.method} ${r.path}`
const exemptKeys = new Set(exemptions.map(e => `${e.method.toUpperCase()} ${e.path}`))

describe('group-scoped routes', () => {
  it('finds the group routes to audit (guards against a parser that silently matches nothing)', () => {
    expect(groupRoutes.length).toBeGreaterThan(30)
  })

  it('every group route carries a membership gate or a registered exemption', () => {
    const unguarded = groupRoutes
      .filter(r => !GATES.some(g => r.middleware.includes(g)))
      .filter(r => !exemptKeys.has(key(r)))
      .map(key)
    expect(unguarded).toEqual([])
  })
})

describe('the exemption registry', () => {
  it('gives every exemption a reason', () => {
    const unexplained = exemptions.filter(e => !e.reason || e.reason.trim().length < 20).map(e => `${e.method} ${e.path}`)
    expect(unexplained).toEqual([])
  })

  it('holds no stale entry — an exemption whose route no longer exists must be deleted', () => {
    const live = new Set(groupRoutes.map(key))
    const stale = exemptions
      .map(e => `${e.method.toUpperCase()} ${e.path}`)
      .filter(k => !live.has(k))
    expect(stale).toEqual([])
  })

  it('does not exempt a route that already has a gate — that entry would be misleading', () => {
    const redundant = groupRoutes
      .filter(r => GATES.some(g => r.middleware.includes(g)))
      .filter(r => exemptKeys.has(key(r)))
      .map(key)
    expect(redundant).toEqual([])
  })

  it('marks each exemption with the axis that scopes it instead of group membership', () => {
    const AXES = ['device-token', 'upload-token', 'pre-authentication', 'public-access-code', 'self-scoped', 'review-owed']
    const untyped = exemptions.filter(e => !AXES.includes(e.axis)).map(e => `${e.method} ${e.path}`)
    expect(untyped).toEqual([])
  })
})

describe('routes reachable with no authentication at all', () => {
  const AUTHED = /isAuthenticated|hasDeviceOrUploadToken|hasUploadToken|hasSurveyUploadKey|requireDeviceCredential|allowIfUser1|express\.static/
  const open = groupRoutes.filter(r => !AUTHED.test(r.middleware) && !GATES.some(g => r.middleware.includes(g))).map(key)

  it('is a closed set — every one of them is a registered, reasoned exemption', () => {
    expect(open.filter(k => !exemptKeys.has(k))).toEqual([])
  })

  it('never grows quietly: each is filed as review-owed or public-access-code, never as justified', () => {
    const ACCEPTABLE = ['review-owed', 'public-access-code', 'pre-authentication']
    const wronglyJustified = open
      .map(k => exemptions.find(e => `${e.method.toUpperCase()} ${e.path}` === k))
      .filter(e => e && !ACCEPTABLE.includes(e.axis))
      .map(e => `${e.method} ${e.path}`)
    expect(wronglyJustified).toEqual([])
  })
})

/**
 * The same audit over the Nest layer: parses core.module.ts's `consumer.apply(...).forRoutes(Controller)`
 * bindings and requires every group-scoped controller to carry a group gate or be a reasoned entry below.
 */
describe('core.module.ts group-scoped controllers', () => {
  const CORE_PATH = path.join(__dirname, '..', 'core', 'core.module.ts')
  const core = fs.readFileSync(CORE_PATH, 'utf8')
    .split(/\r?\n/).map(l => l.replace(/(^|\s)\/\/.*/, '$1')).join(String.fromCharCode(10))

  // Each `.apply(<middleware>).forRoutes(<targets>)` statement, with both halves as raw text.
  const bindings = [...core.matchAll(/\.apply\(([\s\S]*?)\)\s*\.forRoutes\(([\s\S]*?)\)/g)]
    .map(m => ({ middleware: m[1], targets: m[2] }))

  // The controllers that serve group-scoped data and therefore MUST bind the caller to the group in
  // the route. A controller not listed here is either not group-scoped or is tracked as debt in the
  // registry below -- adding a new group-scoped controller ungated fails the "carries a gate" test.
  const GROUP_SCOPED = ['GroupResponsesController', 'GroupIssuesController', 'GroupDeviceManageController']

  // Controllers mounted with isAuthenticated alone and not closed yet; each needs a reason. Currently empty.
  const UNGATED_DEBT = []

  it('finds the bindings to audit (guards against a parser that silently matches nothing)', () => {
    expect(bindings.length).toBeGreaterThan(2)
  })

  it('gates every group-scoped controller with a group gate, not isAuthenticated alone', () => {
    const ungated = GROUP_SCOPED.filter(ctrl => {
      const b = bindings.find(x => x.targets.includes(ctrl))
      return !b || !GATES.some(g => b.middleware.includes(g))
    })
    expect(ungated).toEqual([])
  })

  it('gives every isAuthenticated-only group controller a reason (debt stays visible)', () => {
    const unexplained = UNGATED_DEBT.filter(e => !e.reason || e.reason.trim().length < 20).map(e => e.controller)
    expect(unexplained).toEqual([])
  })

  it('holds no stale debt entry -- one whose controller is now gated must be deleted', () => {
    const stale = UNGATED_DEBT.filter(e => {
      const b = bindings.find(x => x.targets.includes(e.controller))
      return b && GATES.some(g => b.middleware.includes(g))
    }).map(e => e.controller)
    expect(stale).toEqual([])
  })
})

describe('the security debt this audit makes visible', () => {
  it('reports the review-owed count so it cannot drift upward unnoticed', () => {
    // Was 5. Four were real defects (finding 30 and the T_LEGACY upload route) and one was reviewed
    // and found sound. The axis stays defined so a future route can be filed there honestly; an
    // entry appearing here again should be read as an open security question, not a justification.
    const owed = exemptions.filter(e => e.axis === 'review-owed').map(e => `${e.method} ${e.path}`)
    expect(owed).toEqual([])
  })
})

/**
 * Is there any identity behind a request at all? The group audit only sees routes with a group parameter,
 * so the same opt-OUT treatment is applied to authentication over EVERY registration.
 */
describe('every route authenticates, or says in the registry why it does not', () => {
  const unauthenticated = require('./unauthenticated-routes.js')

  // `permit*` follow `isAuthenticated` and `express.static` identifies no caller, so neither is listed (static mounts go in the registry).
  const AUTHED = /isAuthenticated|isAuthenticatedOrHasUploadToken|hasDeviceOrUploadToken|hasUploadToken|hasSurveyUploadKey|requireDeviceCredential|allowIfUser1/

  const openKeys = new Set(unauthenticated.map(e => `${e.method.toUpperCase()} ${e.path}`))
  const open = routeRegistrations().filter(r => !AUTHED.test(r.middleware)).map(key)

  it('leaves no unauthenticated route unaccounted for', () => {
    expect(open.filter(k => !openKeys.has(k))).toEqual([])
  })

  it('carries no stale entry, so a deleted route cannot leave a permanent hole in the audit', () => {
    const live = new Set(open)
    expect([...openKeys].filter(k => !live.has(k))).toEqual([])
  })

  it('gives every entry one of the four stated axes and a reason', () => {
    const AXES = ['static', 'is-the-credential', 'self-scoped', 'public-by-design']
    const bad = unauthenticated
      .filter(e => !AXES.includes(e.axis) || !e.reason || e.reason.length < 20)
      .map(e => `${e.method} ${e.path}`)
    expect(bad).toEqual([])
  })

  it('does not list a route that actually does authenticate — that entry would be misleading', () => {
    const authed = new Set(routeRegistrations().filter(r => AUTHED.test(r.middleware)).map(key))
    expect([...openKeys].filter(k => authed.has(k))).toEqual([])
  })

  it('keeps the usage routes gated', () => {
    // They read /paid-worker-state.json and return every group name on the installation with its
    // result count. Not personal data, but a full inventory of the deployment.
    const usage = routeRegistrations().filter(r => /^\/(api\/)?usage/.test(r.path))
    expect(usage.length).toBe(4)
    for (const route of usage) { expect(route.middleware).toMatch(AUTHED) }
  })
})
