#!/usr/bin/env node
'use strict'
// Refreshes sef-eval-templates.json (scrubbed templates only). Run in the container from /tangerine/server against a Teach group with real evals:
//   node src/scripts/sef-coach-demo-kit/extract-templates.js <teachGroupId> [--out FILE]
const fs = require('fs')
const path = require('path')
const { FORMS } = require('./plan')
const { pickTemplates, bundleTemplates } = require('./templates')
const { readEvals } = require('./demo-kit')

async function main(argv) {
  const group = argv[0]
  const outAt = argv.indexOf('--out')
  const out = outAt >= 0 ? argv[outAt + 1] : path.join(__dirname, 'sef-eval-templates.json')
  if (!/^[A-Za-z0-9_-]+$/.test(group || '') || !out) throw new Error('usage: node extract-templates.js <teachGroupId> [--out FILE]')
  const { logs, responses } = await readEvals(group)
  const { templates, missing } = pickTemplates(logs, responses, Object.values(FORMS))
  if (missing.length) throw new Error(`${group} has no real evals for: ${missing.join(', ')}; nothing written`)
  const bundled = bundleTemplates(templates)
  fs.writeFileSync(out, JSON.stringify(bundled, null, 1) + '\n')
  console.log(`wrote ${out}: ${Object.entries(bundled).map(([f, l]) => `${f.slice(5, 13)}=${l.length}`).join(' ')}`)
}

main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1) })
