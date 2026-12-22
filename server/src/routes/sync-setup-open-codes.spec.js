/**
 * The editor's sync-setup screen keeps the generic and personal QR controls usable in an Open group.
 * A static test: Karma cannot read template source.
 */
const fs = require('fs')
const path = require('path')

const TEMPLATE = path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups',
  'group-sync-setup', 'group-sync-setup.component.html')

const template = () => fs.readFileSync(TEMPLATE, 'utf8')

describe('sync setup in an Open group', () => {
  it('still renders the QR card and the entry-code input', () => {
    expect(template()).toContain('qr-card')
    expect(template()).toContain('config.entryCode')
  })

  it('does not disable or grey out any code control for Open', () => {
    expect(template()).not.toMatch(/\[disabled\]="[^"]*isOpen/)
    expect(template()).not.toContain('qr-card--disabled')
    expect(template()).not.toContain('Choose Closed to use codes.')
  })

  it('shows the minted codes card in Open as well as Closed', () => {
    const line = template().split('\n').find(l => l.includes('class="codes-card"')) || ''
    expect(line).toBeTruthy()
    expect(line).not.toContain('isOpen')
  })
})

describe('sync choice in an Open group', () => {
  const NOTE = 'Confirmed users also download their own records. Unconfirmed users upload only.'

  it('shows the sync choice in Open as well as Closed', () => {
    expect(template()).not.toContain('*ngIf="!isOpen" class="closed-sync"')
    expect(template()).toContain('[(ngModel)]="syncPosture"')
  })

  it('offers sync by location only in Closed', () => {
    const line = template().split('\n').find(l => l.includes('value="full"')) || ''
    expect(line).toContain('!isOpen')
  })

  it('tells the admin what Open own records means', () => {
    expect(template()).toContain(NOTE)
  })

  it('no longer calls Open upload-only', () => {
    expect(template()).not.toContain('with or without a code. Upload-only.')
  })
})
