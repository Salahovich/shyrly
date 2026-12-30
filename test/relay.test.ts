import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Connection } from '../src/core/connection'
import { loadIdentity } from '../src/core/identity'
import { ShareNode } from '../src/core/node'
import { relayedFiles } from '../src/core/relay'

let root: string
let desk: ShareNode
let laptop: ShareNode
let pages: Page[]

const makeNode = (name: string) =>
  new ShareNode({
    dataDir: join(root, name, 'data'),
    defaultName: name,
    defaultSaveDir: join(root, name, 'saved'),
    port: 0,
    phonePort: 0,
    encryptedPhonePort: 0,
    agentPort: 0,
    readTailnet: async () => undefined,
    discovery: false,
  })

const until = async <T>(check: () => T | Promise<T>, timeout = 8000): Promise<NonNullable<T>> => {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Does what src/phone/app.js does in a browser. */
class Page {
  view: any
  private readonly picked = new Map<string, Buffer[]>()
  private readonly closing = new AbortController()

  private constructor(
    private readonly base: string,
    private readonly key: string,
  ) {}

  static async open(node: ShareNode, name: string): Promise<Page> {
    const url = new URL((await node.openPairing())[0]!.url)
    const base = `http://127.0.0.1:${url.port}`
    const body = JSON.stringify({ code: url.hash.slice(1), name, platform: 'ios' })
    const response = await fetch(`${base}/api/pair`, { method: 'POST', body })
    const page = new Page(base, ((await response.json()) as { key: string }).key)
    pages.push(page)
    void page.follow()
    await until(() => page.view)
    return page
  }

  close(): void {
    this.closing.abort()
  }

  call(method: string, path: string, body?: string | Buffer) {
    const headers = { authorization: `Bearer ${this.key}` }
    const sent = body === undefined ? {} : { body: typeof body === 'string' ? body : new Uint8Array(body) }
    return fetch(`${this.base}/api/${path}`, { method, headers, signal: this.closing.signal, ...sent })
  }

  save(url: string, range?: string) {
    return fetch(this.base + url, range ? { headers: { range } } : {})
  }

  target(name: string): Promise<any> {
    return until(() => this.view.devices.find((device: any) => device.name === name))
  }

  async send(to: string, files: Record<string, Buffer>): Promise<Response> {
    const list = Object.entries(files).map(([name, data]) => ({ name, size: data.length }))
    const response = await this.call('POST', 'offer', JSON.stringify({
      to: (await this.target(to)).id,
      files: list.map(({ name, size }) => ({ path: name, size })),
      items: list.map(({ name, size }) => ({ name, kind: 'file', size, fileCount: 1 })),
    }))
    if (response.ok) this.picked.set(((await response.clone().json()) as { id: string }).id, Object.values(files))
    return response
  }

  last(status: string): Promise<any> {
    return until(() => this.view.transfers.at(-1)?.status === status && this.view.transfers.at(-1))
  }

  private async follow(): Promise<void> {
    const answered = new Set<string>()
    let version = ''
    while (!this.closing.signal.aborted) {
      try {
        const update = (await (await this.call('GET', `state?v=${version}`)).json()) as any
        version = update.version
        this.view = update.view ?? this.view
        for (const { ticket, transferId, index, start, end } of this.view.wanted) {
          const file = this.picked.get(transferId)?.[index]
          if (!file || answered.has(ticket)) continue
          answered.add(ticket)
          void this.call('PUT', `wanted/${ticket}`, file.subarray(start, end + 1)).catch(() => {})
        }
        // Offers are answered before "picked" is filled.
        if (this.view.wanted.some(({ ticket }: any) => !answered.has(ticket))) version = ''
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
  }
}

const last = (node: ShareNode) => node.snapshot().transfers.at(-1)
const withStatus = (node: ShareNode, status: string) =>
  until(() => {
    const transfer = last(node)
    return transfer?.status === status ? transfer : undefined
  })
const device = (node: ShareNode, name: string) =>
  until(() => node.snapshot().devices.find((entry) => entry.name === name && entry.online))
const source = (name: string, data: string | Buffer) => {
  const path = join(root, 'source', name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  return path
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'shyrly-relay-'))
  pages = []
  desk = makeNode('desk')
  laptop = makeNode('laptop')
  await Promise.all([desk.start(), laptop.start()])
  await desk.addAddress(`127.0.0.1:${laptop.snapshot().self.port}`)
})

afterEach(async () => {
  pages.forEach((page) => page.close())
  await Promise.all([desk.stop(), laptop.stop()])
  rmSync(root, { recursive: true, force: true })
})

test('every device lists all the others, until they leave', async () => {
  const ana = await Page.open(desk, 'Ana')
  const ben = await Page.open(laptop, 'Ben')
  expect(await device(laptop, 'Ana')).toMatchObject({ kind: 'phone', through: 'desk', encrypted: false })
  expect(await device(desk, 'Ben')).toMatchObject({ kind: 'phone', through: 'laptop' })
  await Promise.all([ana.target('Ben'), ben.target('Ana')])
  expect(ana.view.devices.map((entry: any) => entry.name).sort()).toEqual(['Ben', 'desk', 'laptop'])
  expect(ben.view.devices.map((entry: any) => entry.name).sort()).toEqual(['Ana', 'desk', 'laptop'])

  desk.updateSettings({ visible: false })
  await until(() => !laptop.snapshot().devices.some((entry) => entry.name === 'Ana'))
  await until(() => !ben.view.devices.some((entry: any) => entry.name === 'Ana'))
})

test('phone to phone on one computer, with a resumed download', async () => {
  const ana = await Page.open(desk, 'Ana')
  const ben = await Page.open(desk, 'Ben')
  const photo = randomBytes(3_000_000)
  expect((await ana.send('Ben', { 'photo.jpg': photo, 'note.txt': Buffer.from('hello'), empty: Buffer.alloc(0) })).status).toBe(200)

  const offer = await ben.last('waiting')
  expect(offer).toMatchObject({ toPhone: true, peer: 'Ana' })
  const sent = await ana.last('waiting')
  expect(sent).toMatchObject({ toPhone: false, peer: 'Ben', relayed: true })
  expect(sent.items[0].url).toBeUndefined()

  const [first, second, third] = offer.items
  const rest = await ben.save(first.url, 'bytes=2000000-')
  expect(rest.status).toBe(206)
  expect(Buffer.from(await rest.arrayBuffer()).equals(photo.subarray(2_000_000))).toBe(true)
  const whole = await ben.save(first.url)
  expect(Buffer.from(await whole.arrayBuffer()).equals(photo)).toBe(true)
  expect(await (await ben.save(second.url)).text()).toBe('hello')
  expect(await (await ben.save(third.url)).text()).toBe('')
  await Promise.all([ana.last('done'), ben.last('done')])
  expect(last(desk)).toMatchObject({ peerName: 'Ben', from: { name: 'Ana' }, doneBytes: 3_000_005 })
})

test('phone to a computer it is not connected to', async () => {
  const ana = await Page.open(desk, 'Ana')
  const clip = randomBytes(5_000_000)
  // Trusting the computer in between says nothing about its phones.
  await laptop.addAddress(`127.0.0.1:${desk.snapshot().self.port}`)
  await desk.send([laptop.id], [source('first.txt', 'x')])
  laptop.respond((await withStatus(laptop, 'waiting')).id, true, true)
  await withStatus(laptop, 'done')

  await ana.send('laptop', { 'clip.mp4': clip, 'note.txt': Buffer.from('hello') })
  const offer = await withStatus(laptop, 'waiting')
  expect(offer.peerName).toBe('Ana')
  laptop.respond(offer.id, true, false)
  await withStatus(laptop, 'done')
  await ana.last('done')
  expect(readFileSync(join(root, 'laptop', 'saved', 'clip.mp4')).equals(clip)).toBe(true)
  expect(readFileSync(join(root, 'laptop', 'saved', 'note.txt'), 'utf8')).toBe('hello')
})

test('computer to a phone of another computer: files, ranges and zipped folders', async () => {
  const ana = await Page.open(desk, 'Ana')
  const file = source('digits.txt', '0123456789')
  source('album/one.txt', 'first picture')
  source('album/deep/two.txt', 'second picture')
  await laptop.send([(await device(laptop, 'Ana')).id], [file, join(root, 'source', 'album')])

  const { items, peer } = await ana.last('waiting')
  expect(peer).toBe('laptop')
  expect(await (await ana.save(items[0].url, 'bytes=4-6')).text()).toBe('456')
  expect(await (await ana.save(items[0].url)).text()).toBe('0123456789')
  const zip = Buffer.from(await (await ana.save(items[1].url)).arrayBuffer())
  for (const text of ['album/one.txt', 'album/deep/two.txt', 'second picture']) expect(zip.includes(text)).toBe(true)
  const done = await withStatus(laptop, 'done')
  expect(done.doneBytes).toBe(done.totalBytes)
  expect((await ana.save(items[0].url)).status).toBe(404)
})

test('phone to a phone of another computer', async () => {
  const ana = await Page.open(desk, 'Ana')
  const ben = await Page.open(laptop, 'Ben')
  const photo = randomBytes(4_000_000)
  await ana.send('Ben', { 'photo.jpg': photo })
  const offer = await ben.last('waiting')
  expect(offer.peer).toBe('Ana')
  const saved = await ben.save(offer.items[0].url)
  expect(Buffer.from(await saved.arrayBuffer()).equals(photo)).toBe(true)
  await Promise.all([ana.last('done'), ben.last('done'), withStatus(desk, 'done'), withStatus(laptop, 'done')])
})

test('declining and cancelling reach the other end', async () => {
  const ana = await Page.open(desk, 'Ana')
  const ben = await Page.open(laptop, 'Ben')
  const files = { 'a.txt': Buffer.from('a') }
  await ana.send('Ben', files)
  await ben.call('POST', `cancel/${(await ben.last('waiting')).id}`)
  await ana.last('declined')

  await ana.send('Ben', files)
  const { id, items } = await ben.last('waiting')
  await ana.call('POST', `cancel/${id}`)
  await ben.last('cancelled')
  expect((await ben.save(items[0].url)).status).toBe(404)

  await ana.send('laptop', files)
  laptop.respond((await withStatus(laptop, 'waiting')).id, false, false)
  await ana.last('declined')

  await laptop.send([(await device(laptop, 'Ana')).id], [source('b.txt', 'b')])
  await ana.last('waiting')
  await laptop.stop()
  expect((await ana.last('cancelled')).error).toBe('laptop took this back.')
})

test('only the right devices get to a file', async () => {
  const ana = await Page.open(desk, 'Ana')
  const ben = await Page.open(desk, 'Ben')
  expect((await ana.call('POST', 'offer', JSON.stringify({ to: 'phone-nobody', files: [], items: [] }))).status).toBe(400)
  await laptop.send([(await device(laptop, 'Ana')).id], [source('secret.txt', 'secret')])
  const { id } = await ana.last('waiting')
  expect(ben.view.transfers).toEqual([])
  await ben.call('POST', `cancel/${id}`)
  expect(last(desk)!.status).toBe('waiting')
  expect((await ben.call('PUT', `wanted/${'0'.repeat(32)}`, 'x')).status).toBe(404)

  const stranger = await loadIdentity(join(root, 'stranger'))
  const connection = new Connection(stranger, { host: '127.0.0.1', port: laptop.snapshot().self.port })
  expect((await connection.json('GET', `/files/${id}/0`)).status).toBe(404)
  // Another computer naming the same phone gets an entry of its own.
  const { id: anaId } = desk.snapshot().phones.find(({ name }) => name === 'Ana')!
  await connection.json('POST', '/phones', { phones: [{ id: anaId, name: 'Fake', platform: 'ios' }] })
  connection.close()
  expect(await device(laptop, 'Ana')).toMatchObject({ id: `${anaId}@${desk.id}`, through: 'desk' })
})

test('relayedFiles refuses items that do not match their files', () => {
  const open = () => { throw new Error('Not opened') }
  const file = { path: '../a.txt', size: 3 }
  const item = { name: 'a.txt', kind: 'file' as const, size: 3, fileCount: 1 }
  expect(relayedFiles([item], [file], open)).toMatchObject([{ path: 'a.txt', size: 3, item: 0 }])
  expect(relayedFiles([{ ...item, size: 4 }], [file], open)).toBeUndefined()
  expect(relayedFiles([item], [file, file], open)).toBeUndefined()
  expect(relayedFiles([{ ...item, fileCount: 2, size: 6 }], [file, file], open)).toBeUndefined()
})
