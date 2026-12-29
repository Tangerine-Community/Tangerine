// Build the CHCP poll URL: <serverUrl>/releases/<channel>/apks/<groupId>/www/chcp.json.
// Pure and dependency-free so server jest (ts-jest) can test it.
export function buildChcpConfigUrl(serverUrl: string, channel: string, groupId: string): string {
  const base = serverUrl.endsWith('/') ? serverUrl : serverUrl + '/'
  return base + 'releases/' + channel + '/apks/' + groupId + '/www/chcp.json'
}

// Resolve the release channel from the raw build-channel asset text; absent or blank falls back to 'prod'.
// The asset read must use XHR, not fetch (fails on file:// WebView, silently giving 'prod'); see getAsset in app-init.ts.
export function resolveBuildChannel(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim()
  return trimmed || 'prod'
}

// Set the address the update plugin polls. The plugin keeps it until the app closes.
export function setChcpConfigUrl(chcp: any, configUrl: string, callback: (error: any) => void): void {
  chcp.configure({ 'config-file': configUrl }, callback)
}

// True when app updates may come from this server: https, or http on this computer only.
export function isSafeUpdateServer(serverUrl: string | null | undefined): boolean {
  try {
    const { protocol, hostname } = new URL(serverUrl || '')
    return protocol === 'https:' || (protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(hostname))
  } catch (e) {
    return false
  }
}
