/**
 * The client's start screen (client/src/index.html): the Tangerine fruit spins while the app
 * loads, slows to a stop once Angular has started, shows the "tangerine®" wordmark and the
 * tagline, then fades into the app. Static checks only: the animation itself is browser work.
 */
const fs = require('fs')
const path = require('path')

const CLIENT = path.join(__dirname, '..', '..', 'client', 'src')
const html = fs.readFileSync(path.join(CLIENT, 'index.html'), 'utf8')
const main = fs.readFileSync(path.join(CLIENT, 'main.ts'), 'utf8')

describe('client start screen', () => {
  it('lives outside <app-root>, so Angular starting does not wipe it before it finishes', () => {
    const appRoot = html.slice(html.indexOf('<app-root'), html.indexOf('</app-root>'))
    expect(html).toContain('id="tangerine-splash"')
    expect(appRoot).not.toContain('tangerine-splash')
  })

  it('shows the official logo file for the wordmark, and the tagline', () => {
    expect(html).toMatch(/<img[^>]+src="\.\/logo\.png"/)
    expect(html).toContain('Actionable insights, anywhere.')
  })

  it('main.ts ends the start screen whether Angular starts or fails', () => {
    expect(html).toContain('window.tangerineSplashDone = function')
    expect(main).toMatch(/\.finally\(\s*\(\)\s*=>\s*\(window as any\)\.tangerineSplashDone\?\.\(\)\s*\)/)
  })
})

// Before the web page loads, Android 12+ draws its own splash. Left unset it shows the bare launcher
// icon, which reads as a broken screen; it must show the same fruit on the same white as index.html.
describe('APK native splash (cordova/config.xml)', () => {
  const CORDOVA = path.join(__dirname, '..', '..', 'cordova')
  const config = fs.readFileSync(path.join(CORDOVA, 'config.xml'), 'utf8')
  const pref = (name) => (config.match(new RegExp(`<preference name="${name}" value="([^"]*)"`)) || [])[1]

  it('shows the fruit, from a file that exists', () => {
    const icon = pref('AndroidWindowSplashScreenAnimatedIcon')
    expect(icon).toBe('res/screen/android/splash-fruit.png')
    expect(fs.existsSync(path.join(CORDOVA, icon))).toBe(true)
  })

  // The hand-off from Android's splash to index.html must not jump: both draw the fruit 120dp across
  // (CSS px = dp in the WebView), the web fruit's centre at mid-screen, and Android's icon 20dp left of
  // centre - where the fruit sits above the centred wordmark in logo.png (fruit centre at 43.17% of it).
  it('the web fruit is a fixed 120px, centred vertically on the screen', () => {
    expect(html).toMatch(/\.splash-fruit \{[^}]*width: 120px;/)
    expect(html).toMatch(/\.splash-stack \{[^}]*top: calc\(50% - 60px\);/)
    expect(html).toMatch(/\.splash-logo \{[^}]*width: calc\(120px \/ 0\.4126\);/)
  })

  it('the native icon is a 288dp canvas (432 px at 1.5x) - the size the fruit was drawn for', () => {
    const png = fs.readFileSync(path.join(CORDOVA, 'res/screen/android/splash-fruit.png'))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([432, 432])
  })

  it('on the white the start screen uses', () => {
    expect(pref('AndroidWindowSplashScreenBackground')).toBe('#FFFFFF')
    expect(html).toMatch(/#tangerine-splash[^}]*background: #fff;/)
  })
})
