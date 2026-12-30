import { createReadStream, existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { PickedPath, TransferItem } from '../shared/types'
import { UserError } from './errors'

export interface PlannedFile {
  source: string
  /** Path sent to the receiver, always with forward slashes. */
  path: string
  size: number
  /** Index of the picked file or folder it belongs to. */
  item: number
}

/** A file on another device. Opening it asks that device for the bytes. */
export interface RelayedFile extends Omit<PlannedFile, 'source'> {
  /** Both ends are included, as in an HTTP range. */
  open(start: number, end: number): Readable
}

export type SharedFile = PlannedFile | RelayedFile

export const CHUNK_BYTES = 1 << 20

export function openFile(file: SharedFile, start = 0, end = file.size - 1): Readable {
  if (file.size === 0) return Readable.from([])
  if ('open' in file) return file.open(start, end)
  return createReadStream(file.source, { start, end, highWaterMark: CHUNK_BYTES })
}

export interface SendPlan {
  items: TransferItem[]
  files: PlannedFile[]
  totalBytes: number
}

/** Far more than anyone sends on purpose, and a stop for "send C:\\". */
export const MAX_FILES = 100_000

/** Expands picked files and folders into the flat list that gets sent. */
export async function planSend(paths: string[]): Promise<SendPlan> {
  const plan: SendPlan = { items: [], files: [], totalBytes: 0 }
  for (const source of new Set(paths)) {
    const info = await stat(source)
    const name = basename(source)
    const files: PlannedFile[] = []
    const item = plan.items.length
    if (info.isDirectory()) await walk(source, name, item, files)
    else if (info.isFile()) files.push({ source, path: name, size: info.size, item })
    const size = files.reduce((sum, file) => sum + file.size, 0)
    plan.items.push({
      name,
      kind: info.isDirectory() ? 'folder' : 'file',
      size,
      fileCount: files.length,
    })
    plan.files.push(...files)
    plan.totalBytes += size
  }
  return plan
}

async function walk(dir: string, prefix: string, item: number, files: PlannedFile[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const source = join(dir, entry.name)
    const path = `${prefix}/${entry.name}`
    // Symlinks are neither, so links that point outside the folder are left out.
    if (files.length > MAX_FILES) {
      throw new UserError(`That is more than ${MAX_FILES.toLocaleString('en')} files. Zip the folder first.`)
    }
    if (entry.isDirectory()) await walk(source, path, item, files)
    else if (entry.isFile()) files.push({ source, path, size: (await stat(source)).size, item })
  }
}

export async function describePaths(paths: string[]): Promise<PickedPath[]> {
  const described = await Promise.all(
    paths.map(async (path): Promise<PickedPath | undefined> => {
      try {
        const info = await stat(path)
        if (!info.isFile() && !info.isDirectory()) return undefined
        const kind = info.isDirectory() ? 'folder' : 'file'
        return { path, name: basename(path), kind, size: kind === 'file' ? info.size : 0 }
      } catch {
        return undefined
      }
    }),
  )
  return described.filter((entry) => entry !== undefined)
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** Turns a path sent by another device into safe segments below the save folder. */
export function safeSegments(path: string): string[] {
  return path
    .split(/[\\/]+/)
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..')
    .map((segment) => {
      const cleaned = segment
        // eslint-disable-next-line no-control-regex
        .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/, '')
        .slice(0, 240)
      if (cleaned === '') return '_'
      return RESERVED.test(cleaned) ? `_${cleaned}` : cleaned
    })
}

/** "photo.jpg" becomes "photo (2).jpg" when the name is taken. */
export function uniqueName(dir: string, name: string, taken?: Set<string>): string {
  const isFree = (candidate: string) =>
    !taken?.has(candidate.toLowerCase()) && !existsSync(join(dir, candidate))
  if (isFree(name)) return name
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let count = 2; ; count++) {
    const candidate = `${stem} (${count})${extension}`
    if (isFree(candidate)) return candidate
  }
}
