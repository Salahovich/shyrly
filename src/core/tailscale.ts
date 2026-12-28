import { execFile } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface Tailnet {
  /** Addresses of the user's own computers that are online. */
  computers: string[]
  /** Device names by address, phones included. */
  names: Map<string, string>
}

/** True for addresses Tailscale hands out. Traffic to them is always encrypted. */
export function isTailscaleAddress(address: string): boolean {
  if (address.toLowerCase().startsWith('fd7a:115c:a1e0:')) return true
  const [first, second] = address.split('.').map(Number)
  return first === 100 && second! >= 64 && second! <= 127
}

/** This device's address on the tailnet, if it is connected to one. */
export const tailscaleAddress = (): string | undefined =>
  Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    // Some internet providers use the same range, but not for a network of one.
    .find(
      ({ family, address, netmask }) =>
        family === 'IPv4' && netmask === '255.255.255.255' && isTailscaleAddress(address),
    )?.address

const COMPUTERS = new Set(['windows', 'macOS', 'linux'])

export function parseTailscaleStatus(text: string): Tailnet | undefined {
  const status = JSON.parse(text)
  if (status.BackendState !== 'Running') return undefined
  const tailnet: Tailnet = { computers: [], names: new Map() }
  for (const peer of Object.values<any>(status.Peer ?? {})) {
    // A tailnet can be shared with other people. Only this user's own devices count.
    if (peer.UserID !== status.Self?.UserID || peer.Tags?.length > 0) continue
    const address = peer.TailscaleIPs?.[0]
    if (typeof address !== 'string') continue
    if (peer.HostName) tailnet.names.set(address, String(peer.HostName))
    if (peer.Online && COMPUTERS.has(peer.OS)) tailnet.computers.push(address)
  }
  return tailnet
}

// Full paths where possible, so that nothing else named "tailscale" gets started.
const programs = (): string[] => {
  if (process.platform === 'win32') {
    return [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/usr/local/bin/tailscale',
      '/opt/homebrew/bin/tailscale',
    ]
  }
  return ['/usr/bin/tailscale', '/usr/local/bin/tailscale', 'tailscale']
}

/** Undefined when Tailscale is missing, signed out or turned off. */
export async function readTailnet(): Promise<Tailnet | undefined> {
  for (const program of programs()) {
    try {
      const { stdout } = await run(program, ['status', '--json'], {
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 16 << 20,
      })
      return parseTailscaleStatus(stdout)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
    }
  }
  return undefined
}
