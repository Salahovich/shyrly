import { createHash, randomBytes } from 'node:crypto'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export const newNonce = (): string => randomBytes(32).toString('hex')
export const isNonce = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

/**
 * Sent before the nonce itself. It stops a device in the middle from trying
 * nonces until both screens happen to show the same code.
 */
export const commitTo = (nonce: string): string => sha256(`shyrly-commit|${nonce}`)

/** Six digits that only match when both devices see each other's real certificate. */
export function codeFor(starter: { id: string; nonce: string }, other: { id: string; nonce: string }): string {
  const digest = sha256(['shyrly-verify', starter.id, other.id, starter.nonce, other.nonce].join('|'))
  return String(BigInt(`0x${digest}`) % 1_000_000n).padStart(6, '0')
}
