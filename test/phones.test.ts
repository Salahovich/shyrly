import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ShareNode } from '../src/core/node'
import { parseRange } from '../src/core/phones'
import { allowScript, allowsIncoming } from '../src/main/firewall'

let root: string
let node: ShareNode
let base: string
let code: string

const options = () => ({
  dataDir: join(root, 'data'),
  defaultName: 'Desk',
  defaultSaveDir: join(root, 'saved'),
  port: 0,
  phonePort: 0,
  discovery: false,
})

const call = (method: string, path: string, key?: string, body?: unknown) =>
  fetch(`${base}/api/${path}`, {
    method,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
const pair = async (name = 'iPhone') => {
  const response = await call('POST', 'pair', undefined, { code, name, platform: 'ios' })
  return ((await response.json()) as { key: string }).key
}
const view = async (key: string, known = '') => {
  const response = await call('GET', `state?v=${known}`, key)
  return (await response.json()) as { version: string; view: any }
}
const until = async <T>(check: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (let tries = 0; tries < 400; tries++) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting')
}
const phones = () => node.snapshot().devices.filter((device) => device.kind === 'phone')
const last = () => node.snapshot().transfers.at(-1)!
const source = (name: string, data: string | Buffer) => {
  const path = join(root, 'source', name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  return path
}
const openPairing = async () => {
  const url = new URL((await node.openPairing())[0]!)
  base = `http://127.0.0.1:${url.port}`
  code = url.hash.slice(1)
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'shyrly-phone-'))
  node = new ShareNode(options())
  await node.start()
  await openPairing()
})

afterEach(async () => {
  await node.stop()
  rmSync(root, { recursive: true, force: true })
})

test('phones join with the code and get distinct names', async () => {
  expect(await (await fetch(base)).text()).toContain('/app.js')
  await pair()
  await pair()
  expect(phones().map(({ name, online }) => [name, online])).toEqual([
    ['iPhone', true],
    ['iPhone 2', true],
  ])
})

test('nobody gets in without the code or a key', async () => {
  expect((await call('GET', 'state')).status).toBe(401)
  expect((await call('GET', 'state', 'a'.repeat(64))).status).toBe(401)
  const valid = code
  code = 'WRONG'
  for (let tries = 0; tries < 10; tries++) expect(await pair()).toBeUndefined()
  code = valid
  expect(await pair()).toBeUndefined()
})

test('the server stops when no phone needs it, and codes die with the dialog', async () => {
  await node.closePairing()
  await expect(fetch(base)).rejects.toThrow()
  await openPairing()
  const key = await pair()
  await node.closePairing()
  expect(await pair('Late phone')).toBeUndefined()
  expect((await call('GET', 'state', key)).status).toBe(200)
  await node.forgetPhone(phones()[0]!.id)
  await expect(fetch(base)).rejects.toThrow()
  expect(phones()).toEqual([])
})

test('a phone stays connected across a restart', async () => {
  const key = await pair()
  await node.stop()
  node = new ShareNode(options())
  await node.start()
  expect(phones()).toMatchObject([{ name: 'iPhone', online: false }])
  await openPairing()
  await view(key)
  expect(phones()).toMatchObject([{ name: 'iPhone', online: true }])
})

test('phone to computer: asks first, then saves', async () => {
  const key = await pair()
  const files = [{ path: '../photo.jpg', size: 5 }, { path: 'note.txt', size: 0 }]
  const items = files.map(({ path, size }) => ({ name: path, kind: 'file', size, fileCount: 1 }))
  const { id } = (await (await call('POST', 'offer', key, { files, items })).json()) as { id: string }
  expect((await call('PUT', `upload/${id}/0`, key, 'hello')).status).toBe(410)
  expect(last()).toMatchObject({ direction: 'in', status: 'waiting', peerName: 'iPhone' })
  node.respond(id, true, false)
  await until(() => last().status === 'active')

  const stranger = await pair('Other')
  expect((await call('PUT', `upload/${id}/0`, stranger, 'hello')).status).toBe(404)

  expect((await call('PUT', `upload/${id}/0`, key, 'hello')).status).toBe(200)
  expect((await call('PUT', `upload/${id}/1`, key, '')).status).toBe(200)
  expect(last().status).toBe('done')
  expect(readFileSync(join(root, 'saved', '_', 'photo.jpg'), 'utf8')).toBe('hello')
  expect(readFileSync(join(root, 'saved', 'note.txt'), 'utf8')).toBe('')
})

