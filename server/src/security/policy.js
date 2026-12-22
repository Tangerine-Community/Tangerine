/**
 * Named authorization policies: each control carries a name, a scope (what it binds a request to) and a proof spec.
 * `policy-conformance.spec.js` requires every mounted policy to name a proof that asserts the admit case as well as refusals.
 * Not a dispatcher or rules engine: `definePolicy` returns the same function it was given.
 */

/**
 * Scopes, most binding first. `group-from-route` is the only one that satisfies a group route on its
 * own; everything else has to be justified in the exemption registry.
 */
const SCOPES = [
  // Resolves the group from the ROUTE (never a header, never the body alone) and refuses a caller
  // who has no standing in THAT group. A credential valid for group A cannot pass for group B.
  'group-from-route',
  // Scoped by a secret belonging to one object rather than to a group -- a per-survey upload key.
  // Reaches exactly the object the URL names, and nothing else in the group.
  'per-object',
  // Proves only the caller's own identity. Sound when the handler can return nothing about anybody
  // else, and a lie whenever the handler takes a group from the URL.
  'self-only',
  // A platform secret for server-to-server work, never a group scope.
  'site-wide',
  // Runs before any identity exists, by design (static shells, credential refresh).
  'pre-authentication'
]

/** name -> { name, scope, proof, describe } for every policy defined in this process. */
const POLICIES = new Map()

/**
 * Attach a policy to a control and return the control unchanged (tag only, never a wrapper in the request path).
 */
function definePolicy ({ name, scope, proof, describe }, handler) {
  if (!name) { throw new Error('definePolicy requires a name') }
  if (!SCOPES.includes(scope)) {
    throw new Error(`definePolicy(${name}): unknown scope "${scope}". One of: ${SCOPES.join(', ')}`)
  }
  if (typeof handler !== 'function') {
    throw new Error(`definePolicy(${name}): handler must be the middleware function`)
  }
  const existing = POLICIES.get(name)
  if (existing && (existing.scope !== scope || existing.proof !== proof)) {
    throw new Error(`definePolicy(${name}): already defined with a different scope or proof`)
  }
  const policy = { name, scope, proof, describe }
  POLICIES.set(name, policy)
  // Non-enumerable so a policy tag never leaks into JSON, a spread, or a snapshot.
  Object.defineProperty(handler, 'policy', { value: policy, enumerable: false, configurable: true })
  return handler
}

/**
 * A factory gate -- `permitOnGroupIf('can_edit')` -- returns a new closure per call, so the tag has
 * to be applied to what it returns. Wrapping the factory keeps that from being something each call
 * site has to remember.
 */
function definePolicyFactory (meta, factory) {
  const tagged = (...args) => definePolicy(meta, factory(...args))
  // The factory itself carries the tag too, so an audit that sees only the identifier
  // `permitOnGroupIf` (rather than a call) can still resolve it.
  return definePolicy(meta, tagged)
}

/** The policy on a control, or undefined if it carries none. */
const policyOf = (fn) => (typeof fn === 'function' ? fn.policy : undefined)

/** Does this policy bind the request to the group named in its own URL? */
const bindsToRouteGroup = (policy) => !!policy && policy.scope === 'group-from-route'

module.exports = { SCOPES, POLICIES, definePolicy, definePolicyFactory, policyOf, bindsToRouteGroup }
