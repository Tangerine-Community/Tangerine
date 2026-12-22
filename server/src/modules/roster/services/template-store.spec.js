const {
  templateDocId, fingerprint, containsTemplateListItem, validateTemplate, putTemplate, requireTemplate
} = require('./template-store')

const FORM = 'student-registration'

const uploaded = (over = {}) => Object.assign({
  form: { id: FORM },
  collection: 'TangyFormResponse',
  items: [{ inputs: [{ name: 'student_name', value: '' }] }],
  createdBy: 'profile-of-whoever-ran-the-addon',
  deviceId: 'THEIR-TABLET',
  location: { School: 'their-school' }
}, over)

const fakeDb = (initial) => {
  let stored = initial
  return {
    get: async (id) => {
      if (id !== templateDocId(FORM) || !stored) { const e = new Error('missing'); e.status = 404; throw e }
      return stored
    },
    put: async (doc) => { stored = Object.assign({}, doc, { _rev: '2-x' }); return { ok: true } },
    read: () => stored
  }
}

describe('validateTemplate', () => {
  it('accepts a well-formed response and strips the author\'s provenance', () => {
    const result = validateTemplate(FORM, uploaded())
    expect(result.ok).toBe(true)
    expect(result.template.createdBy).toBeUndefined()
    expect(result.template.deviceId).toBeUndefined()
    // Every imported record takes its location from its row, never from whoever generated the template.
    expect(result.template.location).toBeUndefined()
    expect(result.template.items[0].inputs[0].name).toBe('student_name')
  })

  it('refuses a template for a different form', () => {
    // Otherwise a student import is silently built on some other form's shape.
    expect(validateTemplate(FORM, uploaded({ form: { id: 'class-registration' } })))
      .toMatchObject({ ok: false, code: 'TEMPLATE_FORM_MISMATCH' })
  })

  it('refuses a response with items but no inputs', () => {
    // That is exactly what a form nobody navigated looks like -- every record would be blank.
    expect(validateTemplate(FORM, uploaded({ items: [{ inputs: [] }] })))
      .toMatchObject({ ok: false, code: 'TEMPLATE_NO_INPUTS' })
  })

  it('refuses an empty or malformed payload', () => {
    expect(validateTemplate(FORM, uploaded({ items: [] }))).toMatchObject({ ok: false, code: 'TEMPLATE_EMPTY' })
    expect(validateTemplate(FORM, null)).toMatchObject({ ok: false, code: 'TEMPLATE_MALFORMED' })
    expect(validateTemplate(FORM, [])).toMatchObject({ ok: false, code: 'TEMPLATE_MALFORMED' })
  })

  it('REFUSES a payload carrying templateListItem, at any depth', () => {
    // It is eval'd on the device. Refused rather than stripped: it has no business in a form response,
    // so its presence is treated as hostile.
    expect(containsTemplateListItem({ a: { b: [{ templateListItem: 'x' }] } })).toBe(true)
    expect(validateTemplate(FORM, uploaded({ items: [{ inputs: [{ name: 'n', templateListItem: '${x}' }] }] })))
      .toMatchObject({ ok: false, code: 'TEMPLATE_LIST_ITEM_REFUSED' })
  })

  it('does not see templateListItem where there is none', () => {
    expect(containsTemplateListItem(uploaded())).toBe(false)
  })
})

describe('fingerprint', () => {
  it('changes when the form markup changes', () => {
    expect(fingerprint({ formHtml: '<a>', releaseUuid: 'r1' }))
      .not.toBe(fingerprint({ formHtml: '<a><b>', releaseUuid: 'r1' }))
  })

  it('changes when the release changes', () => {
    // A formId-only key misses a release whose widgets differ.
    expect(fingerprint({ formHtml: '<a>', releaseUuid: 'r1' }))
      .not.toBe(fingerprint({ formHtml: '<a>', releaseUuid: 'r2' }))
  })
})

describe('putTemplate', () => {
  it('stores a validated template', async () => {
    const db = fakeDb(null)
    const result = await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    expect(result.outcome).toBe('created')
    expect(db.read().formId).toBe(FORM)
    expect(db.read().template.createdBy).toBeUndefined()
  })

  it('is unchanged on an identical re-upload', async () => {
    const db = fakeDb(null)
    await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    const rev = db.read()._rev
    const again = await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    expect(again.outcome).toBe('unchanged')
    expect(db.read()._rev).toBe(rev)
  })

  it('updates when the form markup has drifted', async () => {
    const db = fakeDb(null)
    await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    const drifted = await putTemplate(db, FORM, uploaded(), { formHtml: '<a><phone>', releaseUuid: 'r1' })
    expect(drifted.outcome).toBe('updated')
  })

  // This is the live bug: templates were stored before `optionsByInput` existed, the form markup had not
  // changed since, and so the only route to add options reported `unchanged` and threw them away. Without
  // this the mapping screen can never offer a dropdown for a form that was stored even once.
  it('updates when only the options have changed, so an existing template can gain them', async () => {
    const db = fakeDb(null)
    await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    expect(db.read().optionsByInput).toEqual({})

    const gained = await putTemplate(db, FORM, uploaded(), {
      formHtml: '<a>',
      releaseUuid: 'r1',
      options: { gender: [{ value: '1', label: 'Mwanamke' }, { value: '0', label: 'Mwaname' }] }
    })

    expect(gained.outcome).toBe('updated')
    expect(db.read().optionsByInput.gender).toEqual([
      { value: '1', label: 'Mwanamke' }, { value: '0', label: 'Mwaname' }
    ])
  })

  it('is still unchanged when the options are identical too', async () => {
    const db = fakeDb(null)
    const options = { gender: [{ value: '1', label: 'Mwanamke' }] }
    await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1', options })
    const rev = db.read()._rev
    const again = await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1', options })
    expect(again.outcome).toBe('unchanged')
    expect(db.read()._rev).toBe(rev)
  })

  it('throws a bad-request error for an invalid upload', async () => {
    await expect(putTemplate(fakeDb(null), FORM, uploaded({ form: { id: 'other' } })))
      .rejects.toMatchObject({ code: 'TEMPLATE_FORM_MISMATCH', badRequest: true })
  })
})

describe('requireTemplate', () => {
  it('returns the stored template', async () => {
    const db = fakeDb(null)
    await putTemplate(db, FORM, uploaded(), { formHtml: '<a>', releaseUuid: 'r1' })
    expect((await requireTemplate(db, FORM)).formId).toBe(FORM)
  })

  it('says what to do when there is none, instead of inventing a shape', async () => {
    await expect(requireTemplate(fakeDb(null), FORM))
      .rejects.toMatchObject({ code: 'TEMPLATE_MISSING', badRequest: true })
  })
})
