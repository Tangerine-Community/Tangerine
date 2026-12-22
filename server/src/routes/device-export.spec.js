const { EXPORT_COLUMNS, toCsv, rowsFrom, readPaged, buildCsv } = require('./device-export.js')

describe('device export allow-list', () => {
  it('emits exactly the 23 allow-listed columns, in order', () => {
    expect(EXPORT_COLUMNS).toEqual([
      'device_id', 'user_profile_id', 'username',
      'app_version', 'app_tag', 'android_version', 'browser_version', 'webview_version',
      'last_sync', 'last_access', 'trust_state', 'device_locked',
      'roster', 'import_run_id',
      'upload_own_records', 'sync_direction', 'locations', 'upload_collected_at',
      'record_count', 'roster_assignments', 'participants_per_assignment',
      'personal_code_state', 'personal_code_used_at'
    ])
  })

  it('never emits a field outside the allow-list, even when the source doc carries it', () => {
    const rows = [{
      device_id: 'd1',
      username: 'teacher01',
      registrationToken: 'PLAINTEXT-SECRET',
      apiSyncCredential: 'ANOTHER-SECRET'
    }]
    const csv = toCsv(rows)
    expect(csv).not.toContain('PLAINTEXT-SECRET')
    expect(csv).not.toContain('ANOTHER-SECRET')
    expect(csv).not.toContain('registrationToken')
    expect(csv).toContain('teacher01')
  })
})

describe('device export rows', () => {
  const device = {
    deviceId: 'dev-1',
    locked: true,
    inventory: { appVersion: 'uuid-abc', androidVersion: '11', lastSeen: 1700000000000 },
    authorizedUsers: [
      { userProfileId: 'p1', username: 'teacher01', syncCreatedByMe: true, syncScope: [], lastAccessAt: 1699000000000 },
      { userProfileId: 'p2', username: 'teacher02', syncCreatedByMe: false, syncScope: [] }
    ]
  }

  it('emits one row per authorized user, not one per device', () => {
    const rows = rowsFrom([device])
    expect(rows.map(r => r.username)).toEqual(['teacher01', 'teacher02'])
    expect(rows.every(r => r.device_id === 'dev-1')).toBe(true)
  })

  it('reports device_locked once per user of a locked device', () => {
    expect(rowsFrom([device]).map(r => r.device_locked)).toEqual([true, true])
  })

  it('distinguishes the three states of upload_own_records', () => {
    const d = { deviceId: 'd', authorizedUsers: [
      { userProfileId: 'a', syncCreatedByMe: true },
      { userProfileId: 'b', syncCreatedByMe: false },
      { userProfileId: 'c' }
    ] }
    expect(rowsFrom([d]).map(r => r.upload_own_records)).toEqual([true, false, ''])
  })

  it('emits the three syncScope columns in matching order', () => {
    const d = { deviceId: 'd', authorizedUsers: [{
      userProfileId: 'a',
      syncScope: [
        { path: 'school-1', direction: 'two-way', collectedAt: true },
        { path: 'school-2', direction: 'upload' }
      ]
    }] }
    const [row] = rowsFrom([d])
    expect(row.locations).toBe('school-1;school-2')
    expect(row.sync_direction).toBe('two-way;upload')
    expect(row.upload_collected_at).toBe('true;false')
  })
})

