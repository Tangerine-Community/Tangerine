/**
 * A form's alternative template is admin-written markup evaluated as a template literal into the player's
 * container, with `formResponse`, `response` and `this.response` in scope. The response came from a device
 * or an upload, so the template sees an HTML-escaped copy (run-5 #4, #5); other component members come
 * through unchanged.
 */
const { escapeDocForMarkup } = require('./escape-doc-for-markup')

function fillAltTemplate (component, templateMarkup, rawResponse, ResponseModel) {
  const doc = escapeDocForMarkup(rawResponse)
  const formResponse = doc ? new ResponseModel(doc) : ''
  const response = formResponse
  const view = Object.create(component, { response: { value: doc } })
  ;(function () { eval(`this.container.nativeElement.innerHTML = \`${templateMarkup}\``) }).call(view)
}

module.exports = { fillAltTemplate }
