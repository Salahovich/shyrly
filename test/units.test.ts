import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { broadcastOf, parseAddress } from '../src/core/network'
import { safeSegments, uniqueName } from '../src/core/paths'
import { isTailscaleAddress, parseTailscaleStatus } from '../src/core/tailscale'

test('safeSegments strips traversal and names Windows cannot store', () => {
  expect(safeSegments('../../etc/passwd')).toEqual(['etc', 'passwd'])
  expect(safeSegments('C:\\Windows\\x.txt')).toEqual(['C_', 'Windows', 'x.txt'])
  expect(safeSegments('a/con/nul.txt/b. ')).toEqual(['a', '_con', '_nul.txt', 'b'])
  expect(safeSegments('file.txt:stream')).toEqual(['file.txt_stream'])
  expect(safeSegments('... /ok')).toEqual(['_', 'ok'])
})

test('uniqueName counts up before the extension', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shyrly-unit-'))
  writeFileSync(join(dir, 'a.txt'), '')
  expect(uniqueName(dir, 'b.txt')).toBe('b.txt')
  expect(uniqueName(dir, 'a.txt')).toBe('a (2).txt')
  expect(uniqueName(dir, 'a.txt', new Set(['a (2).txt']))).toBe('a (3).txt')
  rmSync(dir, { recursive: true })
})

test('broadcastOf and parseAddress', () => {
  expect(broadcastOf('192.168.100.10', '255.255.255.0')).toBe('192.168.100.255')
  expect(broadcastOf('172.22.16.1', '255.255.240.0')).toBe('172.22.31.255')
  expect(parseAddress(' 10.0.0.5 ', 1)).toEqual({ host: '10.0.0.5', port: 1 })
  expect(parseAddress('desk:99', 1)).toEqual({ host: 'desk', port: 99 })
  expect(parseAddress('[fe80::1]:99', 1)).toEqual({ host: 'fe80::1', port: 99 })
  expect(() => parseAddress('http://x/', 1)).toThrow()
  expect(() => parseAddress('x:99999', 1)).toThrow()
})

test('isTailscaleAddress', () => {
  const inside = ['100.64.0.1', '100.127.255.254', 'fd7a:115c:a1e0::1']
  const outside = ['100.63.0.1', '100.128.0.1', '192.168.1.1', 'fe80::1', '']
  expect(inside.every(isTailscaleAddress)).toBe(true)
  expect(outside.some(isTailscaleAddress)).toBe(false)
})

test('parseTailscaleStatus keeps to computers of the same user', () => {
  const peer = (HostName: string, ip: string, extra = {}) => ({
    HostName,
    UserID: 1,
    OS: 'linux',
    Online: true,
    TailscaleIPs: [ip],
    ...extra,
  })
  const status = {
    BackendState: 'Running',
    Self: { UserID: 1 },
    Peer: {
      a: peer('laptop', '100.64.0.1'),
      b: peer('asleep', '100.64.0.2', { Online: false }),
      c: peer('phone', '100.64.0.3', { OS: 'android' }),
      d: peer('colleague', '100.64.0.4', { UserID: 2 }),
      e: peer('server', '100.64.0.5', { Tags: ['tag:prod'] }),
    },
  }
  const tailnet = parseTailscaleStatus(JSON.stringify(status))!
  expect(tailnet.computers).toEqual(['100.64.0.1'])
  expect([...tailnet.names.values()]).toEqual(['laptop', 'asleep', 'phone'])
  expect(parseTailscaleStatus('{"BackendState":"Stopped"}')).toBeUndefined()
})
