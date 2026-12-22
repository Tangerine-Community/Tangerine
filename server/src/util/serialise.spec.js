/**
 * One per-key queue, `createSerializer`: keeps order and adds a deadline. A caller waiting too long gets 503 "busy, nothing changed";
 * one whose own task runs too long gets 504 "may not have finished". It lives in repo-root `shared/` because the integration worker image copies `shared/` only.
 */
const fs = require('fs')
const path = require('path')
const create = (opts) => require('../../../shared/util/serialise.js').createSerializer(opts)

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const gate = () => { let open; const p = new Promise(resolve => { open = resolve }); return { p, open } }

describe('createSerializer', () => {
  it('runs tasks on one key one at a time, in order, and hands back each result', async () => {
    const run = create()
    const log = []
    const task = (name, ms) => async () => { log.push(`start ${name}`); await sleep(ms); log.push(`end ${name}`); return name }
    const results = await Promise.all([run('g', task('a', 15)), run('g', task('b', 1)), run('g', task('c', 1))])
    expect(results).toEqual(['a', 'b', 'c'])
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
  })

  it('runs different keys at the same time', async () => {
    const run = create()
    const a = gate()
    const first = run('g1', () => a.p)
    expect(await run('g2', async () => 'not blocked')).toBe('not blocked')
    a.open('done')
    expect(await first).toBe('done')
  })

  it('a failed task rejects its own caller only; the next task on the key still runs', async () => {
    const run = create()
    const failed = run('g', async () => { throw Object.assign(new Error('boom'), { status: 409 }) })
    const next = run('g', async () => 'ran')
    await expect(failed).rejects.toMatchObject({ status: 409 })
    expect(await next).toBe('ran')
  })

  it('a caller that waits past the deadline is told busy (503), and its task never runs later', async () => {
    const run = create({ timeoutMs: 20 })
    const held = gate()
    const first = run('g', () => held.p).catch(e => e) // also past the deadline (504); covered by the next test
    let ran = false
    const waiting = run('g', async () => { ran = true })
    await expect(waiting).rejects.toMatchObject({ status: 503, code: 'BUSY' })
    await expect(waiting).rejects.toThrow(/try again/i)
    held.open('first')
    await first.catch(() => {})
    await sleep(5)
    expect(ran).toBe(false)
  })

  it('a task that runs past the deadline answers its caller (504) instead of holding it', async () => {
    const run = create({ timeoutMs: 20 })
    const held = gate()
    await expect(run('g', () => held.p)).rejects.toMatchObject({ status: 504, code: 'TIMEOUT' })
    held.open()
  })

  it('the next task still waits for a slow one to really finish -- never two at once on a key', async () => {
    const run = create({ timeoutMs: 20 })
    const held = gate()
    let running = 0
    let overlap = false
    const slow = run('g', async () => { running++; await held.p; running-- })
    await slow.catch(() => {})
    setTimeout(() => held.open(), 5)
    await run('g', async () => { if (running) overlap = true }).catch(() => {})
    await sleep(10)
    expect(overlap).toBe(false)
    expect(await run('g', async () => 'after')).toBe('after')
  })

  it('forgets a key once its queue is empty', async () => {
    const run = create()
    await run('g1', async () => 1)
    await run('g2', async () => { throw new Error('x') }).catch(() => {})
    await sleep(0)
    expect(run.pending()).toBe(0)
  })

  it('has a deadline by default', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../shared/util/serialise.js'), 'utf8')
    expect(src).toMatch(/timeoutMs\s*=\s*\d+/)
  })
})

describe('the integration pipeline uses the shared queue', () => {
  const pipeline = path.join(__dirname, '../modules/integration/container/lib/pipeline.js')
  it('has no queue of its own', () => {
    const src = fs.readFileSync(pipeline, 'utf8')
    expect(src).toMatch(/require\('[./]*shared\/util\/serialise\.js'\)/)
    expect(src).not.toMatch(/const tails = new Map\(\)/)
  })
  it('still exports createSerializer for action.js', () => {
    expect(typeof require(pipeline).createSerializer).toBe('function')
  })
})
