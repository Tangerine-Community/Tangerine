/**
 * Docs-site address for a help id; the docs site redirects each id to its page.
 * @param id stable help id, never renamed once shipped
 * @returns absolute help URL with trailing slash
 */
export function helpUrl(id: string): string {
  return `https://docs.tangerinecentral.org/help/${id}/`
}
