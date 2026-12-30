import type { TransferItem } from '../shared/types'
import { type RelayedFile, safeSegments } from './paths'

/** Phones are reached through the computer they are connected to, called their hub here. */

const PHONE_ID = /^phone-[0-9a-f-]{36}$/

export const isPhone = (deviceId: string): boolean => deviceId.startsWith('phone-')

/** The id a phone has on its own hub. */
export const isPhoneId = (value: unknown): value is string => typeof value === 'string' && PHONE_ID.test(value)

/** Carries the hub's fingerprint, so no other computer can speak for the phone. */
export const remotePhoneId = (phoneId: string, hubId: string): string => `${phoneId}@${hubId}`

/** Undefined for computers and for phones connected to this computer. */
export const hubOf = (deviceId: string): string | undefined => deviceId.split('@')[1]

export const phoneIdOf = (deviceId: string): string => deviceId.split('@')[0]!

/**
 * Files that stay with their sender and are fetched piece by piece.
 * Undefined when the list of items does not match the files.
 */
export function relayedFiles(
  items: TransferItem[],
  files: { path: string; size: number }[],
  open: (index: number, ...range: Parameters<RelayedFile['open']>) => ReturnType<RelayedFile['open']>,
): RelayedFile[] | undefined {
  const relayed: RelayedFile[] = []
  for (const [item, { kind, size, fileCount }] of items.entries()) {
    const own = files.slice(relayed.length, relayed.length + fileCount)
    const matches =
      own.length === fileCount &&
      own.reduce((sum, file) => sum + file.size, 0) === size &&
      (kind === 'folder' || fileCount === 1)
    if (!matches) return undefined
    for (const file of own) {
      const index = relayed.length
      relayed.push({
        path: safeSegments(file.path).join('/') || '_',
        size: file.size,
        item,
        open: (start, end) => open(index, start, end),
      })
    }
  }
  return relayed.length === files.length ? relayed : undefined
}
