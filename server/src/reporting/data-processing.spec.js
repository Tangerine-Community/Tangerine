/**
 * `changeProcessor` dispatches on `doc.collection` alone; the integration digest is a `TangyFormResponse` with no `items`, which threw in `csv` every pass.
 * The guard lives at the dispatch point, not in `csv/index.js`: `TangyModules.hook` has no per-module catch, so one thrower skips every later subscriber.
 */
const mockHook = jest.fn()
jest.mock('../modules/index.js', () => () => ({ hook: mockHook }))
jest.mock('fs-extra', () => ({ readJson: jest.fn().mockRejectedValue(new Error('no config')) }))

const { changeProcessor } = require('./data-processing.js')

/** A source database holding exactly one document. */
function sourceDbHolding (doc) {
  return { name: 'group-test', get: jest.fn().mockResolvedValue(doc) }
}

const CHANGE = { id: 'doc-1', seq: '42-abc' }

describe('changeProcessor', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.T_PAID_ALLOWANCE = 'unlimited'
    // Stand in for `csv`: it is the `items` loop that throws, so the mock throws on the same input.
    // - `hook` takes (hookName, data) -- destructuring the FIRST argument reads the NAME string,
    // which makes `doc` undefined and every admit case pass vacuously.
    mockHook.mockImplementation(async (hookName, { doc }) => {
      for (const item of doc.items) void item
      return doc
    })
  })

  it('SKIPS a TangyFormResponse that carries no items, without reaching reportingOutputs', async () => {
    const digest = {
      _id: 'digest:School:12210301',
      collection: 'TangyFormResponse',
      form: { id: 'integration-digest' },
      type: 'integration-digest',
      contributions: {},
      rollup: {}
    }

    const result = await changeProcessor(CHANGE, sourceDbHolding(digest))

    // - `processFormResponse` SWALLOWS the throw and resolves anyway (`data-processing.js:71`),
    // so the resolution below cannot tell the fix from the bug. `mockHook` not being reached is
    // the assertion that bites.
    expect(result).toEqual({ status: 'ok', seq: '42-abc', dbName: 'group-test' })
    expect(mockHook).not.toHaveBeenCalled()
  })

  // - THE ADMIT CASE. A guard that refuses everything passes every refusal test ever written.
  it('STILL PROCESSES a real form response, items and all', async () => {
    const response = {
      _id: 'response-1',
      collection: 'TangyFormResponse',
      form: { id: 'intake' },
      items: [{ id: 'item-1', inputs: [] }]
    }

    const result = await changeProcessor(CHANGE, sourceDbHolding(response))

    expect(result).toEqual({ status: 'ok', seq: '42-abc', dbName: 'group-test' })
    expect(mockHook).toHaveBeenCalledTimes(1)
    expect(mockHook.mock.calls[0][1].doc._id).toBe('response-1')
  })

  it('STILL PROCESSES a form response whose items are empty', async () => {
    // `case.class.js` and `user-profile.class.js` both default to `[{inputs: []}]`, and an empty
    // array is iterable. Only a MISSING or non-array `items` is unprocessable.
    const emptyish = {
      _id: 'profile-1',
      collection: 'TangyFormResponse',
      form: { id: 'user-profile' },
      items: []
    }

    await changeProcessor(CHANGE, sourceDbHolding(emptyish))

    expect(mockHook).toHaveBeenCalledTimes(1)
  })

  it('leaves a non-form-response collection alone, as before', async () => {
    const other = { _id: 'location-1', collection: 'TangyFormLocations' }

    const result = await changeProcessor(CHANGE, sourceDbHolding(other))

    expect(result).toEqual({ status: 'ok', seq: '42-abc', dbName: 'group-test' })
    expect(mockHook).not.toHaveBeenCalled()
  })
})
