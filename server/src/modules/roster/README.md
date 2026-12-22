# roster module

Server-side bulk-import + roster lifecycle. Almost everything roster lives **here**
(`index.js`, `routes.js`, `services/`). One deliberate exception:

## Why some roster code lives in `shared/roster/`, not here

`shared/roster/placement-fold.js` and `shared/roster/conflict-sweep.js` are roster logic, but they
are **not** in this module on purpose. They encode rules that must run **identically on the tablet
and on the server**:

- server folds enrolments in `services/placement.js` (`require('../../../../../shared/roster/placement-fold')`)
- the client folds the same in `client/src/app/class/_services/teach-api.service.ts`

The client cannot `require` from `server/src/modules/roster` (separate build, ships to the device),
so any rule with both a device consumer and a server consumer has to sit outside both — that is what
`shared/` is for. Two implementations of one fold rule are exactly what let commit `c219d4ebd` fix
some copies and leave the bug on the teacher's screen; sharing the source makes that class of drift
impossible.

Form of the shared files: CJS + a hand-written `.d.ts`. Their specs live under this module
(`services/placement-fold.spec.js`, `services/conflict-sweep.spec.js`) so they run with the roster
suite: `cd server && npx jest src/modules/roster`.

**Rule:** server-only roster code goes in `services/`. Roster code the device also runs goes in
`shared/roster/` — never copy it back in here.
