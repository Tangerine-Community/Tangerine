/**
 * The pull selector now lives in `shared/sync/pull-selector.js` so the SERVER evaluates the exact
 * same clauses before it answers a pull — see that file, and `docs/security/pull-scope-enforcement.md`.
 * This re-export keeps every existing import path (and `pull-selector.spec.ts`) working.
 */
export {
  getAccessClauses,
  getPullSelector,
  docMatchesFlatClause
} from '../../../../shared/sync/pull-selector'
