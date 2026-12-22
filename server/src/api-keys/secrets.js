/**
 * Encryption at rest for secrets this server must replay (outbound API keys to other providers).
 *
 * AES-256-GCM under `T_SECRETS_KEY` (base64, 32 bytes) or a key file. No ephemeral fallback:
 * a server that cannot persist a key refuses to store secrets. AAD binds ciphertext to its row id.
 */
const fs = require('fs')
const crypto = require('crypto')

const DEFAULT_FILE = process.env.T_SECRETS_KEY_FILE || '/tangerine/groups/.secrets-key'

class SecretError extends Error {
  constructor (code, message) {
    super(message)
    this.code = code
  }
}

function decodeKey (base64, where) {
  const key = Buffer.from(String(base64).trim(), 'base64')
  if (key.length !== 32) throw new SecretError('MASTER_KEY_INVALID', `${where} does not hold a 32-byte key`)
  return key
}

function loadMasterKey ({ file = DEFAULT_FILE, env = process.env.T_SECRETS_KEY } = {}) {
  if (env) return decodeKey(env, 'T_SECRETS_KEY')
  if (fs.existsSync(file)) return decodeKey(fs.readFileSync(file, 'utf8'), file)
  const key = crypto.randomBytes(32)
  try {
    // 'wx' so two processes starting together cannot both write a different key.
    fs.writeFileSync(file, key.toString('base64'), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (e.code === 'EEXIST') return decodeKey(fs.readFileSync(file, 'utf8'), file)
    throw new SecretError('MASTER_KEY_UNAVAILABLE', `cannot persist the secrets key at ${file} (${e.code})`)
  }
  return key
}

let cached
const masterKey = () => cached || (cached = loadMasterKey())

function seal (plaintext, key, aad) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url')}`
}

function open (sealed, key, aad) {
  try {
    if (!sealed.startsWith('v1.')) throw new Error('unknown format')
    const raw = Buffer.from(sealed.slice(3), 'base64url')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAAD(Buffer.from(aad))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
  } catch (_) {
    throw new SecretError('SECRET_UNREADABLE', 'stored secret cannot be decrypted')
  }
}

module.exports = { loadMasterKey, masterKey, seal, open, SecretError }
