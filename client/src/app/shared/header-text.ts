/**
 * The toolbar text that replaces "Welcome <username>" inside a form, set via `T.SetHeaderText(text)`.
 * Empty text falls back to Welcome; cleaning keeps the toolbar one plain line.
 */
const MAX_LENGTH = 80

export function cleanHeaderText(text: unknown): string {
  if (typeof text !== 'string' && typeof text !== 'number') return ''
  return String(text)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH)
}

/** The header text a `change` or `location-list-loaded` event carries, or null if it is not a location's. */
export function headerTextFromEvent(event: any): string | null {
  const target = event && event.target
  if (!target || target.tagName !== 'TANGY-LOCATION') return null
  if (!Array.isArray(target.value)) return ''
  // Bottom level of the list only; an unselected level is stored as `value: ''`.
  const bottom = target.value[target.value.length - 1]
  return bottom && bottom.value ? cleanHeaderText(bottom.label) : ''
}

/**
 * The toolbar text across a navigation: every navigation clears it, but a cancelled exit
 * (CanDeactivate runs after NavigationStart) must restore it.
 */
export class HeaderText {
  app = ''
  location = ''
  private beforeNavigation: { app: string, location: string } | null = null

  get text(): string {
    return this.app || this.location
  }

  navigationStarted() {
    this.beforeNavigation = { app: this.app, location: this.location }
    this.app = ''
    this.location = ''
  }

  navigationCancelled() {
    if (this.beforeNavigation) {
      this.app = this.beforeNavigation.app
      this.location = this.beforeNavigation.location
    }
    this.beforeNavigation = null
  }

  navigationEnded() {
    this.beforeNavigation = null
  }
}
