/** Start page of the PWA: installs the served release, updates to it, or opens the one on the device. */
(function () {
  const byId = (id) => document.getElementById(id)
  const storedRelease = () => localStorage.getItem('release-uuid')
  const say = (text) => { byId('message').textContent = text }
  const stopProgress = () => { byId('progress').value = 0 }

  /** Shows a message whose link opens the release on the device. */
  function offerRelease (id) {
    byId(`${id}-link`).href = `${storedRelease()}/app/index.html`
    byId(id).hidden = false
  }

  /** Opens the release on the device. @param {string} route hash route inside the app */
  function openRelease (route = '') {
    setTimeout(() => {
      window.location.href = `${window.location.origin}${window.location.pathname}${storedRelease()}/app/index.html${route}`
    }, 1500)
  }

  /** Reports a failed step. @param {string} id message to show when the device already has a release */
  function fail (id) {
    say('')
    stopProgress()
    if (storedRelease()) offerRelease(id)
    else byId('install-failed').hidden = false
  }

  function finish (firstInstall) {
    stopProgress()
    if (!firstInstall) {
      say('Updates have been downloaded. Redirecting to update... ')
      openRelease('#/update')
    } else if (/Android/i.test(navigator.userAgent)) {
      say('Application has been installed. Add to homescreen and then open from homescreen.')
    } else {
      say('Application has been installed. Bookmark this page.')
      offerRelease('proceed')
    }
  }

  /** Downloads a release through its service worker and records it once every file is stored. */
  async function install (release) {
    const firstInstall = !storedRelease()
    say(firstInstall ? 'Installing...' : 'Updating...')
    try {
      const registration = await navigator.serviceWorker.register(`${release}.js`)
      registration.onupdatefound = () => {
        const worker = registration.installing
        worker.onstatechange = () => {
          if (worker.state === 'installed') {
            localStorage.setItem('release-uuid', release)
            finish(firstInstall)
          } else if (worker.state === 'redundant') {
            fail('update-failed')
          }
        }
      }
    } catch (error) {
      console.error('Service worker registration failed: ', error)
      fail('update-failed')
    }
  }

  async function checkForRelease () {
    let release
    try {
      release = (await (await fetch('release-uuid.txt')).text()).replace(/\n|\r/g, '')
    } catch (error) {
      return fail('no-connection')
    }
    if (release !== storedRelease()) return install(release)
    say('No update found... ')
    openRelease()
  }

  byId('reload').addEventListener('click', () => window.location.reload())
  const persisted = navigator.storage ? navigator.storage.persist() : Promise.resolve()
  persisted.then(checkForRelease, checkForRelease)
})()
