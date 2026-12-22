const { liveClassOf, parseArgs, checkAccountGate, checkProjection, manifest, settleReconcile, keepNew, teachersWithUsage, studentsWithKitEvals, needsProvision, refreshSnapshot } = require('./demo-kit')

describe('demo-kit parseArgs', () => {
  it('defaults to 50 teachers, 20 coaches, seed 1, dry run', () => {
    expect(parseArgs(['group-t', 'group-c'])).toEqual({
      teachGroup: 'group-t', coachGroup: 'group-c', teachers: 50, coaches: 20, seed: 1, write: false, out: '.', continue: false
    })
  })

  it('--continue is a flag that defaults to off', () => {
    expect(parseArgs(['g1', 'g2', '--continue', '--write'])).toMatchObject({ continue: true, write: true })
    expect(parseArgs(['g1', 'g2', '--write']).continue).toBe(false)
  })

  it('reads --teachers --coaches --seed --write --out in any position', () => {
    const o = parseArgs(['--teachers', '5', 'group-t', '--coaches', '1', 'group-c', '--seed', '7', '--write', '--out', '/tmp/x'])
    expect(o).toMatchObject({ teachGroup: 'group-t', coachGroup: 'group-c', teachers: 5, coaches: 1, seed: 7, write: true, out: '/tmp/x' })
  })

  it('throws the usage text when a group id is missing', () => {
    expect(() => parseArgs([])).toThrow(/usage: node/)
    expect(() => parseArgs(['group-t'])).toThrow(/usage: node/)
    expect(() => parseArgs(['--write'])).toThrow(/usage: node/)
  })

  it('throws usage for a zero, negative, non-numeric or missing count, an unknown flag, or an unsafe group id', () => {
    for (const bad of [['--teachers', '0'], ['--coaches', '-1'], ['--teachers', 'abc'], ['--seed', '1.5'], ['--teachers'], ['--bogus']]) {
      expect(() => parseArgs(['group-t', 'group-c', ...bad])).toThrow(/usage: node/)
    }
    expect(() => parseArgs(['group-t/../x', 'group-c'])).toThrow(/usage: node/)
  })
})

