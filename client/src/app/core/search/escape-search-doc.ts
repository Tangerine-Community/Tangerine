// Returns a copy of `searchDoc` with every string escaped, since templates are assigned to innerHTML and
// the values may have synced from another device. The one copy lives in shared/html/escape-doc-for-markup.js.
export { escapeDocForMarkup as escapeSearchDocForMarkup } from '../../../../../shared/html/escape-doc-for-markup'
