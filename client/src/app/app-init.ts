import { Injectable }  from '@angular/core';
import { EncryptionPlugin } from './shared/_classes/app-config.class';
import { connectToCryptoPouchDb, connectToPouchDb, connectToSqlCipherDb, DB } from './shared/_factories/db.factory';
import { buildChcpConfigUrl, resolveBuildChannel, setChcpConfigUrl, isSafeUpdateServer } from './build-chcp-config-url';
const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))

function getAppConfig() {
  return new Promise((resolve, reject) => {
    function reqListener () {
      console.log(this.responseText);
      const appConfig = JSON.parse(this.responseText)
      resolve(appConfig)
    }
    var oReq = new XMLHttpRequest();
    oReq.addEventListener("load", reqListener);
    oReq.open("GET", "./assets/app-config.json");
    oReq.send();
  })
}

// Read a bundled asset as text over XHR. The Cordova WebView serves from file://, where fetch()
// throws "URL scheme file is not supported" — so anything reading ./assets must use XHR, the same
// reason getAppConfig above does. Rejects on a non-2xx so a 404 body never becomes a real value.
function getAsset(url): Promise<string> {
  return new Promise((resolve, reject) => {
    const oReq = new XMLHttpRequest();
    oReq.addEventListener("load", function () {
      this.status >= 200 && this.status < 300
        ? resolve(this.responseText)
        : reject(new Error('asset ' + this.status + ' ' + url))
    });
    oReq.addEventListener("error", () => reject(new Error('asset load failed: ' + url)));
    oReq.open("GET", url);
    oReq.send();
  })
}

// APK only: point the CHCP update channel at the same server app-config uses for sync.
// The plugin keeps it only until the app closes, so it is set on every deviceready.
// Channel (qa/prod) comes from the release's build asset; group and serverUrl from app-config.
async function configureChcpUpdateChannel(appConfig) {
  try {
    const chcp = window['chcp']
    const serverUrl = appConfig && appConfig['serverUrl']
    const groupId = appConfig && appConfig['groupId']
    if (!chcp || typeof chcp.configure !== 'function' || !serverUrl || !groupId) {
      return
    }
    if (!isSafeUpdateServer(serverUrl)) {
      console.log('App updates keep the address built into the APK: the group\'s server address is not https')
      return
    }
    let channel = 'prod'
    try {
      channel = resolveBuildChannel(await getAsset('./assets/tangerine-build-channel'))
    } catch (e) {
      // Read failed (asset missing, or fetch-on-file:// before the XHR fix) -> keep 'prod'. A wrong
      // guess only mis-points the poll URL; the next correct release corrects it.
    }
    const configUrl = buildChcpConfigUrl(serverUrl, channel, groupId)
    setChcpConfigUrl(chcp, configUrl, (error) => {
      console.log(error
        ? 'chcp.configure failed: ' + JSON.stringify(error)
        : 'chcp.configure set config-file=' + configUrl)
    })
  } catch (e) {
    console.log('chcp.configure wiring error: ' + e)
  }
}

async function hasInstalledOnPouchDB() {
  // Some initial process of elimination.
  if (await hasInstalledOnCryptoPouch() || await hasInstalledOnSqlcipher()) {
    return false
  }
  // See if the installed variable is set.
  let hasInstalled = false
  let db = connectToPouchDb('tangerine-variables')
  try {
    await db.get('installed')
    hasInstalled = true
  } catch(e) {
    hasInstalled = false
  }
  console.log("hasInstalledOnPouchDB: " + hasInstalled)
  return hasInstalled
}

async function hasInstalledOnSqlcipher() {
  if (!window['isCordovaApp']) {
    // Not a Cordova App? Definitely never installed using SqlCipher.
    return false
  }
  let hasInstalled = false
  // While this doesn't connect to an encrypted db, it will connect to a db in sqlite thus testing if
  // sqlcipher has ever been installed on. Note that if we ever add support for unencrypted sqlite, this
  // check won't work.
  let db = connectToSqlCipherDb('tangerine-variables')
  try {
    await db.get('installed')
    hasInstalled = true
  } catch(e) {
    hasInstalled = false
  }
  console.log("hasInstalledOnSqlcipher: " + hasInstalled)
  return hasInstalled
}

async function hasInstalledOnCryptoPouch() {
  let hasInstalled = false
  let db = connectToCryptoPouchDb('tangerine-variables')
  try {
    const result = await db.get('encryptionType')
    if (result.value === 'cryptoPouch') {
      hasInstalled = true
    }
  } catch(e) {
    hasInstalled = false
  }
  console.log("hasInstalledOnCryptoPouch: " + hasInstalled)
  return hasInstalled
}

async function sqlcipherIsEnabled() {
  const appConfig = await getAppConfig();
  // If no encryption plugin is defined and app level encryption is not turned off, default to sqlCipher being enabled.
  return appConfig['encryptionPlugin'] === EncryptionPlugin.SqlCipher ||
    (!appConfig['encryptionPlugin'] && !appConfig['turnOffAppLevelEncryption'])
      ? true
      : false
}

async function cryptoPouchIsEnabled() {
  const appConfig = await getAppConfig();
  return appConfig['encryptionPlugin'] === EncryptionPlugin.CryptoPouch
    ? true
    : false
}

async function hasNotInstalledOnAnything() {
  return !await hasInstalledOnPouchDB() &&
    !await hasInstalledOnSqlcipher() &&
    !await hasInstalledOnCryptoPouch()
      ? true
      : false 
}

async function startCryptoPouch() {
  console.log('Starting CryptoPouch...')
  window['cryptoPouchRunning'] = true
}

async function startSqlcipher() {
  console.log('Starting SqlCipher...')
  window['sqlCipherRunning'] = true
}

@Injectable()
export class AppInit {
  constructor() {
  }

  Init() {
    return new Promise<void>(async (resolve, reject) => {
      console.log("AppInitService.init() called");
      if (window['isCordovaApp']) {
        document.addEventListener('deviceready', async () => {
          // Wait until sqlite is ready.
          while (!window['sqliteStorageFile']) {
            await sleep(1000)
          }
          // Determine if we should start an encryption plugin.
          if (
            await hasInstalledOnSqlcipher() || 
            (await sqlcipherIsEnabled() && await hasNotInstalledOnAnything())
          ) {
            await startSqlcipher()
          }
          if (
            await hasInstalledOnCryptoPouch() ||
            (await cryptoPouchIsEnabled() && await hasNotInstalledOnAnything())
          ) {
            await startCryptoPouch()
          }
          // If the above didn't start encryption, encryption won't be used.
          const appConfig = await getAppConfig();
          if (appConfig['changes_batch_size']) {
            window['changes_batch_size'] = appConfig['changes_batch_size']
          }
          await configureChcpUpdateChannel(appConfig)
          resolve()
        })
      } else {
        if (
          await hasInstalledOnCryptoPouch() ||
          (await cryptoPouchIsEnabled() && await hasNotInstalledOnAnything())
        ) {
          await startCryptoPouch()
        }
        // Enabling this setting for testing with a PWA.
        const appConfig = await getAppConfig();
        if (appConfig['changes_batch_size']) {
          window['changes_batch_size'] = appConfig['changes_batch_size']
        }
        resolve()
      }
    })
  }

}
