import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type AddressInfo, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { PassThrough, type Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { TLSSocket } from 'node:tls'
import { ZipFile } from 'yazl'
import font from '@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2?inline'
import fontExt from '@fontsource-variable/dm-sans/files/dm-sans-latin-ext-wght-normal.woff2?inline'
import icon from '../../assets/icon.svg?raw'
import script from '../phone/app.js?raw'
import guide from '../phone/certificate.html?raw'
import guideScript from '../phone/certificate.js?raw'
import page from '../phone/index.html?raw'
import style from '../phone/style.css?raw'
import type { Device, PairedPhone, PhoneLink, Transfer, TransferItem } from '../shared/types'
import { PhoneCertificates } from './certificates'
import { readJson } from './connection'
import { UserError } from './errors'
import { reply } from './http'
import { phoneInterfaces } from './network'
import { CHUNK_BYTES, openFile, type SharedFile } from './paths'
import { JsonFile } from './store'
import { isTailscaleAddress, tailscaleAddress } from './tailscale'

const POLL_MS = 20_000
const SEEN_TTL_MS = 30_000
/** Long enough for the next poll to arrive, short enough to notice a closed page. */
const LEFT_TTL_MS = 4000
const MAX_WRONG_CODES = 10
/** No 0/O or 1/I/L, because the code can also be typed. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SHOWN_TRANSFERS = 30
/** How long a page may take to start sending a file. Phones pause pages that are in the background. */
const WANT_MS = 30_000

/** Fonts come as data URLs, because this file is bundled without assets of its own. */
const bytesOf = (dataUrl: string): Buffer => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

const FILES: Record<string, [type: string, body: string | Buffer]> = {
  '/': ['text/html; charset=utf-8', page],
  '/app.js': ['text/javascript; charset=utf-8', script],
  '/style.css': ['text/css; charset=utf-8', style],
  '/icon.svg': ['image/svg+xml', icon],
  '/dm-sans.woff2': ['font/woff2', bytesOf(font)],
  '/dm-sans-ext.woff2': ['font/woff2', bytesOf(fontExt)],
  '/certificate': ['text/html; charset=utf-8', guide],
  '/certificate.js': ['text/javascript; charset=utf-8', guideScript],
}

interface Phone extends PairedPhone {
  platform: string
  keyHash: string
  /** Whether it last connected with encryption. */
  encrypted?: boolean
}

interface Download {
  item: TransferItem
  files: SharedFile[]
  ticket: string
  sentBytes: number
  saved: boolean
}

interface Outgoing {
  transfer: Transfer
  downloads: Download[]
  open: Set<ServerResponse>
}

/** Part of a file that a phone offered and somebody is waiting for. */
interface Want {
  phoneId: string
  transferId: string
  index: number
  start: number
  end: number
  output: PassThrough
}

/** A device a phone can send to. */
export type PhoneTarget = Pick<Device, 'id' | 'name' | 'kind' | 'platform' | 'through'>

/** What phones need from the rest of the app. */
export interface PhoneHost {
  computerName(): string
  /** The name a phone has on the tailnet, if it is known. */
  nameAt(address: string): string | undefined
  /** Marks a phone as online for the given time. */
  seen(phone: PairedPhone & { platform: string }, address: string, ttl: number): void
  /** Everything a phone can send to right now, this computer first. */
  targetsFor(phoneId: string): PhoneTarget[]
  transfersWith(phoneId: string): Transfer[]
  /** Offers files to this computer or passes the offer on. Returns an error message when it is refused outright. */
  receiveOffer(phoneId: string, offer: object): string | undefined
  upload(phoneId: string, transferId: string, index: number, req: IncomingMessage, res: ServerResponse): Promise<void>
  cancel(phoneId: string, transferId: string): void
  finish(transfer: Transfer, status: Transfer['status'], error?: string): void
  changed(): void
}

/**
 * Serves a small web page to phones, which cannot run Shyrly itself. A phone
 * gets in by scanning a code from the screen and keeps its own key afterwards.
 *
 * There are two doors. Plain HTTP works at once on any phone, and is encrypted
 * underneath when it runs through Tailscale. HTTPS is for phones that installed
 * the certificate from PhoneCertificates.
 */
export class PhoneServer {
  private readonly phones: JsonFile<Phone[]>
  private readonly outgoing = new Map<string, Outgoing>()
  /** By the ticket the phone answers with. */
  private readonly wants = new Map<string, Want>()
  private readonly waiting = new Set<() => void>()
  /** Open polls per phone. */
  private readonly polls = new Map<string, number>()
  private readonly certificates: PhoneCertificates
  private readonly lastAddress = new Map<string, string>()
  private readonly sockets = new Set<Socket>()
  private server?: Server
  private secureServer?: NetServer
  /** The encrypted code is never accepted in the clear, where others could read it. */
  private codes?: { plain: string; encrypted: string }
  private wrongCodes = 0
  private queue: Promise<void> = Promise.resolve()
  private stopped = false

  constructor(
    dataDir: string,
    private readonly ports: { plain: number; encrypted: number },
    private readonly host: PhoneHost,
  ) {
    this.phones = new JsonFile<Phone[]>(join(dataDir, 'phones.json'), [])
    this.certificates = new PhoneCertificates(dataDir)
  }

  list(): PairedPhone[] {
    return this.phones.value.map(({ id, name }) => ({ id, name }))
  }

  isEncrypted(phoneId: string): boolean {
    return this.phones.value.find((phone) => phone.id === phoneId)?.encrypted ?? false
  }

  platformOf(phoneId: string): string {
    return this.phones.value.find((phone) => phone.id === phoneId)?.platform ?? ''
  }

  start(): Promise<void> {
    return this.sync()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.codes = undefined
    await this.sync()
    this.phones.flush()
  }

  /** Lets phones join until closePairing(). Returns the links that open the page. */
  async openPairing(): Promise<PhoneLink[]> {
    const codes = { plain: newCode(), encrypted: newCode() }
    this.codes = codes
    this.wrongCodes = 0
    await this.sync()
    const portOf = (server?: Server | NetServer) => (server?.address() as AddressInfo | null)?.port
    const plain = portOf(this.server)
    const encrypted = portOf(this.secureServer)
    if (!plain || !encrypted) return []

    const links: PhoneLink[] = []
    for (const { address } of await phoneInterfaces()) {
      await this.certificates.ensure(address, this.host.computerName())
      links.push({
        network: 'local',
        address,
        url: `http://${address}:${plain}/#${codes.plain}`,
        encrypted: {
          url: `https://${address}:${encrypted}/#${codes.encrypted}`,
          certificateUrl: `http://${address}:${plain}/certificate`,
          fingerprint: this.certificates.authorityFor(address)!.fingerprint,
        },
      })
    }
    const tailnet = tailscaleAddress()
    if (tailnet) {
      const url = `http://${tailnet}:${plain}/#${codes.encrypted}`
      links.push({ network: 'tailscale', address: tailnet, url })
    }
    return links
  }

  closePairing(): Promise<void> {
    this.codes = undefined
    return this.sync()
  }

  forget(phoneId: string): Promise<void> {
    this.phones.value = this.phones.value.filter((phone) => phone.id !== phoneId)
    this.phones.save()
    this.wake()
    return this.sync()
  }

  /** Offers files to a phone. They are streamed when its owner taps Save. */
  send(transfer: Transfer, files: SharedFile[]): void {
    const downloads = transfer.items.map((item, index) => ({
      item,
      files: files.filter((file) => file.item === index),
      ticket: randomBytes(16).toString('hex'),
      sentBytes: 0,
      saved: false,
    }))
    this.outgoing.set(transfer.id, { transfer, downloads, open: new Set() })
    this.wake()
  }

  /** Withdraws files that were offered to a phone. */
  withdraw(transferId: string): void {
    const sending = this.outgoing.get(transferId)
    this.outgoing.delete(transferId)
    sending?.open.forEach((res) => res.destroy())
  }

  /** Asks a phone's page for part of a file it offered. Pages can only push, so it sends that in a new request. */
  request(phoneId: string, transferId: string, index: number, start: number, end: number): Readable {
    const output = new PassThrough({ highWaterMark: CHUNK_BYTES })
    const ticket = randomBytes(16).toString('hex')
    const giveUp = setTimeout(() => {
      if (!this.wants.has(ticket)) return
      const name = this.phones.value.find((phone) => phone.id === phoneId)?.name ?? 'The phone'
      output.destroy(new UserError(`${name} did not answer. Its page has to stay open while it sends.`))
    }, WANT_MS)
    output.once('close', () => {
      clearTimeout(giveUp)
      if (this.wants.delete(ticket)) this.wake()
    })
    this.wants.set(ticket, { phoneId, transferId, index, start, end, output })
    this.wake()
    return output
  }

  private async receiveWanted(phone: Phone, ticket: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const want = this.wants.get(ticket)
    if (want?.phoneId !== phone.id) return reply(res, 404, { error: 'Nobody is waiting for this.' })
    if (Number(req.headers['content-length']) !== want.end - want.start + 1) return reply(res, 400, {})
    this.wants.delete(ticket)
    try {
      await pipeline(req, want.output)
    } catch {
      // The receiver stopped or the phone did. Whoever reads the output finds out by itself.
      return reply(res, 410, {})
    }
    reply(res, 200, {})
  }

  /** Answers polls whose phone has something new to show. */
  wake(): void {
    for (const check of [...this.waiting]) check()
  }

  /** The server only runs while a phone could use it. */
  private sync(): Promise<void> {
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        const wanted = !this.stopped && (this.codes !== undefined || this.phones.value.length > 0)
        if (wanted && !this.server) await this.listen()
        if (!wanted && this.server) {
          const servers = [this.server, this.secureServer!]
          this.server.closeAllConnections()
          this.sockets.forEach((socket) => socket.destroy())
          this.server = this.secureServer = undefined
          await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
        }
      })
    return this.queue
  }

  private async listen(): Promise<void> {
    // Uploads may take longer than the default limit of five minutes.
    const server = createServer({ requestTimeout: 0, keepAliveTimeout: 30_000 }, (req, res) => {
      this.handle(req, res).catch((error) => {
        console.warn('Phone request failed', error)
        if (!res.headersSent) reply(res, 400, { error: 'The request was not valid.' })
        else res.destroy()
      })
    })
    const secureServer = createNetServer((socket) => this.encrypt(socket, server))
    await listenOn(server, this.ports.plain)
    await listenOn(secureServer, this.ports.encrypted)
    this.server = server
    this.secureServer = secureServer
  }

  /** Picks the certificate of the network a phone came in on, then hands over to HTTP. */
  private encrypt(socket: Socket, server: Server): void {
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
    const secureContext = this.certificates.contextFor(plainAddress(socket.localAddress))
    if (!secureContext) return void socket.destroy()
    const secured = new TLSSocket(socket, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] })
    const giveUp = setTimeout(() => socket.destroy(), 10_000)
    secured.on('error', () => socket.destroy())
    secured.once('close', () => clearTimeout(giveUp))
    secured.once('secure', () => {
      clearTimeout(giveUp)
      server.emit('connection', secured)
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('cache-control', 'no-store')
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://phone')

    const file = FILES[pathname]
    if (file && req.method === 'GET') {
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
      // Fonts do not change, and loading them again would make the text jump.
      if (file[0] === 'font/woff2') res.setHeader('cache-control', 'max-age=604800')
      res.writeHead(200, { 'content-type': file[0] }).end(file[1])
      return
    }
    if (pathname === '/shyrly.crt' || pathname === '/certificate.json') {
      const authority = this.certificates.authorityFor(plainAddress(req.socket.localAddress))
      if (!authority) return reply(res, 404, { error: 'There is no certificate for this network.' })
      const { der, network, expiresAt } = authority
      if (pathname === '/certificate.json') return reply(res, 200, { network, expiresAt })
      res
        .writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': attachment('shyrly.crt'),
          'content-length': der.length,
        })
        .end(der)
      return
    }
    const [, area, action, id, index] = pathname.split('/')
    if (area === 'files' && (req.method === 'GET' || req.method === 'HEAD')) {
      return this.download(action ?? '', req, res)
    }
    if (area !== 'api') return reply(res, 404, { error: 'Not found.' })
    if (req.method === 'POST' && action === 'pair') return this.pair(req, res)

    // The key travels in a header, so other websites cannot act for the phone.
    const phone = this.authorize(req)
    if (!phone) return reply(res, 401, { error: 'This phone is not connected.' })
    const route = `${req.method} ${action}`
    if (route === 'GET state') return this.poll(phone, searchParams.get('v') ?? '', req, res)
    if (route === 'PUT upload') return this.host.upload(phone.id, id ?? '', Number(index), req, res)
    if (route === 'PUT wanted') return this.receiveWanted(phone, id ?? '', req, res)
    if (route === 'POST name') {
      const { name } = ((await readJson(req, 4096)) ?? {}) as { name?: unknown }
      const cleaned = cleanPhoneName(name)
      if (cleaned) phone.name = this.freeName(cleaned, phone.id)
      this.phones.save()
      this.markSeen(phone, req, SEEN_TTL_MS)
      this.host.changed()
      return reply(res, 200, { name: phone.name })
    }
    if (route === 'POST offer') {
      const offer = (await readJson(req, 8 << 20)) as object
      const transferId = randomUUID()
      const error = this.host.receiveOffer(phone.id, { ...offer, id: transferId })
      return error ? reply(res, 400, { error }) : reply(res, 200, { id: transferId })
    }
    if (route === 'POST cancel') {
      this.host.cancel(phone.id, id ?? '')
      return reply(res, 200, {})
    }
    reply(res, 404, { error: 'Not found.' })
  }

  private authorize(req: IncomingMessage): Phone | undefined {
    const key = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!key) return undefined
    const keyHash = hash(key)
    return this.phones.value.find((phone) => phone.keyHash === keyHash)
  }

  private async pair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = ((await readJson(req, 4096)) ?? {}) as Record<string, unknown>
    if (!this.codes || this.wrongCodes >= MAX_WRONG_CODES) {
      return reply(res, 403, { error: 'This code has expired. Open Connect phone on the computer again.' })
    }
    const encrypted = isEncrypted(req)
    const given = typeof body.code === 'string' ? hash(body.code.toUpperCase()) : ''
    if (given !== hash(this.codes.plain) && !(encrypted && given === hash(this.codes.encrypted))) {
      this.wrongCodes++
      return reply(res, 403, { error: 'That code is not right. Scan the one on the computer again.' })
    }
    let phone = this.authorize(req)
    const key = phone ? undefined : randomBytes(32).toString('hex')
    const platform = String(body.platform).slice(0, 16)
    const address = plainAddress(req.socket.remoteAddress)
    if (!phone && encrypted) {
      // The same phone moving from plain Wi-Fi to encryption. Its old key was sent in the clear, so it ends here.
      phone = this.phones.value.find(
        (entry) =>
          !entry.encrypted && entry.platform === platform && this.lastAddress.get(entry.id) === address,
      )
      if (phone) phone.keyHash = hash(key!)
    }
    if (!phone) {
      const id = `phone-${randomUUID()}`
      phone = {
        id,
        name: this.freeName(cleanPhoneName(this.host.nameAt(address) ?? body.name) || 'Phone', id),
        platform,
        keyHash: hash(key!),
      }
      this.phones.value.push(phone)
    }
    phone.encrypted = encrypted
    this.phones.save()
    this.markSeen(phone, req, SEEN_TTL_MS)
    this.host.changed()
    reply(res, 200, { key })
  }

  /** Two iPhones become "iPhone" and "iPhone 2". */
  private freeName(name: string, ownId: string): string {
    const taken = new Set(this.phones.value.filter(({ id }) => id !== ownId).map((phone) => phone.name))
    if (!taken.has(name)) return name
    for (let count = 2; ; count++) if (!taken.has(`${name} ${count}`)) return `${name} ${count}`
  }

  private markSeen(phone: Phone, req: IncomingMessage, ttl: number): void {
    const address = plainAddress(req.socket.remoteAddress)
    this.lastAddress.set(phone.id, address)
    this.host.seen(phone, address, ttl)
  }

  /** Holds the request until the phone's view changes, so the page stays live. */
  private async poll(phone: Phone, known: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.markSeen(phone, req, SEEN_TTL_MS)
    this.polls.set(phone.id, (this.polls.get(phone.id) ?? 0) + 1)
    res.once('close', () => {
      const others = this.polls.get(phone.id)! - 1
      this.polls.set(phone.id, others)
      // A reloaded page is already asking again when its old request closes.
      const left = !res.writableEnded && others === 0
      if (left && this.phones.value.includes(phone)) this.markSeen(phone, req, LEFT_TTL_MS)
    })
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.waiting.delete(check)
        resolve()
      }
      const check = (): void => {
        const removed = !this.phones.value.includes(phone)
        if (removed || hash(this.viewFor(phone)) !== known) done()
      }
      const timer = setTimeout(done, POLL_MS)
      res.once('close', done)
      this.waiting.add(check)
      check()
    })
    if (res.destroyed) return
    if (!this.phones.value.includes(phone)) return reply(res, 401, { error: 'This phone is not connected.' })
    const view = this.viewFor(phone)
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(`{"version":"${hash(view)}","view":${view}}`)
  }

  private viewFor(phone: Phone): string {
    const transfers = this.host
      .transfersWith(phone.id)
      .slice(-SHOWN_TRANSFERS)
      .map((transfer) => {
        const { id, direction, peerName, from, status, error, items, fileCount, totalBytes, doneBytes } = transfer
        const computer = this.host.computerName()
        const toPhone = direction === 'out' && transfer.peerId === phone.id
        // The addresses to save from are only for the phone that receives.
        const downloads = toPhone ? this.outgoing.get(id)?.downloads : undefined
        return {
          id,
          toPhone,
          peer: toPhone ? (from?.name ?? computer) : direction === 'in' ? computer : peerName,
          relayed: from !== undefined,
          status,
          error,
          fileCount,
          totalBytes,
          doneBytes,
          items: items.map((item, index) => {
            const download = downloads?.[index]
            return {
              ...item,
              saved: download?.saved ?? status === 'done',
              ...(download && { url: `/files/${download.ticket}`, sentBytes: download.sentBytes }),
            }
          }),
        }
      })
    const { name, encrypted = false } = phone
    const wanted = [...this.wants]
      .filter(([, want]) => want.phoneId === phone.id)
      .map(([ticket, { transferId, index, start, end }]) => ({ ticket, transferId, index, start, end }))
    const devices = this.host.targetsFor(phone.id)
    return JSON.stringify({ computer: this.host.computerName(), name, encrypted, devices, transfers, wanted })
  }

  /** The random ticket in the address stands in for the key, which links cannot carry. */
  private async download(ticket: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sending = [...this.outgoing.values()].find(({ downloads }) =>
      downloads.some((entry) => entry.ticket === ticket),
    )
    const download = sending?.downloads.find((entry) => entry.ticket === ticket)
    if (!sending || !download) return reply(res, 404, { error: 'These files are no longer offered.' })

    const { item, files } = download
    const { transfer } = sending
    const zipped = item.kind === 'folder'
    const range = zipped ? undefined : parseRange(req.headers.range, item.size)
    const start = range?.start ?? 0
    const end = range?.end ?? item.size - 1
    res.setHeader('content-type', zipped ? 'application/zip' : 'application/octet-stream')
    res.setHeader('content-disposition', attachment(zipped ? `${item.name}.zip` : item.name))
    if (!zipped) {
      res.setHeader('accept-ranges', 'bytes')
      res.setHeader('content-length', end - start + 1)
    }
    if (range) res.setHeader('content-range', `bytes ${start}-${end}/${item.size}`)
    res.writeHead(range ? 206 : 200)
    if (req.method === 'HEAD') {
      res.end()
      return
    }

    // Saving something a second time does not reopen a finished transfer.
    const counts = transfer.status === 'waiting' || transfer.status === 'active'
    if (counts) {
      sending.open.add(res)
      transfer.status = 'active'
      this.host.changed()
    }
    let position = start
    const count = new Transform({
      transform: (chunk: Buffer, _encoding, done) => {
        position += chunk.length
        // A retried download starts over, and a zip is slightly larger than its files.
        const reached = Math.min(position, item.size)
        if (counts && reached > download.sentBytes) {
          download.sentBytes = reached
          transfer.doneBytes = sending.downloads.reduce((sum, entry) => sum + entry.sentBytes, 0)
          this.host.changed()
        }
        done(null, chunk)
      },
      // Fewer bytes than announced would leave the phone waiting for the rest.
      flush: (done) => done(!zipped && position <= end ? new Error('The file got shorter') : null),
    })
    let finished = false
    try {
      const source = zipped ? zipOf(files, count) : openFile(files[0]!, start, end)
      await pipeline(source, count, res)
      finished = zipped || end === item.size - 1
    } catch {
      // The phone stopped or the file is gone. Either way it can be tried again.
      res.destroy()
    } finally {
      sending.open.delete(res)
    }
    if (!counts || transfer.status !== 'active') return
    if (finished) {
      download.saved = true
      download.sentBytes = item.size
      transfer.doneBytes = sending.downloads.reduce((sum, entry) => sum + entry.sentBytes, 0)
    }
    if (sending.downloads.every((entry) => entry.saved)) this.host.finish(transfer, 'done')
    else if (sending.open.size === 0) transfer.status = 'waiting'
    this.host.changed()
  }
}