describe('device export inventory and trust columns', () => {
  it('reads the version columns from the device inventory', () => {
    const d = { deviceId: 'd', inventory: { appVersion: 'uuid-abc', androidVersion: '11', browserVersion: '120', webviewVersion: '118' }, authorizedUsers: [{ userProfileId: 'a' }] }
    const [row] = rowsFrom([d])
    expect(row.app_version).toBe('uuid-abc')
    expect(row.android_version).toBe('11')
    expect(row.browser_version).toBe('120')
    expect(row.webview_version).toBe('118')
  })

  it('resolves app_tag from the release whose buildId matches the appVersion', () => {
    const d = { deviceId: 'd', inventory: { appVersion: 'uuid-abc' }, authorizedUsers: [{ userProfileId: 'a' }] }
    const [row] = rowsFrom([d], { tagByBuildId: new Map([['uuid-abc', 'v3.50.2']]) })
    expect(row.app_tag).toBe('v3.50.2')
  })

  it('leaves app_tag empty when no release matches, rather than echoing the build id', () => {
    const d = { deviceId: 'd', inventory: { appVersion: 'uuid-unknown' }, authorizedUsers: [{ userProfileId: 'a' }] }
    const [row] = rowsFrom([d], { tagByBuildId: new Map() })
    expect(row.app_tag).toBe('')
  })

  it('emits last_sync and last_access as ISO timestamps', () => {
    const d = { deviceId: 'd', inventory: {}, authorizedUsers: [{ userProfileId: 'a', lastAccessAt: 1699000000000 }] }
    const [row] = rowsFrom([d], { syncByUser: new Map([['a', 1700000000000]]) })
    expect(row.last_sync).toBe('2023-11-14T22:13:20.000Z')
    expect(row.last_access).toBe('2023-11-03T08:26:40.000Z')
  })

  it('reads last_sync from the per-user stamp, never from the device inventory', () => {
    const d = { deviceId: 'd', inventory: { lastSeen: 1700000000000 }, authorizedUsers: [{ userProfileId: 'a' }] }
    expect(rowsFrom([d])[0].last_sync).toBe('')
    expect(rowsFrom([d], { syncByUser: new Map([['a', 1600000000000]]) })[0].last_sync).toBe('2020-09-13T12:26:40.000Z')
  })

  it('gives two users of one device their own last_sync', () => {
    const d = { deviceId: 'd', inventory: { lastSeen: 1700000000000 }, authorizedUsers: [{ userProfileId: 'a' }, { userProfileId: 'b' }] }
    const rows = rowsFrom([d], { syncByUser: new Map([['a', 1700000000000], ['b', 1600000000000]]) })
    expect(rows.map(r => r.last_sync)).toEqual(['2023-11-14T22:13:20.000Z', '2020-09-13T12:26:40.000Z'])
  })

  it('leaves last_sync empty for a user that has never synced', () => {
    const d = { deviceId: 'd', inventory: { lastSeen: 1700000000000 }, authorizedUsers: [{ userProfileId: 'a' }, { userProfileId: 'b' }] }
    const rows = rowsFrom([d], { syncByUser: new Map([['a', 1700000000000]]) })
    expect(rows.map(r => r.last_sync)).toEqual(['2023-11-14T22:13:20.000Z', ''])
  })

  it('carries the per-user trust state', () => {
    const d = { deviceId: 'd', authorizedUsers: [{ userProfileId: 'a', trustState: 'trusted' }] }
    expect(rowsFrom([d])[0].trust_state).toBe('trusted')
  })
})

describe('device export per-user enrichment', () => {
  const device = { deviceId: 'd', authorizedUsers: [{ userProfileId: 'p1' }] }

  it('carries the roster, count and code columns supplied for that user', () => {
    const byUser = new Map([['p1', {
      roster: true,
      importRunId: 'run-7',
      recordCount: 42,
      rosterAssignments: 3,
      participantsPerAssignment: 90,
      personalCodeState: 'used',
      personalCodeUsedAt: 1699000000000
    }]])
    const [row] = rowsFrom([device], { byUser })
    expect(row.roster).toBe(true)
    expect(row.import_run_id).toBe('run-7')
    expect(row.record_count).toBe(42)
    expect(row.roster_assignments).toBe(3)
    expect(row.participants_per_assignment).toBe(90)
    expect(row.personal_code_state).toBe('used')
    expect(row.personal_code_used_at).toBe('2023-11-03T08:26:40.000Z')
  })

  it('reports zero counts and no code for a user with no enrichment', () => {
    const [row] = rowsFrom([device], { byUser: new Map() })
    expect(row.roster).toBe(false)
    expect(row.record_count).toBe(0)
    expect(row.roster_assignments).toBe(0)
    expect(row.participants_per_assignment).toBe(0)
    expect(row.personal_code_state).toBe('none')
    expect(row.personal_code_used_at).toBe('')
  })
})

describe('paged reads', () => {
  /**
   * A database stub holding `total` documents, recording every allDocs call it is given.
   */
  function stubDb (total) {
    const docs = Array.from({ length: total }, (_, i) => ({ _id: `doc-${String(i).padStart(4, '0')}` }))
    const calls = []
    return {
      calls,
      allDocs: async (options) => {
        calls.push(options)
        let pool = docs
        if (options.startkey) { pool = pool.filter(d => d._id >= options.startkey) }
        const rows = pool.slice(0, options.limit).map(d => ({ id: d._id, doc: d }))
        return { rows, total_rows: total }
      }
    }
  }

  it('never issues an unbounded allDocs', async () => {
    const db = stubDb(250)
    await readPaged(db, 100)
    expect(db.calls.length).toBeGreaterThan(1)
    expect(db.calls.every(c => typeof c.limit === 'number' && c.limit > 0)).toBe(true)
  })

  it('returns every document exactly once across pages', async () => {
    const db = stubDb(250)
    const docs = await readPaged(db, 100)
    expect(docs.length).toBe(250)
    expect(new Set(docs.map(d => d._id)).size).toBe(250)
  })

  it('stops after the last page rather than looping on a short page', async () => {
    const db = stubDb(150)
    await readPaged(db, 100)
    expect(db.calls.length).toBe(2)
  })

  it('reads a single page when the database is smaller than the page size', async () => {
    const db = stubDb(10)
    expect((await readPaged(db, 100)).length).toBe(10)
    expect(db.calls.length).toBe(1)
  })
})

