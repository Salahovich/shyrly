import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { broadcastOf, parseAddress } from '../src/core/network'
import { safeSegments, uniqueName } from '../src/core/paths'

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
