const axios = require('axios')
const { couchUrl } = require('./util/couch-url.js')
const createSitewideDatabase = async (dbId) => {
  try {
    // Create databases and corresponding security settings.
    await axios.put(couchUrl(`${dbId}`))
  } catch (e) {
    // The database already exists. That's fine.
  }
  // CouchDB 3.x owns the security object of the users database and rejects any write to it with
  // a 403 ("You can't edit the security object of the user database."). It is already locked down
  // to server admins by default, which is exactly what the roles below are for, so skip it.
  if (dbId === '_users') {
    return
  }
  // The `admin-sitewide` role only locks the database to CouchDB admins; no user is created with it here.
  await axios.put(couchUrl(`${dbId}/_security`), {
    admins: {
      roles: [
        `admin-sitewide`
      ]
    },
    members: {
      roles: [
        `member-sitewide`
      ]
    }
  })
}
module.exports = createSitewideDatabase