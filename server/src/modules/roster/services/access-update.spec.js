/**
 * The access update an applied import leaves running after it has answered: one per group, readable
 * while it runs and after it ends, and never thrown into the caller.
 */

const { startAccessUpdate, accessUpdateOf, isAccessUpdating } = require('./access-update')

const settle = () => new Promise(resolve => setImmediate(resolve))

describe('access update', () => {
  it('answers "running" at once and "done" with the result once the work ends', async () => {
    let release
    const work = () => new Promise(resolve => { release = resolve })

    const started = startAccessUpdate('g-done', work)

    expect(started).toMatchObject({ status: 'running' })
    expect(isAccessUpdating('g-done')).toBe(true)
    expect(accessUpdateOf('g-done')).toMatchObject({ status: 'running' })

    release({ accessReconcile: { written: 4 } })
    await settle()

    expect(isAccessUpdating('g-done')).toBe(false)
    expect(accessUpdateOf('g-done')).toMatchObject({ status: 'done', result: { accessReconcile: { written: 4 } } })
    expect(accessUpdateOf('g-done').finishedAt).toEqual(expect.any(Number))
  })

  it('is "failed" when a step reports a failure', async () => {
    startAccessUpdate('g-step', async () => ({ projection: { written: 1 }, accessReconcile: { failed: true, message: 'couch down' } }))
    await settle()
    expect(accessUpdateOf('g-step')).toMatchObject({ status: 'failed', result: { accessReconcile: { failed: true } } })
  })

  it('is "failed", not thrown, when the work throws', async () => {
    startAccessUpdate('g-throw', async () => { throw new Error('boom') })
    await settle()
    expect(isAccessUpdating('g-throw')).toBe(false)
    expect(accessUpdateOf('g-throw')).toMatchObject({ status: 'failed', message: 'boom' })
  })

  it('answers "none" for a group that never started one', () => {
    expect(accessUpdateOf('g-never')).toEqual({ status: 'none' })
    expect(isAccessUpdating('g-never')).toBe(false)
  })

  it('keeps groups apart', async () => {
    let release
    startAccessUpdate('g-a', () => new Promise(resolve => { release = resolve }))
    expect(isAccessUpdating('g-a')).toBe(true)
    expect(isAccessUpdating('g-b')).toBe(false)
    release({})
    await settle()
  })
})