/** IPv4 clients show up as "::ffff:192.168.1.5" on a socket that also takes IPv6. */
const plainAddress = (address: string | undefined): string => address?.replace(/^::ffff:/, '') ?? ''

const isEncrypted = ({ socket }: IncomingMessage): boolean =>
  socket instanceof TLSSocket || isTailscaleAddress(plainAddress(socket.remoteAddress))

const newCode = (): string =>
  Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

/** Falls back to any free port when the usual one is taken. */
async function listenOn(server: NetServer, port: number): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, () => resolve())
    })
  } catch (error) {
    if (port !== 0 && (error as NodeJS.ErrnoException).code === 'EADDRINUSE') return listenOn(server, 0)
    throw error
  }
  server.on('error', (error) => console.warn('Phone server error', error))
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')

const cleanPhoneName = (name: unknown): string =>
  typeof name === 'string'
    ? name
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .trim()
        .slice(0, 40)
    : ''

function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_')
  const encoded = encodeURIComponent(name.toWellFormed()).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** Phones ask for the rest of a file after a pause. Anything unusual gets the whole file. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | undefined {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header ?? '')
  if (!match) return undefined
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end ? { start, end } : undefined
}

function zipOf(files: SharedFile[], consumer: Transform): NodeJS.ReadableStream {
  const zip = new ZipFile()
  zip.on('error', (error) => consumer.destroy(error as Error))
  // Photos and videos do not get smaller, so nothing is compressed.
  for (const file of files) {
    if ('source' in file) zip.addFile(file.source, file.path, { compress: false })
    else {
      zip.addReadStreamLazy(file.path, { compress: false, size: file.size }, (use) => {
        const source = openFile(file)
        consumer.once('close', () => source.destroy())
        use(null, source)
      })
    }
  }
  zip.end()
  return zip.outputStream
}
