/**
 * The toolbar greeting must be one text binding, not an *ngIf/else pair of views (swaps left stale text behind).
 * Karma cannot read template source; this reads it.
 */
const fs = require('fs')
const path = require('path')

const html = fs.readFileSync(path.join(__dirname, '../../client/src/app/app.component.html'), 'utf8')
const span = (html.match(/<span class="tangy-app-greeting"[^>]*>([\s\S]*?)<\/span>/) || [])[1]

test('the toolbar greeting is in the template', () => {
  expect(span).toBeDefined()
})

test('the greeting holds no views that could pile up: no ng-container, ng-template or *ngIf inside', () => {
  expect(span).not.toMatch(/<ng-container|<ng-template|\*ngIf|\*ngFor|\[ngSwitch/)
  expect(span).not.toMatch(/</)
})

test('the greeting still shows the header text, or Welcome and the username', () => {
  expect(span).toMatch(/headerText/)
  expect(span).toMatch(/'Welcome'/)
  expect(span).toMatch(/username/)
})