describe('demo-kit run guards', () => {
  it('the refusal gate continues only on a 404', () => {
    expect(() => checkAccountGate(404, 'teacher_01', 'g')).not.toThrow()
    expect(() => checkAccountGate(200, 'teacher_01', 'g')).toThrow(/already exists/)
    for (const status of [401, 403, 500, 502, 0, undefined]) {
      expect(() => checkAccountGate(status, 'teacher_01', 'g')).toThrow(new RegExp(`http ${status}`))
    }
  })

  it('project-placements must have written something and finished its reconcile', () => {
    expect(() => checkProjection({ ok: true, written: 500, accessReconcile: { failed: false } })).not.toThrow()
    expect(() => checkProjection({ ok: true, written: 500 })).not.toThrow()
    expect(() => checkProjection({ ok: true, written: 0 })).toThrow(/written 0/)
    expect(() => checkProjection({ ok: true })).toThrow(/written undefined/)
    // a reconcile failure is settled separately (settleReconcile); a stopped run being finished may legitimately move nobody
    expect(() => checkProjection({ ok: true, written: 0 }, { allowZero: true })).not.toThrow()
    expect(() => checkProjection({ ok: true }, { allowZero: true })).toThrow(/written undefined/)
  })

  describe('settleReconcile', () => {
    const fake = (...answers) => { const calls = []; const f = async (dryRun) => { calls.push(dryRun); return answers.shift() }; f.calls = calls; return f }
    it('continues when a dry-run reconcile finds nothing drifted, and says why', async () => {
      const r = fake({ drifted: [] }); const log = jest.fn()
      await settleReconcile(r, 'Document update conflict.', log)
      expect(r.calls).toEqual([true])
      expect(log).toHaveBeenCalledWith('access reconcile verified clean after: Document update conflict.')
    })
    it('applies once and re-verifies when something drifted', async () => {
      const r = fake({ drifted: ['u1'] }, { written: 1 }, { drifted: [] })
      await settleReconcile(r, 'boom', jest.fn())
      expect(r.calls).toEqual([true, false, true])
    })
    it('throws when it is still drifted after the apply', async () => {
      const r = fake({ drifted: ['u1'] }, { written: 1 }, { drifted: ['u1'] })
      await expect(settleReconcile(r, 'boom', jest.fn())).rejects.toThrow(/still drifted/)
    })
    it('does not read an absent drifted list as clean', async () => {
      const r = fake({}, {}, {})
      await expect(settleReconcile(r, 'boom', jest.fn())).rejects.toThrow(/still drifted/)
    })
  })

  it('teachersWithUsage names the planned teachers who already have demo-kit usage logs', () => {
    const doc = (createdBy, extra) => ({ _id: Math.random().toString(), type: 'usage-log', demoSeed: 'demo-kit', createdBy, ...extra })
    const existing = [doc('p1'), doc('p1'), doc('p3'), doc('p9'), doc('p2', { demoSeed: 'other' }), doc('p2', { type: 'student-log' }), { _id: 'x' }]
    expect([...teachersWithUsage(existing, ['p1', 'p2', 'p3', 'p4'])].sort()).toEqual(['p1', 'p3'])
    expect(teachersWithUsage([], ['p1']).size).toBe(0)
  })

  it('studentsWithKitEvals keys a student+form by a kit log, or a log whose response is a kit response', () => {
    const log = (studentId, curriculumId, extra, rid) => ({ studentId, curriculumId, ...extra, items: [{ inputs: [{ name: 'sourceResponseId', value: rid }] }] })
    const responses = new Map([['r-kit', { demoSeed: 'demo-kit' }], ['r-real', {}]])
    const keys = studentsWithKitEvals([
      log('s1', 'F', { demoSeed: 'demo-kit' }, 'r-real'), // kit log
      log('s2', 'F', {}, 'r-kit'), // tablet rewrote the log; the response still says kit
      log('s3', 'F', {}, 'r-real'), // real
      log('s4', 'G', { demoSeed: 'other' }, 'r-missing')
    ], responses)
    expect([...keys].sort()).toEqual(['s1|F', 's2|F'])
  })

  it('needsProvision leaves only a clean account of this profile alone', () => {
    const clean = { userProfileId: 'p1', active: true, mustChangePassword: false }
    expect(needsProvision(clean, 'p1')).toBe(false)
    expect(needsProvision(undefined, 'p1')).toBe(true)
    expect(needsProvision(null, 'p1')).toBe(true)
    expect(needsProvision({ ...clean, mustChangePassword: true }, 'p1')).toBe(true)
    expect(needsProvision({ userProfileId: 'p1', active: true }, 'p1')).toBe(true)
    expect(needsProvision({ ...clean, userProfileId: 'p2' }, 'p1')).toBe(true)
    expect(needsProvision({ ...clean, active: false }, 'p1')).toBe(true)
    expect(needsProvision({ userProfileId: 'p1', mustChangePassword: false }, 'p1')).toBe(true)
  })

  describe('refreshSnapshot', () => {
    it('does nothing in a dry run, and says so', async () => {
      const refresh = jest.fn(); const log = jest.fn()
      await refreshSnapshot({ write: false, refresh, log })
      expect(refresh).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('would refresh integration location snapshot'))
    })
    it('refreshes on --write and logs the outcome', async () => {
      for (const outcome of ['updated', 'unchanged']) {
        const refresh = jest.fn().mockResolvedValue({ outcome }); const log = jest.fn()
        await refreshSnapshot({ write: true, refresh, log })
        expect(refresh).toHaveBeenCalledTimes(1)
        expect(log).toHaveBeenCalledWith(expect.stringContaining(outcome))
      }
    })
    it('notes and continues when the integration module is not enabled (no marker)', async () => {
      const log = jest.fn()
      await refreshSnapshot({ write: true, refresh: async () => ({ outcome: 'absent' }), log })
      expect(log).toHaveBeenCalledWith(expect.stringContaining('not enabled'))
    })
    it('lets a failure fail the run', async () => {
      await expect(refreshSnapshot({ write: true, refresh: async () => { throw new Error('no list file') }, log: jest.fn() })).rejects.toThrow('no list file')
    })
  })

  it('keepNew drops items whose id already exists and counts them', () => {
    const items = [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }]
    expect(keepNew(items, new Set(['b']), (d) => d._id)).toEqual({ fresh: [{ _id: 'a' }, { _id: 'c' }], skipped: 1 })
    expect(keepNew(items, new Set(), (d) => d._id).skipped).toBe(0)
    const pairs = [{ log: { _id: 'l1' } }, { log: { _id: 'l2' } }]
    expect(keepNew(pairs, new Set(['l1']), (p) => p.log._id).fresh).toEqual([{ log: { _id: 'l2' } }])
  })

  it('the manifest says whether the run was partial and lists the ids written so far', () => {
    const m = manifest({ teach: 't', coach: 'c', seed: 1, now: 5, written: { 'usage-log': ['a'] }, partial: true })
    expect(m).toEqual({ teach: 't', coach: 'c', seed: 1, at: 5, partial: true, written: { 'usage-log': ['a'] } })
    expect(manifest({ teach: 't', coach: 'c', seed: 1, now: 5, written: {}, partial: false }).partial).toBe(false)
  })
})

describe('demo-kit liveClassOf', () => {
  const klass = (id, over = {}) => Object.assign({ _id: id, groupNodeId: 'g1', teacherProfileIds: ['p1'] }, over)
  it.each([['archive'], ['archived']])('skips a class archived by %s', (flag) => {
    expect(liveClassOf([klass('old', { [flag]: true }), klass('new')], { _id: 'p1' }, 'g1')._id).toBe('new')
  })
  it('ADMIT: returns the unarchived class of that teacher in that group node', () => {
    expect(liveClassOf([klass('c1')], { _id: 'p1' }, 'g1')._id).toBe('c1')
    expect(liveClassOf([klass('c1')], { _id: 'p2' }, 'g1')).toBeUndefined()
  })
})

// Owner, 2026-11-13: the roster API is served under /api/v1 only; the unversioned path answers 404.
describe('demo-kit calls the roster API under /api/v1', () => {
  it('has no request to the unversioned /api/<group>/roster path', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, 'demo-kit.js'), 'utf8')
    expect(src).not.toMatch(/\/api\/\$\{[^}]+\}\/roster/)
    expect(src).toMatch(/\/api\/v1\/\$\{[^}]+\}\/roster/)
  })
})
