/**
 * Seals a password under another password (PBKDF2-SHA256 key, AES-GCM), and opens it again.
 * Keeps the old server password until the server takes the new one. Never stores it readable.
 */
export const SEAL_ITERATIONS = 600000

export interface SealedPassword { v: 1, iterations: number, salt: string, iv: string, data: string }

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...Array.from(bytes)))
const fromB64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0))
const defaultSubtle = (): SubtleCrypto | null => (globalThis.crypto && globalThis.crypto.subtle) || null

async function deriveKey(subtle: SubtleCrypto, password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/**
 * @param secret the password to keep
 * @param password the password that opens it
 * @param iterations PBKDF2 rounds
 * @param subtle WebCrypto; null when the page has none
 * @returns the sealed blob, or null when WebCrypto is missing or fails
 */
export async function sealPassword(secret: string, password: string, iterations = SEAL_ITERATIONS, subtle: SubtleCrypto | null = defaultSubtle()): Promise<SealedPassword | null> {
  if (!subtle) { return null }
  try {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const key = await deriveKey(subtle, password, salt, iterations)
    const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)))
    return { v: 1, iterations, salt: toB64(salt), iv: toB64(iv), data: toB64(data) }
  } catch (e) {
    return null
  }
}

/**
 * @param sealed a blob from `sealPassword`
 * @param password the password it was sealed under
 * @param subtle WebCrypto; null when the page has none
 * @returns the kept password, or null when the password does not open it, the blob changed, or no WebCrypto
 */
export async function openSealedPassword(sealed: SealedPassword, password: string, subtle: SubtleCrypto | null = defaultSubtle()): Promise<string | null> {
  if (!subtle || !sealed || sealed.v !== 1) { return null }
  try {
    const key = await deriveKey(subtle, password, fromB64(sealed.salt), sealed.iterations)
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv) }, key, fromB64(sealed.data))
    return new TextDecoder().decode(plain)
  } catch (e) {
    return null
  }
}
