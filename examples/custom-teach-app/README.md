# Custom Teach app (window.T.teach demo)

A dependency-free per-group **custom app** that replicates the Teach/class module
UI entirely through the public `window.T.teach` API (`TeachApiService`). No
webpack/lit build — plain JS loaded globally by the core `index.html` as
`assets/custom-scripts.js`, rendering into the `#teach-app-root` container that
`<app-custom-app>` injects from `assets/index.html`.

## Files (drop into a group's `client/` content dir)

- `index.html` — the container (`#teach-app-root`) that `<app-custom-app>` injects.
- `custom-scripts.js` — the app: waits for `teach:ready`, renders classes →
  students, and navigates via `window.T.teach` (`listClasses`, `listStudents`,
  `getField`, `setCurrentClass`, `openDashboard`, `openStudentRegistration`,
  `openClassRegistration`).
- `custom-styles.css` — styles, fully scoped under `.teach-app` so they never
  leak into core screens/forms.
- `alternative-scripts.js` — placeholder so the core `./assets/alternative-scripts.js`
  reference resolves (no route-scoping needed here).

## Group setup

Set `app-config.json` `homeUrl: "custom-app"` and ensure the group is class
enabled (`modules` includes `class`, plus `teachProperties`, and the
`class-registration` / `student-registration` forms + curricula). Then release
the PWA (see the deploy workflow). `window.T.teach` requires a logged-in session.

## Reference deployment

Group `group-ceb20fb9-1a63-4c0f-a84e-54f0b5e667d9` ("Teach Custom App") = the
teach test group's content + this custom app, `homeUrl: custom-app`.
