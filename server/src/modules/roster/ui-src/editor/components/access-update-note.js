import { LitElement, html } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { waitForAccessUpdate } from '../lib/api.js'

/**
 * The sentence shown for an access update in each state.
 *
 * @param {{status: string, result?: object, message?: string}} update
 * @returns {string}
 */
export function accessUpdateText (update) {
  const status = (update && update.status) || 'none'
  if (status === 'running') return 'Import done — updating access in the background. Tablets get these changes on their next sync after this finishes.'
  if (status === 'done') return 'Access updated. Tablets get these changes on their next sync.'
  if (status === 'failed') {
    const failedStep = Object.values(update.result || {}).find(step => step && step.failed)
    const reason = update.message || (failedStep && failedStep.message) || 'unknown error'
    return `Import done, but updating access failed (${reason}). Use “Delivery to teachers” on the Students tab to recompute it.`
  }
  return 'Import done. The server no longer knows how the access update went; use “Delivery to teachers” on the Students tab to check.'
}

/**
 * Shows the access update an applied import started, follows it until it ends, then fires
 * `access-update-finished` with the final update.
 */
class AccessUpdateNote extends LitElement {
  static get properties () {
    return { accessUpdate: { type: Object } }
  }

  static get styles () {
    return [sharedStyles]
  }

  updated (changed) {
    if (!changed.has('accessUpdate')) return
    this.finished = null
    if (this.accessUpdate && this.accessUpdate.status === 'running' && !this.following) this.follow()
  }

  async follow () {
    this.following = true
    try {
      this.finished = await waitForAccessUpdate()
    } catch (error) {
      this.finished = { status: 'failed', message: error.message }
    } finally {
      this.following = false
    }
    this.requestUpdate()
    this.dispatchEvent(new CustomEvent('access-update-finished', { detail: this.finished, bubbles: true, composed: true }))
  }

  render () {
    const shown = this.finished || this.accessUpdate
    const status = (shown && shown.status) || 'none'
    return html`<div class="note ${status === 'failed' ? 'note--warn' : ''}" role="status">${accessUpdateText(shown)}</div>`
  }
}

window.customElements.define('roster-access-update-note', AccessUpdateNote)
