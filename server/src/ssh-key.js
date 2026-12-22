const fs = require('fs')
const path = require('path')

/** Size of the key file; 0 when it does not exist. Anything else unexpected throws, so a key is never overwritten by mistake. */
const sizeOf = (file) => {
  let st
  try {
    st = fs.statSync(file)
  } catch (e) {
    if (e.code === 'ENOENT') return 0
    throw e
  }
  if (!st.isFile()) throw new Error(`${file} is not a file; fix the mount before starting`)
  return st.size
}

/**
 * The server's git deploy key. An existing key is always kept (install() also runs on an empty-looking CouchDB); a new one is made only when none exists or the file is empty.
 * The key file is a bind mount, so it is written in place with cat, never renamed.
 */
async function ensureSshKey({ dir = '/root/.ssh', host, exec }) {
  const key = path.join(dir, 'id_rsa')
  if (sizeOf(key) === 0) {
    const tmp = path.join(dir, 'id_rsa-tmp')
    await exec(`rm -f '${tmp}' '${tmp}.pub' && ssh-keygen -t rsa -b 4096 -f '${tmp}' -P "" -C "tangerine@${host}"`)
    await exec(`cat '${tmp}' > '${key}'`)
    await exec(`cat '${tmp}.pub' > '${key}.pub'`)
    await exec(`chmod 600 '${key}'`)
    return 'created'
  }
  await exec(`chmod 600 '${key}'`)
  return 'kept'
}

module.exports = { ensureSshKey }
