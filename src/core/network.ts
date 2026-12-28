import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'

export interface Interface {
  name: string
  address: string
  broadcast: string
}

const toInt = (ip: string): number =>
  ip.split('.').reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0)
const toIp = (value: number): string =>
  [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.')

export const broadcastOf = (address: string, netmask: string): string =>
  toIp((toInt(address) | ~toInt(netmask)) >>> 0)

/** IPv4 networks where devices can hear each other's announcements. */
export function lanInterfaces(): Interface[] {
  return Object.entries(networkInterfaces())
    .flatMap(([name, entries]) => (entries ?? []).map((entry) => ({ ...entry, name })))
    .filter(
      (entry) =>
        entry.family === 'IPv4' &&
        !entry.internal &&
        !entry.address.startsWith('169.254.') &&
        // Point-to-point tunnels such as Tailscale carry no multicast.
        entry.netmask !== '255.255.255.255',
    )
    .map(({ name, address, netmask }) => ({ name, address, broadcast: broadcastOf(address, netmask) }))
}

/** The local address used to reach the internet. Connecting a UDP socket sends nothing. */
const routedAddress = (): Promise<string | undefined> =>
  new Promise((resolve) => {
    const socket = createSocket('udp4')
    const finish = (address?: string): void => {
      socket.close()
      resolve(address)
    }
    socket.once('error', () => finish())
    socket.connect(53, '8.8.8.8', () => finish(socket.address().address))
  })

const VIRTUAL = /vethernet|virtual|vmware|vbox|docker|wsl|^br-|^virbr|^veth/i

/** Networks a phone could be on, the most likely one first. */
export async function phoneInterfaces(): Promise<Interface[]> {
  const routed = await routedAddress()
  const all = lanInterfaces().sort((a, b) => Number(b.address === routed) - Number(a.address === routed))
  // Networks of virtual machines only matter when there is nothing else.
  const real = all.filter(({ name, address }) => address === routed || !VIRTUAL.test(name))
  return real.length > 0 ? real : all
}

/** Splits "host", "host:port" or "[v6]:port". */
export function parseAddress(input: string, defaultPort: number): { host: string; port: number } {
  const text = input.trim()
  const match = /^\[([0-9a-f:.]+)\](?::(\d+))?$/i.exec(text) ?? /^([^\s:/]+)(?::(\d+))?$/.exec(text)
  const port = match?.[2] ? Number(match[2]) : defaultPort
  if (match && port > 0 && port < 65536) return { host: match[1]!, port }
  if (/^[0-9a-f:]+$/i.test(text) && text.includes('::')) return { host: text, port: defaultPort }
  throw new Error('Enter an IP address or computer name, such as 192.168.1.20.')
}
