import { X509Certificate } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generate } from 'selfsigned'

export interface Identity {
  id: string
  key: string
  cert: string
}

export const normalizeFingerprint = (value: string): string =>
  value.replaceAll(':', '').toLowerCase()

/**
 * Every device owns one long-lived self-signed certificate. Its fingerprint is
 * the device id, so whoever completes a TLS handshake has proven who they are.
 */
export async function loadIdentity(dir: string): Promise<Identity> {
  const path = join(dir, 'identity.json')
  try {
    const { key, cert } = JSON.parse(readFileSync(path, 'utf8'))
    return { id: idOf(cert), key, cert }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('Identity file is unreadable, creating a new one', error)
    }
  }
  const notAfterDate = new Date()
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 30)
  const pems = await generate([{ name: 'commonName', value: 'shyrly' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notAfterDate,
  })
  mkdirSync(dir, { recursive: true })
  writeFileSync(path, JSON.stringify({ key: pems.private, cert: pems.cert }), { mode: 0o600 })
  return { id: idOf(pems.cert), key: pems.private, cert: pems.cert }
}

const idOf = (cert: string): string =>
  normalizeFingerprint(new X509Certificate(cert).fingerprint256)
