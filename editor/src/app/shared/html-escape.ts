/**
 * Text that a lower-trust writer controls (a group label, a location-list name, a route parameter)
 * must never be parsed as markup in the editor, because the editor runs as whoever is viewing it,
 * often the site admin. See security audit run-2, editor client.
 */

// Escape a value for an HTML text node or a quoted attribute. The one copy lives in
// shared/html/escape-html.js, which the client search results also use (audit run-3 #36).
export { escapeHtml } from '../../../../shared/html/escape-html'

// Breadcrumb titles legitimately carry <t-lang> and simple inline formatting. The allow-list now
// lives in shared/html/clean-title-html.js, the one copy the client's case-management screens also
// use (audit run-3 #34). Re-exported so editor imports stay as they were.
export { cleanTitleHtml } from '../../../../shared/html/clean-title-html'
