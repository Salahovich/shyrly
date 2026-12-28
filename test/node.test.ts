import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Connection } from '../src/core/connection'
import { loadIdentity } from '../src/core/identity'
import { ShareNode } from '../src/core/node'
import type { Transfer } from '../src/shared/types'

let root: string
let alice: ShareNode
let bob: ShareNode

const makeNode = (name: string, discoveryPort?: number) =>
  new ShareNode({
    dataDir: join(root, name, 'data'),
    defaultName: name,
    defaultSaveDir: join(root, name, 'saved'),
    port: 0,
    phonePort: 0,
    discovery: discoveryPort !== undefined,
    discoveryPort,
  })

const until = async <T>(check: () => T | undefined | false, timeout = 8000): Promise<T> => {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const last = (node: ShareNode): Transfer | undefined => node.snapshot().transfers.at(-1)
const withStatus = (node: ShareNode, status: Transfer['status']) =>
  until(() => last(node)?.status === status && last(node))
const saved = (...parts: string[]) => join(root, 'bob', 'saved', ...parts)
const source = (name: string, data: string | Buffer) => {
  const path = join(root, 'source', name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  return path
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'shyrly-test-'))
  alice = makeNode('alice')
  bob = makeNode('bob')
  await Promise.all([alice.start(), bob.start()])
  await alice.addAddress(`127.0.0.1:${bob.snapshot().self.port}`)
})

afterEach(async () => {
  await Promise.all([alice.stop(), bob.stop()])
  rmSync(root, { recursive: true, force: true })
})

test('adding an address makes both devices see each other', () => {
  expect(alice.snapshot().devices).toMatchObject([{ id: bob.id, name: 'bob', online: true }])
  expect(bob.snapshot().devices).toMatchObject([{ id: alice.id, name: 'alice', online: true }])
})

test('devices on one network find each other and notice when one leaves', async () => {
  const carol = makeNode('carol', 53999)
  const dave = makeNode('dave', 53999)
  await Promise.all([carol.start(), dave.start()])
  const sees = (node: ShareNode, id: string) => node.snapshot().devices.some((device) => device.id === id)
  await until(() => sees(carol, dave.id) && sees(dave, carol.id))
  await dave.stop()
  await until(() => !sees(carol, dave.id))
  await carol.stop()
})

test('sends files and folders after the receiver accepts', async () => {
  const big = randomBytes(12_000_000)
  const file = source('clip.bin', big)
  source('album/one.txt', 'one')
  source('album/deep/two.txt', 'two')
  source('album/empty.txt', '')
  await alice.send([bob.id], [file, join(root, 'source', 'album')])

  const offer = await withStatus(bob, 'waiting')
  expect(offer.items.map(({ name, kind, fileCount }) => [name, kind, fileCount])).toEqual([
    ['clip.bin', 'file', 1],
    ['album', 'folder', 3],
  ])
  expect(existsSync(saved('clip.bin'))).toBe(false)
  bob.respond(offer.id, true, false)

  await Promise.all([withStatus(alice, 'done'), withStatus(bob, 'done')])
  expect(readFileSync(saved('clip.bin')).equals(big)).toBe(true)
  expect(readFileSync(saved('album', 'deep', 'two.txt'), 'utf8')).toBe('two')
  expect(readFileSync(saved('album', 'empty.txt'), 'utf8')).toBe('')
  expect(last(alice)!.doneBytes).toBe(last(alice)!.totalBytes)
  expect(readdirSync(saved()).sort()).toEqual(['album', 'clip.bin'])
})

test('declining saves nothing', async () => {
  await alice.send([bob.id], [source('a.txt', 'a')])
  bob.respond((await withStatus(bob, 'waiting')).id, false, true)
  await Promise.all([withStatus(alice, 'declined'), withStatus(bob, 'declined')])
  expect(existsSync(saved())).toBe(false)
  expect(bob.snapshot().settings.trusted).toEqual([])
})

test('a trusted device skips the question and never overwrites', async () => {
  const file = source('a.txt', 'first')
  await alice.send([bob.id], [file])
  bob.respond((await withStatus(bob, 'waiting')).id, true, true)
  await withStatus(alice, 'done')
  writeFileSync(file, 'second')
  await alice.send([bob.id], [file])
  await until(() => alice.snapshot().transfers.filter((t) => t.status === 'done').length === 2)
  expect(readFileSync(saved('a.txt'), 'utf8')).toBe('first')
  expect(readFileSync(saved('a (2).txt'), 'utf8')).toBe('second')
})

test('taking an offer back withdraws it from the receiver', async () => {
  await alice.send([bob.id], [source('a.txt', 'a')])
  await withStatus(bob, 'waiting')
  await alice.cancel(last(alice)!.id)
  expect((await withStatus(bob, 'cancelled')).error).toContain('took this back')
})

test.each(['sender', 'receiver'])('cancelling by the %s stops both and leaves no parts', async (who) => {
  await alice.send([bob.id], [source('big.bin', Buffer.alloc(400_000_000))])
  bob.respond((await withStatus(bob, 'waiting')).id, true, false)
  await until(() => last(bob)!.doneBytes > 0)
  const node = who === 'sender' ? alice : bob
  await node.cancel(last(node)!.id)
  await Promise.all([withStatus(alice, 'cancelled'), withStatus(bob, 'cancelled')])
  await until(() => readdirSync(saved()).length === 0)
})

test('reports a receiver that disappears', async () => {
  await alice.send([bob.id], [source('a.txt', 'a')])
  await withStatus(bob, 'waiting')
  await bob.stop()
  expect((await until(() => last(alice)!.status !== 'waiting' && last(alice)!)).status).not.toBe('done')
})

test('refuses to send when another device answers at the address', async () => {
  const mallory = await loadIdentity(join(root, 'mallory'))
  const connection = new Connection(mallory, {
    host: '127.0.0.1',
    port: bob.snapshot().self.port,
    expectedId: alice.id,
  })
  await expect(connection.json('POST', '/hello', {})).rejects.toThrow('Another device')
  connection.close()
})

test('hostile offers cannot escape the save folder or touch another transfer', async () => {
  const mallory = await loadIdentity(join(root, 'mallory'))
  const target = { host: '127.0.0.1', port: bob.snapshot().self.port, expectedId: bob.id }
  const connection = new Connection(mallory, target)
  const id = '00000000-0000-4000-8000-000000000000'
  const offered = connection.json('POST', '/offer', {
    id,
    from: { name: 'mallory', platform: 'linux', port: 1 },
    items: [{ name: 'x', kind: 'file', size: 4, fileCount: 1 }],
    files: [{ path: '../../..\\evil.txt', size: 4 }],
  })
  bob.respond((await withStatus(bob, 'waiting')).id, true, false)
  expect((await offered).status).toBe(200)

  const stranger = new Connection(await loadIdentity(join(root, 'stranger')), target)
  expect((await stranger.json('GET', `/transfers/${id}`)).status).toBe(404)
  stranger.close()

  const { Readable } = await import('node:stream')
  await connection.upload(`/transfers/${id}/0`, Readable.from([Buffer.from('evil')]), 4, {
    signal: new AbortController().signal,
    idleTimeout: 5000,
  })
  connection.close()
  const everything = readdirSync(root, { recursive: true }).map(String)
  const written = everything.filter((path) => path.endsWith('evil.txt'))
  expect(written).toHaveLength(1)
  expect(written[0]).toContain(join('bob', 'saved'))
})
