import PouchDB from 'pouchdb'

/**
 * How this component reaches CouchDB: no credential here; `dbUrl` is the server proxy
 * `/api/<groupId>/couch/<groupId>`, authorized by the httpOnly session cookie (same-origin).
 */

function headers () {
  return { 'Content-Type': 'application/json' }
}

// Every PouchDB in this component must go through here.
// Not `skip_setup: true`: `-conflict-revs` may not exist yet and needs the root PUT on first write.
export function openDb (url) {
  return new PouchDB(url, {
    fetch: (fetchUrl, opts = {}) => fetch(fetchUrl, { credentials: 'same-origin', ...opts })
  })
}

export async function get(dbUrl) {
  const response = await fetch(dbUrl, { headers: headers(), credentials: 'same-origin' })
  if (!response.ok) {
    throw new Error(response)
  } else {
    return await response.json()
  }
}

export async function put(dbUrl, data) {
  const response = await fetch(dbUrl, {
    method: 'PUT',
    headers: headers(),
    credentials: 'same-origin',
    ...data
      ? { body: JSON.stringify(data) }
      : { }
  })
  return await response.json()
}
