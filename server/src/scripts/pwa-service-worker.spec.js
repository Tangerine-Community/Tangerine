/**
 * The PWA service worker made by the real workbox-cli with the release's own config.
 * workbox-cli comes from the editor's packages; without them the test is skipped.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const vm = require('vm')
const { spawnSync } = require('child_process')

const REPO = path.join(__dirname, '../../..')
const GENERATOR = path.join(REPO, 'client/pwa-tools/service-worker-generator')
const CLI = path.join(REPO, 'editor/node_modules/workbox-cli/build/bin.js')
const itIfWorkbox = fs.existsSync(CLI) ? it : it.skip

itIfWorkbox('lists the release files, takes over at once and needs no other script', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-sw-'))
  try {
    const add = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text) }
    const files = ['index.html', 'app-updater.js', 'uuid-1/app/index.html', 'uuid-1/app/main.js', 'uuid-1/app/assets/forms.json', 'uuid-1/app/assets/song.mp3']
    for (const file of files) add(`.pwa-temporary/${file}`, `content of ${file}`)
    add('.pwa-temporary/release-uuid.txt', 'uuid-1')
    fs.copyFileSync(path.join(GENERATOR, 'workbox-cli-config.js'), path.join(root, 'workbox-cli-config.js'))
    const ran = spawnSync(process.execPath, [CLI, 'generateSW', 'workbox-cli-config.js'], { cwd: root, encoding: 'utf8', timeout: 60000 })
    expect({ code: ran.status, errors: ran.status ? ran.stderr : '' }).toEqual({ code: 0, errors: '' })
    const worker = fs.readFileSync(path.join(root, '.pwa-temporary/sw.js'), 'utf8') + fs.readFileSync(path.join(GENERATOR, 'remove-old-cache.js'), 'utf8')
    const listed = [...worker.matchAll(/["']?url["']?:\s*["']([^"']+)["']/g)].map(match => match[1])
    expect(listed.sort()).toEqual([...files].sort())
    expect(worker).not.toMatch(/SKIP_WAITING/)
    expect(fs.readdirSync(path.join(root, '.pwa-temporary')).filter(name => name.endsWith('.js')).sort()).toEqual(['app-updater.js', 'sw.js'])
    expect(() => new vm.Script(worker)).not.toThrow()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 90000)
