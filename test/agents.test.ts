import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { agentName } from '../src/core/agents'
import { ShareNode } from '../src/core/node'
import { looksSecret } from '../src/core/secrets'

let root: string
let alice: ShareNode
let bob: ShareNode

const makeNode = (name: string) =>
  new ShareNode({
    dataDir: join(root, name, 'data'),
    defaultName: name,
    defaultSaveDir: join(root, name, 'saved'),
    port: 0,
    phonePort: 0,
    encryptedPhonePort: 0,
    agentPort: 0,
    discovery: false,
    readTailnet: async () => undefined,
  })
const until = async <T>(check: () => T): Promise<NonNullable<T>> => {
  for (let tries = 0; tries < 500; tries++) {
    const value = check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting')
}
const source = (name: string, data = 'data') => {
  const path = join(root, 'source', name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  return path
}
const post = (body: object, headers: Record<string, string> = {}) => {
  const { url, key } = alice.agentSetup()
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${key}`,
      'user-agent': 'claude-code/2.1.0',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
  })
}
const rpc = async (method: string, params: object) => {
  const text = await (await post({ method, params })).text()
  return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result
}
const tool = async (name: string, args: object = {}) => {
  const { content, isError } = await rpc('tools/call', { name, arguments: args })
  const [{ text }] = content
  return isError ? { error: text as string } : JSON.parse(text)
}
const asked = () => until(() => alice.snapshot().agentRequests[0])

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'shyrly-agent-'))
  alice = makeNode('alice')
  bob = makeNode('bob')
  await Promise.all([alice.start(), bob.start()])
  await alice.addAddress(`127.0.0.1:${bob.snapshot().self.port}`)
  await alice.setAgentAccess(true)
})

afterEach(async () => {
  await Promise.all([alice.stop(), bob.stop()])
  rmSync(root, { recursive: true, force: true })
})

test('agents see the tools and devices, but nothing that belongs to the user', async () => {
  const hello = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'claude-code', version: '1' },
  })
  expect(hello).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'shyrly' } })
  const { tools } = await rpc('tools/list', {})
  expect(tools.map(({ name }: { name: string }) => name)).toEqual([
    'list_devices',
    'send_files',
    'get_transfer',
    'cancel_transfer',
  ])
  expect(await tool('list_devices')).toMatchObject([
    { name: 'bob', online: true, verified: false, needsApproval: true },
  ])
  await alice.send([bob.id], [source('private.txt')])
  const { id } = alice.snapshot().transfers[0]!
  expect((await tool('get_transfer', { id })).error).toContain('no transfer')
  expect((await tool('cancel_transfer', { id })).error).toContain('no transfer')
})

test('nothing leaves before the user allows it', async () => {
  const sending = tool('send_files', { device: 'BOB', paths: [source('report.pdf')] })
  const request = await asked()
  expect(request).toMatchObject({ agent: 'Claude Code', peerName: 'bob', canAlwaysAllow: false, secrets: [] })
  expect(bob.snapshot().transfers).toEqual([])
  expect(await tool('get_transfer', { id: request.id })).toMatchObject({ status: 'needs_approval' })

  alice.answerAgent(request.id, true, true)
  const offer = await until(() => bob.snapshot().transfers[0])
  bob.respond(offer.id, true, false)
  expect(await sending).toMatchObject({ id: request.id, status: 'done' })
  expect(readFileSync(join(root, 'bob', 'saved', 'report.pdf'), 'utf8')).toBe('data')
  expect(alice.snapshot().transfers[0]!.agent).toBe('Claude Code')
  // bob was never verified, so "always" did not stick.
  expect(alice.snapshot().settings.agentDevices).toEqual([])
})

test('declining, cancelling and turning access off all stop a request', async () => {
  const paths = [source('a.txt')]
  const declined = tool('send_files', { device: 'bob', paths })
  alice.answerAgent((await asked()).id, false, false)
  expect(await declined).toMatchObject({ status: 'declined' })

  const cancelled = tool('send_files', { device: 'bob', paths })
  await tool('cancel_transfer', { id: (await asked()).id })
  expect(await cancelled).toMatchObject({ status: 'cancelled' })

  const pending = tool('send_files', { device: 'bob', paths }).catch(() => 'cut off')
  await asked()
  await alice.setAgentAccess(false)
  await pending
  expect(alice.snapshot().agentRequests).toEqual([])
  expect(bob.snapshot().transfers).toEqual([])
})

test('"always" holds for a verified device, except for secrets, and ends with the verification', async () => {
  await alice.startVerification(bob.id)
  alice.finishVerification(true)
  bob.finishVerification(true)
  const send = (path: string) => tool('send_files', { device: 'bob', paths: [path] })
  const first = send(source('one.txt'))
  const request = await asked()
  expect(request.canAlwaysAllow).toBe(true)
  alice.answerAgent(request.id, true, true)
  bob.respond((await until(() => bob.snapshot().transfers[0])).id, true, true)
  expect(await first).toMatchObject({ status: 'done' })

  expect(await send(source('two.txt'))).toMatchObject({ status: 'done' })

  source('project/readme.md')
  const secret = source('project/.env', 'KEY=1')
  const third = send(join(root, 'source', 'project'))
  const second = await asked()
  expect(second.secrets).toEqual([expect.stringMatching(/project.\.env$/)])
  expect(second.canAlwaysAllow).toBe(false)
  alice.answerAgent(second.id, false, false)
  await third
  expect(secret).toContain('.env')

  alice.unverify(bob.id)
  expect(alice.snapshot().settings.agentDevices).toEqual([])
})

test('refuses paths that are unsafe to even look at', async () => {
  const send = async (path: string) => (await tool('send_files', { device: 'bob', paths: [path] })).error
  for (const path of ['\\\\evil\\share\\x', '//evil/share/x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x']) {
    expect(await send(path)).toContain('Network paths')
  }
  expect(await send('relative.txt')).toContain('absolute path')
  expect(await send(join(root, 'alice', 'data', 'identity.json'))).toContain('own keys')
  expect(await send(join(root, 'alice'))).toContain('own keys')
  expect(await send(join(root, 'missing.txt'))).toContain('moved or deleted')
  expect((await tool('send_files', { device: 'nobody', paths: [source('a')] })).error).toContain('no device')
  expect(alice.snapshot().agentRequests).toEqual([])
})

test('only local programs with the current key get in', async () => {
  const list = { method: 'tools/list', params: {} }
  expect((await post(list)).status).toBe(200)
  expect((await post(list, { authorization: 'Bearer nope' })).status).toBe(401)
  expect((await post(list, { origin: 'http://localhost:3000' })).status).toBe(403)
  const { url, key } = alice.agentSetup()
  const rebound = await new Promise((resolve) => {
    const headers = { host: 'evil.example', authorization: `Bearer ${key}` }
    request(url, { method: 'POST', headers }, (res) => resolve(res.statusCode)).end('{}')
  })
  expect(rebound).toBe(403)
  alice.resetAgentKey()
  expect((await post(list, { authorization: `Bearer ${key}` })).status).toBe(401)
  await alice.setAgentAccess(false)
  await expect(post(list)).rejects.toThrow()
})

test('agentName', () => {
  expect(agentName('claude-code/2.1.3 (cli)')).toBe('Claude Code')
  expect(agentName('codex_cli_rs/0.171')).toBe('Codex')
  expect(agentName('my-bot/1')).toBe('my-bot')
  expect([agentName('node'), agentName(undefined)]).toEqual(['An agent', 'An agent'])
})

test('looksSecret', () => {
  const secret = ['C:\\Users\\me\\.ssh\\config', '/app/.env', '/app/.env.local', '/k/server.PEM', '/x/id_ed25519']
  const fine = ['/docs/report.pdf', '/src/environment.ts', '/music/key of life.mp3', '/a/ssh/notes.txt']
  expect(secret.filter((path) => !looksSecret(path))).toEqual([])
  expect(fine.filter(looksSecret)).toEqual([])
})
