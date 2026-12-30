import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { X509Certificate } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PhoneCertificates } from '../src/core/certificates'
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
  encryptedPhonePort: 0,
  agentPort: 0,
  readTailnet: async () => undefined,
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
  const url = new URL((await node.openPairing())[0]!.url)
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
  const icon = await fetch(`${base}/icon.svg`)
  expect(icon.headers.get('content-type')).toBe('image/svg+xml')
  for (const name of ['dm-sans', 'dm-sans-ext']) {
    const font = Buffer.from(await (await fetch(`${base}/${name}.woff2`)).arrayBuffer())
    expect(font.subarray(0, 4).toString()).toBe('wOF2')
  }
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

/** Like a browser that trusts only the installed authority. */
const secureCall = (url: string, authority: string | undefined, path: string, key?: string, body?: unknown) =>
  new Promise<{ status: number; body: any }>((resolve, reject) => {
    const { hostname, port } = new URL(url)
    const headers = key ? { authorization: `Bearer ${key}` } : {}
    const options = { hostname, port, path, headers, method: body ? 'POST' : 'GET', ca: authority, agent: false as const }
    request(options, async (res) => {
      let text = ''
      for await (const chunk of res) text += chunk
      resolve({ status: res.statusCode!, body: JSON.parse(text) })
    })
      .on('error', reject)
      .end(body && JSON.stringify(body))
  })

test('a phone with the certificate gets an encrypted connection and a new key', async () => {
  const [link] = await node.openPairing()
  const { url, certificateUrl, fingerprint } = link!.encrypted!
  const plain = new URL(link!.url)
  base = plain.origin
  code = plain.hash.slice(1)
  const oldKey = await pair()
  const id = phones()[0]!.id
  expect(phones()[0]!.encrypted).toBe(false)

  const authority = new X509Certificate(
    Buffer.from(await (await fetch(new URL('/shyrly.crt', certificateUrl))).arrayBuffer()),
  )
  expect(authority.fingerprint256).toBe(fingerprint)
  expect(authority.ca).toBe(true)

  const secret = new URL(url).hash.slice(1)
  const hello = { code: secret, name: 'iPhone', platform: 'ios' }
  expect((await call('POST', 'pair', undefined, hello)).status).toBe(403)
  await expect(secureCall(url, undefined, '/api/pair', undefined, hello)).rejects.toThrow()
  const { body } = await secureCall(url, authority.toString(), '/api/pair', undefined, hello)
  expect(phones()).toMatchObject([{ id, encrypted: true }])
  expect((await call('GET', 'state', oldKey)).status).toBe(401)
  const state = await secureCall(url, authority.toString(), '/api/state?v=', body.key)
  expect(state.body.view.encrypted).toBe(true)
})

test('certificates cover one network, are reused, and leave no authority key behind', async () => {
  const dir = join(root, 'certificates')
  const store = new PhoneCertificates(dir)
  await store.ensure('192.168.7.20', 'Desk')
  const first = store.authorityFor('192.168.7.99')!.fingerprint
  await new PhoneCertificates(dir).ensure('192.168.7.55', 'Desk')
  expect(new PhoneCertificates(dir).authorityFor('192.168.7.1')!.fingerprint).toBe(first)
  expect(store.contextFor('192.168.8.1')).toBeUndefined()

  const [entry] = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8'))
  const [authority, cert] = [entry.authority, entry.cert].map((pem) => new X509Certificate(pem))
  expect(cert!.verify(authority!.publicKey)).toBe(true)
  expect(cert!.ca).toBe(false)
  expect([cert!.checkIP('192.168.7.200'), cert!.checkIP('192.168.8.1')]).toEqual(['192.168.7.200', undefined])
  const { createPrivateKey } = await import('node:crypto')
  const key = createPrivateKey(entry.key)
  expect([cert!.checkPrivateKey(key), authority!.checkPrivateKey(key)]).toEqual([true, false])
})
