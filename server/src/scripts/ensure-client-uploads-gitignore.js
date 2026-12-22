#!/usr/bin/env node

// Ensure `client-uploads/` (runtime uploaded media) is in the .gitignore of every content set and group,
// since each may be its own git repo. Idempotent: appends only when missing, creates the file if absent.

const fs = require('fs')
const path = require('path')
const groupsList = require('/tangerine/server/src/groups-list.js')

const CONTENT_SETS_DIR = '/tangerine/content-sets'
const GROUPS_DIR = '/tangerine/groups'
const ENTRY = 'client-uploads/'

if (process.argv[2] === '--help') {
  console.log('Ensure client-uploads/ is in the .gitignore of every content set and group.')
  console.log('Usage:')
  console.log('       ensure-client-uploads-gitignore')
  process.exit()
}

function ensure(dir, label) {
  const gitignorePath = path.join(dir, '.gitignore')
  try {
    let lines = []
    if (fs.existsSync(gitignorePath)) {
      lines = fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/)
    }
    if (lines.some(l => l.trim() === ENTRY)) {
      console.log(`skip  ${label} (already ignored)`)
      return
    }
    // Append on its own line, keeping a single trailing newline.
    const body = lines.join('\n').replace(/\n+$/, '')
    fs.writeFileSync(gitignorePath, (body ? body + '\n' : '') + ENTRY + '\n')
    console.log(`ok    ${label}`)
  } catch (e) {
    console.log(`FAIL  ${label}: ${e.message}`)
  }
}

async function go() {
  for (const name of fs.readdirSync(CONTENT_SETS_DIR)) {
    const dir = path.join(CONTENT_SETS_DIR, name)
    if (fs.statSync(dir).isDirectory()) {
      ensure(dir, `content-sets/${name}`)
    }
  }
  const groupNames = await groupsList()
  for (const groupName of groupNames) {
    ensure(path.join(GROUPS_DIR, groupName), `groups/${groupName}`)
  }
}
go()