test('computer to phone: files, ranges and zipped folders', async () => {
  const key = await pair()
  const { version } = await view(key)
  const pending = view(key, version)
  const file = source('naïve "clip".txt'.replaceAll('"', "'"), '0123456789')
  source('album/one.txt', 'first picture')
  source('album/deep/two.txt', 'second picture')
  await node.send([phones()[0]!.id], [file, join(root, 'source', 'album')])

  const [offered] = (await pending).view.transfers
  expect(offered).toMatchObject({ toPhone: true, status: 'waiting' })
  const [single, folder] = offered.items

  const part = await fetch(base + single.url, { headers: { range: 'bytes=4-6' } })
  expect([part.status, await part.text(), part.headers.get('content-range')]).toEqual([206, '456', 'bytes 4-6/10'])
  expect(last().status).not.toBe('done')

  const whole = await fetch(base + single.url)
  expect(await whole.text()).toBe('0123456789')
  expect(whole.headers.get('content-disposition')).toContain("filename*=UTF-8''na%C3%AFve%20%27clip%27.txt")
  await until(() => last().status === 'waiting')

  const zip = Buffer.from(await (await fetch(base + folder.url)).arrayBuffer())
  expect(zip.subarray(0, 2).toString()).toBe('PK')
  for (const text of ['album/one.txt', 'album/deep/two.txt', 'second picture']) expect(zip.includes(text)).toBe(true)
  await until(() => last().status === 'done')
  expect(last().doneBytes).toBe(last().totalBytes)
})

test('declining on the phone and cancelling on the computer', async () => {
  const key = await pair()
  const send = () => node.send([phones()[0]!.id], [source('a.txt', 'a')])
  await send()
  await call('POST', `cancel/${last().id}`, key)
  expect(last().status).toBe('declined')

  await send()
  const { url } = (await view(key)).view.transfers.at(-1).items[0]
  await node.cancel(last().id)
  expect((await fetch(base + url)).status).toBe(404)
  expect((await view(key)).view.transfers.at(-1).status).toBe('cancelled')
})

test('parseRange', () => {
  expect(parseRange('bytes=5-', 10)).toEqual({ start: 5, end: 9 })
  expect(parseRange('bytes=0-99', 10)).toEqual({ start: 0, end: 9 })
  for (const odd of [undefined, 'bytes=-5', 'bytes=10-', 'bytes=0-1,3-4']) expect(parseRange(odd, 10)).toBeUndefined()
})

test('allowsIncoming reads Windows firewall rules', () => {
  const app = 'C:\\Apps\\Shyrly.exe'
  const rule = (action: string, extra = '') =>
    `v2.30|Action=${action}|Active=TRUE|Dir=In|${extra}App=c:\\apps\\shyrly.exe|Name=Shyrly|`
  expect(allowsIncoming([], app, 'Public')).toBe(false)
  expect(allowsIncoming([rule('Allow')], app, 'Public')).toBe(true)
  expect(allowsIncoming([rule('Allow', 'Protocol=17|')], app, 'Public')).toBe(false)
  expect(allowsIncoming([rule('Allow', 'Profile=Private|')], app, 'Public')).toBe(false)
  expect(allowsIncoming([rule('Allow', 'Profile=Private|Profile=Public|')], app, 'Public')).toBe(true)
  expect(allowsIncoming([rule('Allow'), rule('Block', 'Profile=Public|')], app, 'Public')).toBe(false)
  expect(allowsIncoming([rule('Allow').replace('TRUE', 'FALSE')], app, 'Public')).toBe(false)
  expect(allowScript("C:\\It's\\a.exe")).toContain("'C:\\It''s\\a.exe'")
})
