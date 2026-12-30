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

it('the APK and PWA build tools ask for patched versions', () => {
  const manifest = (dir) => JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8'))
  const lowest = (range) => semver.minVersion(range).version
  const apk = manifest('cordova').overrides
  expect(semver.gte(lowest(apk.plist), '5.0.1')).toBe(true)
  expect(semver.gte(lowest(apk.xml2js), '0.5.0')).toBe(true)
  const pwa = manifest('client/pwa-tools/service-worker-generator')
  expect(semver.gte(lowest(pwa.dependencies['workbox-cli']), '7.4.1')).toBe(true)
  expect(semver.gte(lowest(pwa.overrides.glob), '13.0.7')).toBe(true)
  expect(semver.gte(lowest(pwa.overrides.tmp), '0.2.6')).toBe(true)
})

it('the PWA start page needs no packages', () => {
  const dir = path.join(ROOT, 'client/pwa-tools/updater-app')
  expect(['package.json', 'bower.json'].filter(file => fs.existsSync(path.join(dir, file)))).toEqual([])
  expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).not.toMatch(/bower_components|polymer/i)
})