describe('buildCsv', () => {
  function deps () {
    const viewCalls = []
    const stampCalls = []
    return {
      viewCalls,
      stampCalls,
      devicesDb: {
        allDocs: async () => ({ rows: [
          { id: 'd1', doc: { _id: 'd1', type: 'improved-device', deviceId: 'd1', inventory: { appVersion: 'uuid-abc' }, authorizedUsers: [{ userProfileId: 'p1', username: 'teacher01', trustState: 'trusted' }] } },
          { id: 'user-trust:p1', doc: { _id: 'user-trust:p1', type: 'user-trust', userProfileId: 'p1', registrationToken: 'PLAINTEXT-SECRET', registrationTokenActive: false, tokenUpdatedAt: 1699000000000 } }
        ] })
      },
      groupDb: {
        allDocs: async (options) => {
          stampCalls.push({ options })
          return { rows: (options.keys || []).map(key => (key === 'sync-stamp:p1'
            ? { id: key, doc: { _id: key, type: 'sync-stamp', userProfileId: 'p1', lastSync: 1700000000000 } }
            : { key, error: 'not_found' })) }
        },
        query: async (name, options) => {
          viewCalls.push({ name, options })
          if (name === 'rosterClassesByTeacher') { return { rows: [{ key: 'p1', value: 2 }] } }
          if (name === 'rosterParticipantsByClass') { return { rows: [{ key: 'class-1', value: 30 }, { key: 'class-2', value: 12 }] } }
          if (name === 'responsesByUserProfileId') { return { rows: [{ key: 'p1', value: 8 }] } }
          return { rows: [] }
        }
      },
      releases: [{ buildId: 'uuid-abc', versionTag: 'v3.50.2' }]
    }
  }

  it('carries the per-user sync stamp into last_sync', async () => {
    const csv = await buildCsv(deps())
    expect(csv).toContain('2023-11-14T22:13:20.000Z')
  })

  it('reads the stamps by key, never as a range scan', async () => {
    const d = deps()
    await buildCsv(d)
    expect(d.stampCalls).toHaveLength(1)
    expect(d.stampCalls[0].options.keys).toEqual(['sync-stamp:p1'])
    expect(d.stampCalls[0].options.startkey).toBeUndefined()
    expect(d.stampCalls[0].options.endkey).toBeUndefined()
  })

  it('emits the header and one row per authorized user', async () => {
    const csv = await buildCsv(deps())
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe(EXPORT_COLUMNS.join(','))
    expect(lines.length).toBe(2)
    expect(lines[1]).toContain('teacher01')
  })

  it('never emits the plaintext registration token held in the same database', async () => {
    expect(await buildCsv(deps())).not.toContain('PLAINTEXT-SECRET')
  })

  it('reads trust_state from the trust store, not the device binding copy', async () => {
    const d = deps()
    d.devicesDb.allDocs = async () => ({ rows: [
      { id: 'd1', doc: { _id: 'd1', type: 'improved-device', deviceId: 'd1', authorizedUsers: [{ userProfileId: 'p1', username: 'teacher01', trustState: 'unconfirmed' }] } },
      { id: 'user-trust:p1', doc: { _id: 'user-trust:p1', type: 'user-trust', userProfileId: 'p1', syncTrustState: 'locked' } }
    ] })
    const row = (await buildCsv(d)).split('\r\n')[1].split(',')
    expect(row[EXPORT_COLUMNS.indexOf('trust_state')]).toBe('locked')
  })

  it('keeps the binding trust_state when the user has no trust store document', async () => {
    const d = deps()
    d.devicesDb.allDocs = async () => ({ rows: [
      { id: 'd1', doc: { _id: 'd1', type: 'improved-device', deviceId: 'd1', authorizedUsers: [{ userProfileId: 'p1', username: 'teacher01', trustState: 'trusted' }] } }
    ] })
    const row = (await buildCsv(d)).split('\r\n')[1].split(',')
    expect(row[EXPORT_COLUMNS.indexOf('trust_state')]).toBe('trusted')
  })

  it('reports the code state derived from the trust document', async () => {
    const csv = await buildCsv(deps())
    expect(csv).toContain('used')
  })

  it('resolves app_tag from the group releases', async () => {
    expect(await buildCsv(deps())).toContain('v3.50.2')
  })

  it('never pulls documents through a view read', async () => {
    const d = deps()
    await buildCsv(d)
    expect(d.viewCalls.length).toBeGreaterThan(0)
    expect(d.viewCalls.every(c => c.options.include_docs !== true)).toBe(true)
  })

  it('sums the participants of every assignment the teacher holds', async () => {
    const d = deps()
    d.groupDb.query = async (name, options) => {
      d.viewCalls.push({ name, options })
      if (name === 'rosterClassesByTeacher') {
        return { rows: [{ key: 'p1', value: 'class-1' }, { key: 'p1', value: 'class-2' }] }
      }
      if (name === 'rosterParticipantsByClass') {
        return { rows: [{ key: 'class-1', value: 30 }, { key: 'class-2', value: 12 }] }
      }
      return { rows: [] }
    }
    const csv = await buildCsv(d)
    const row = csv.split('\r\n')[1].split(',')
    expect(row[EXPORT_COLUMNS.indexOf('roster_assignments')]).toBe('2')
    expect(row[EXPORT_COLUMNS.indexOf('participants_per_assignment')]).toBe('42')
  })
})

