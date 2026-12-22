const axios = require('axios')
const { couchUrl } = require('./util/couch-url.js')
const createGroupDatabase = async (groupId, suffix = '', addSyncRole = false) => {
  const databaseName = `${groupId}${suffix ? suffix : ''}`
  try {
    // Create databases and security settings. `q` (shard count) is fixed at creation; 8 speeds index
    // builds and writes, not reads. Harmless on an existing database (412, swallowed by the catch).
    await axios.put(couchUrl(`${databaseName}?q=${process.env.T_COUCHDB_SHARDS || 8}`))
  } catch (e) {
    // The database already exists. That's fine.
  }
  await axios.put(couchUrl(`${databaseName}/_security`), {
    admins: {
      roles: [
        `admin-sitewide`,
        `admin-${groupId}`
      ]
    },
    members: {
      roles: [
        `member-sitewide`,
        `member-${groupId}`, 
        ...addSyncRole ? [`sync-${groupId}`] : []
      ]
    }
  })
}

// Server-only stores (`{groupId}-devices`, `{groupId}-accounts`) get `_security` pinned to `_admin`
// only: reachable by the server superuser alone, never by a group role or a tablet sync role.
const createServerOnlyGroupDatabase = async (groupId, suffix = '') => {
  const databaseName = `${groupId}${suffix ? suffix : ''}`
  try {
    await axios.put(couchUrl(`${databaseName}`))
  } catch (e) {
    // The database already exists. That's fine.
  }
  await axios.put(couchUrl(`${databaseName}/_security`), {
    admins: {
      roles: [`_admin`]
    },
    members: {
      roles: [`_admin`]
    }
  })
}

createGroupDatabase.createServerOnlyGroupDatabase = createServerOnlyGroupDatabase
module.exports = createGroupDatabase