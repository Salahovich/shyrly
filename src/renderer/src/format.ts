import type { Transfer } from '../../shared/types'

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1000
  let unit = 0
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

export function formatRemaining(transfer: Transfer): string {
  if (transfer.speed < 1) return ''
  const seconds = Math.ceil((transfer.totalBytes - transfer.doneBytes) / transfer.speed)
  if (seconds < 60) return `${seconds} s left`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`
  return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min left`
}

export const countFiles = (count: number): string => (count === 1 ? '1 file' : `${count} files`)

export function formatTime(time: number): string {
  const date = new Date(time)
  const clock = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (date.toDateString() === new Date().toDateString()) return clock
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock}`
}

export const progressOf = ({ doneBytes, totalBytes }: Transfer): number =>
  totalBytes === 0 ? 0 : Math.min(1, doneBytes / totalBytes)

export const platformName = (platform: string): string =>
  ({ win32: 'Windows', darwin: 'Mac', linux: 'Linux' })[platform] ?? ''
