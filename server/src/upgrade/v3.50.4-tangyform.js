#!/usr/bin/env node
// v3.50.4: raise tangy-form and tangy-form-editor in every group's package.json. Idempotent.
const { go } = require('../scripts/group-tangy-form-update.js')

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}
