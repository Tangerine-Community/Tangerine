/**
 * POST /sync-custom/push/... wrote any body into the group database with the admin credential and no gates,
 * and no client calls it, so it is unmounted (the module stays in the tree for review).
 */
const fs = require('fs')
const path = require('path')

test('AppModule does not mount SyncCustomModule', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app.module.ts'), 'utf8')
  const code = src.split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')
  expect(code).not.toMatch(/SyncCustomModule/)
})
