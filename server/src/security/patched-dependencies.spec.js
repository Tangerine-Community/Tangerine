/** Each lock file holds no version of these packages with a published security fix available. */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const semver = require('semver')
const cheerio = require('cheerio')

const ROOT = path.join(__dirname, '../../..')
const EVERYWHERE = {
  'cross-spawn': '>=7.0.0 <7.1.1',
  axios: '>=1.7.6 <1.21.0',
  hono: '<4.13.26',
  'http-cache-semantics': '<4.3.0',
  mysql2: '<3.25.0',
  parse5: '>=8.0.0 <8.1.1',
  domutils: '<4.1.0',
  'css-what': '<8.1.0',
  'webpack-dev-middleware': '<7.4.6',
  glob: '>=9.0.0 <13.0.7',
  semver: '<5.7.3 || >=6.0.0 <6.3.2 || >=7.0.0 <7.8.6'
}
const SERVER_ONLY = { parse5: '<8.1.1', unzipper: '<0.12.5' }

function vulnerable (app, rules) {
  const { packages } = JSON.parse(fs.readFileSync(path.join(ROOT, app, 'package-lock.json'), 'utf8'))
  return Object.entries(packages)
    .map(([key, { version }]) => ({ key, name: key.split('node_modules/').pop(), version }))
    .filter(({ name, version }) => rules[name] && version && semver.satisfies(version, rules[name]))
    .map(({ key, version }) => `${key}@${version}`)
}

it.each(['server', 'client', 'editor', 'online-survey-app'])('%s', (app) => {
  expect(vulnerable(app, { ...EVERYWHERE, ...(app === 'server' ? SERVER_ONLY : {}) })).toEqual([])
})

it('cheerio reads the text of a document nested 20,000 levels deep', () => {
  const depth = 20000
  const $ = cheerio.load('<div>'.repeat(depth) + 'x' + '</div>'.repeat(depth), null, false)
  expect($('div').first().text()).toBe('x')
})

it('cheerio loads under ts-node, which runs the server', () => {
  const code = "import * as cheerio from 'cheerio'; process.stdout.write(cheerio.load('<p>text</p>')('p:first').text())"
  const run = spawnSync(process.execPath, [require.resolve('ts-node/dist/bin.js'), '-e', code], { cwd: path.join(ROOT, 'server'), encoding: 'utf8' })
  expect(run.stderr).toBe('')
  expect(run.stdout).toBe('text')
}, 60000)
