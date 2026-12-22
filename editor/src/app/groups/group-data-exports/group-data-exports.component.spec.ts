import { of, throwError } from 'rxjs'
import { GroupDataExportsComponent } from './group-data-exports.component'

/**
 * The Data exports page edits only the group's PII list. Constructed directly, not through TestBed.
 */
function makeComponent (pii = ['phone'], putFails = false, suggested = false): any {
  const calls: any = { put: [] }
  const http: any = {
    get: () => of({ pii, formIdentifiers: ['student_name'], suggested }),
    put: (url, body) => {
      calls.put.push({ url, body })
      return putFails ? throwError({ error: { code: 'INVALID_VALUE' } }) : of({ pii: body.pii })
    }
  }
  const route: any = { snapshot: { paramMap: { get: () => 'group-1' } } }
  const component: any = new GroupDataExportsComponent(http, route)
  component.calls = calls
  return component
}

describe('GroupDataExportsComponent', () => {

  it('loads the list and the inputs forms mark as PII', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    expect(c.pii).toEqual(['phone'])
    expect(c.formIdentifiers).toEqual(['student_name'])
    expect(c.ready).toBe(true)
  })

  it('adds a trimmed name once and refuses a name with a space', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    c.newField = '  first_name '
    c.addField()
    c.newField = 'first_name'
    c.addField()
    expect(c.pii).toEqual(['phone', 'first_name'])
    c.newField = 'bad name'
    c.addField()
    expect(c.pii).toEqual(['phone', 'first_name'])
    expect(c.validationError).toBeTruthy()
  })

  it('removes a name', async () => {
    const c = makeComponent(['phone', 'username'])
    await c.ngOnInit()
    c.removeField('phone')
    expect(c.pii).toEqual(['username'])
  })

  it('saves the list to the group route', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    c.newField = 'first_name'
    c.addField()
    await c.save()
    expect(c.calls.put).toEqual([{ url: '/app/group-1/settings/data-exports', body: { pii: ['phone', 'first_name'] } }])
    expect(c.statusMessage).toBeTruthy()
  })

  it('shows an error when the server refuses', async () => {
    const c = makeComponent(['phone'], true)
    await c.ngOnInit()
    await c.save()
    expect(c.validationError).toBeTruthy()
    expect(c.statusMessage).toBe('')
  })
})

describe('GroupDataExportsComponent — suggested list', () => {

  it('flags a suggested list until it is saved', async () => {
    const c = makeComponent(['first_name'], false, true)
    await c.ngOnInit()
    expect(c.suggested).toBe(true)
    await c.save()
    expect(c.suggested).toBe(false)
  })
})