/**
 * The MySQL module's daemon watches `<groupId>-mysql` and dispatches on `type`, so the monitoring
 * rows reach MySQL by being written there as their own document type -- never as a form response.
 */
describe('syncMonitoringDocs', () => {
  const { syncMonitoringDocs } = require('./device-export.js')

  function mysqlDb (existing = []) {
    const byId = new Map(existing.map(doc => [doc._id, doc]))
    const puts = []
    return {
      puts,
      byId,
      async get (id) {
        if (!byId.has(id)) { const error = new Error('missing'); error.status = 404; throw error }
        return JSON.parse(JSON.stringify(byId.get(id)))
      },
      async put (doc) { puts.push(doc); byId.set(doc._id, doc); return { ok: true } }
    }
  }

  const row = (over = {}) => Object.assign({
    device_id: 'd1', user_profile_id: 'p1', username: 'teacher01', record_count: 8
  }, over)

  it('writes one document per row, keyed by device and user', async () => {
    const db = mysqlDb()

    await syncMonitoringDocs([row()], db)

    expect(db.puts.length).toBe(1)
    expect(db.puts[0]._id).toBe('device-monitoring:d1:p1')
  })

  it('types the document so the daemon can dispatch it', async () => {
    const db = mysqlDb()

    await syncMonitoringDocs([row()], db)

    expect(db.puts[0].type).toBe('device-monitoring')
  })

  it('carries every allow-listed column and nothing else', async () => {
    const db = mysqlDb()

    await syncMonitoringDocs([row()], db)

    const extra = Object.keys(db.puts[0]).filter(key => !['_id', '_rev', 'type'].includes(key))
    expect(extra.sort()).toEqual([...EXPORT_COLUMNS].sort())
  })

  it('updates an existing document instead of conflicting', async () => {
    const db = mysqlDb([{ _id: 'device-monitoring:d1:p1', _rev: '3-aaa', type: 'device-monitoring' }])

    await syncMonitoringDocs([row({ record_count: 99 })], db)

    expect(db.puts[0]._rev).toBe('3-aaa')
    expect(db.puts[0].record_count).toBe(99)
  })

  it('keeps going when one row fails to write', async () => {
    const db = mysqlDb()
    db.put = async doc => { if (doc._id.endsWith(':p1')) throw new Error('boom'); db.puts.push(doc); return { ok: true } }

    const result = await syncMonitoringDocs([row(), row({ user_profile_id: 'p2' })], db)

    expect(result.written).toBe(1)
    expect(result.errors.length).toBe(1)
  })
})

/**
 * A spreadsheet treats a cell opening with `= + - @` as a formula. `username` is chosen by the user and
 * the whole `inventory` block arrives in the device's own issue request, so both reach this file
 * unvalidated and the admin who opens it is the target.
 */
describe('spreadsheet formula neutralisation', () => {
  const rowWith = username => toCsv([{ username }]).split('\r\n')[1]
  const usernameCell = line => line.split(',')[EXPORT_COLUMNS.indexOf('username')]

  it('neutralises a username that opens a formula', () => {
    expect(usernameCell(rowWith('=1+1'))).toBe("'=1+1")
  })

  it('neutralises every formula prefix a spreadsheet honours', () => {
    for (const prefix of ['=', '+', '-', '@']) {
      expect(usernameCell(rowWith(`${prefix}cmd`))).toBe(`'${prefix}cmd`)
    }
  })

  it('still quotes a neutralised value that also holds a comma', () => {
    expect(rowWith('=A1,B2')).toContain('"\'=A1,B2"')
  })

  it('leaves an ordinary username exactly as it was', () => {
    expect(usernameCell(rowWith('teacher01'))).toBe('teacher01')
  })

  it('leaves a plain count untouched', () => {
    const line = toCsv([{ record_count: 0, roster_assignments: 12 }]).split('\r\n')[1]
    expect(line.split(',')[EXPORT_COLUMNS.indexOf('roster_assignments')]).toBe('12')
  })
})
