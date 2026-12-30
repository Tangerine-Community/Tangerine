/**
 * buildChcpConfigUrl (client/src/app/build-chcp-config-url.ts): the CHCP poll URL from serverUrl,
 * groupId and channel. Covers URL shape and trailing-slash normalisation only; the plugin is APK-only.
 */
const { buildChcpConfigUrl, resolveBuildChannel, setChcpConfigUrl, isSafeUpdateServer } = require('../../../client/src/app/build-chcp-config-url.ts')

const GROUP = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'

describe('buildChcpConfigUrl', () => {

  it('builds the releases/<channel>/apks/<group>/www/chcp.json path', () => {
    expect(buildChcpConfigUrl('https://one.example.org/', 'qa', GROUP))
      .toBe(`https://one.example.org/releases/qa/apks/${GROUP}/www/chcp.json`)
  })

  it('adds the missing trailing slash on serverUrl', () => {
    expect(buildChcpConfigUrl('https://one.example.org', 'prod', GROUP))
      .toBe(`https://one.example.org/releases/prod/apks/${GROUP}/www/chcp.json`)
  })

  it('does not double the slash when serverUrl already ends in one', () => {
    const url = buildChcpConfigUrl('https://one.example.org/', 'prod', GROUP)
    expect(url).not.toContain('org//releases')
    expect(url).toBe(`https://one.example.org/releases/prod/apks/${GROUP}/www/chcp.json`)
  })

  it('repoints to a new server purely from serverUrl (channel + group unchanged)', () => {
    const oldUrl = buildChcpConfigUrl('https://old.example.org/', 'prod', GROUP)
    const newUrl = buildChcpConfigUrl('https://new.example.org/', 'prod', GROUP)
    expect(oldUrl).toBe(`https://old.example.org/releases/prod/apks/${GROUP}/www/chcp.json`)
    expect(newUrl).toBe(`https://new.example.org/releases/prod/apks/${GROUP}/www/chcp.json`)
    expect(newUrl).not.toEqual(oldUrl)
  })
})

describe('resolveBuildChannel', () => {

  it('uses the raw channel value when present', () => {
    expect(resolveBuildChannel('qa')).toBe('qa')
  })

  it('trims surrounding whitespace and newlines', () => {
    expect(resolveBuildChannel('  qa \n')).toBe('qa')
  })

  it('falls back to prod on an empty string', () => {
    expect(resolveBuildChannel('')).toBe('prod')
    expect(resolveBuildChannel('   ')).toBe('prod')
  })

  it('falls back to prod when the read failed (null/undefined)', () => {
    expect(resolveBuildChannel(null)).toBe('prod')
    expect(resolveBuildChannel(undefined)).toBe('prod')
  })
})

describe('channel + URL together (the prod-instead-of-qa regression)', () => {

  it('a qa channel asset yields a qa release URL, never prod', () => {
    const url = buildChcpConfigUrl('https://sef.tangerinecentral.org/', resolveBuildChannel('qa'), GROUP)
    expect(url).toContain('/releases/qa/')
    expect(url).not.toContain('/releases/prod/')
    expect(url).toBe(`https://sef.tangerinecentral.org/releases/qa/apks/${GROUP}/www/chcp.json`)
  })

  it('a missing/failed channel read falls the URL back to prod', () => {
    const url = buildChcpConfigUrl('https://sef.tangerinecentral.org/', resolveBuildChannel(null), GROUP)
    expect(url).toContain('/releases/prod/')
  })
})

describe('setChcpConfigUrl', () => {
  // Same rule as the plugin's ChcpXmlConfig.mergeOptionsFromJs: only the 'config-file' option sets the address.
  function fakePlugin(builtInUrl) {
    return {
      url: builtInUrl,
      configure(options, callback) {
        if (options['config-file']) this.url = options['config-file']
        callback(null)
      }
    }
  }

  it('moves the plugin from the address built into the APK to the given one', () => {
    const plugin = fakePlugin(buildChcpConfigUrl('https://old.example.org/', 'prod', GROUP))
    const newUrl = buildChcpConfigUrl('https://new.example.org/', 'prod', GROUP)
    const callback = jest.fn()
    setChcpConfigUrl(plugin, newUrl, callback)
    expect(plugin.url).toBe(newUrl)
    expect(callback).toHaveBeenCalledWith(null)
  })
})

describe('isSafeUpdateServer', () => {
  it('accepts an https server', () => {
    expect(isSafeUpdateServer('https://one.example.org/')).toBe(true)
  })

  it('accepts http only for this computer', () => {
    expect(isSafeUpdateServer('http://localhost:8080/')).toBe(true)
    expect(isSafeUpdateServer('http://127.0.0.1/')).toBe(true)
    expect(isSafeUpdateServer('http://one.example.org/')).toBe(false)
    expect(isSafeUpdateServer('http://localhost.example.org/')).toBe(false)
  })

  it('refuses other schemes and text that is not an address', () => {
    for (const bad of ['ftp://one.example.org/', 'one.example.org', '', null, undefined]) {
      expect(isSafeUpdateServer(bad)).toBe(false)
    }
  })
})
