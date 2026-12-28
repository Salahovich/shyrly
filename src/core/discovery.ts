import { createSocket, type Socket } from 'node:dgram'
import { lanInterfaces } from './network'

const GROUP = '239.255.83.72'
const ANNOUNCE_MS = 3000

export interface Announcement {
  id: string
  name: string
  platform: string
  port: number
}

interface Message extends Announcement {
  app: 'shyrly'
  v: 1
  type: 'hello' | 'bye'
  /** Asks listeners to answer right away instead of at their next announcement. */
  ask?: boolean
}

interface Options {
  port: number
  /** Undefined while this device is hidden. */
  self: () => Announcement | undefined
  selfId: string
  onHello: (peer: Announcement, address: string) => void
  onBye: (id: string) => void
}

/** Finds devices on the local network through UDP multicast and broadcast. */
export class LanDiscovery {
  private listener?: Socket
  private readonly senders = new Map<string, Socket>()
  private timer?: NodeJS.Timeout

  constructor(private readonly options: Options) {}

  start(): void {
    const listener = createSocket({ type: 'udp4', reuseAddr: true })
    this.listener = listener
    listener.on('message', (data, from) => this.receive(data, from.address))
    listener.on('error', (error) => console.warn('Discovery listener failed', error))
    listener.bind(this.options.port, () => {
      this.refreshInterfaces()
      this.announce(true)
      setTimeout(() => this.announce(true), 700).unref()
    })
    this.timer = setInterval(() => {
      this.refreshInterfaces()
      this.announce(false)
    }, ANNOUNCE_MS)
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    await this.sayBye()
    for (const socket of this.senders.values()) socket.close()
    this.senders.clear()
    this.listener?.close()
    this.listener = undefined
  }

  announce(ask: boolean): void {
    const self = this.options.self()
    if (self) this.broadcast({ app: 'shyrly', v: 1, type: 'hello', ...self, ask })
  }

  async sayBye(): Promise<void> {
    const { selfId: id } = this.options
    await this.broadcast({ app: 'shyrly', v: 1, type: 'bye', id, name: '', platform: '', port: 0 })
  }

  /** Follows Wi-Fi changes, docking, VPNs and sleep. */
  private refreshInterfaces(): void {
    const current = new Map(lanInterfaces().map((entry) => [entry.address, entry]))
    for (const [address, socket] of this.senders) {
      if (current.has(address)) continue
      socket.close()
      this.senders.delete(address)
    }
    for (const address of current.keys()) {
      if (this.senders.has(address)) continue
      try {
        this.listener?.addMembership(GROUP, address)
      } catch {
        // Already a member, or the interface has no multicast. Broadcast still works.
      }
      const socket = createSocket('udp4')
      this.senders.set(address, socket)
      socket.on('error', () => {
        this.senders.delete(address)
        socket.close()
      })
      socket.bind(0, address, () => {
        socket.setBroadcast(true)
        socket.setMulticastInterface(address)
        socket.setMulticastTTL(1)
        this.announce(true)
      })
    }
  }

  private async broadcast(message: Message): Promise<void> {
    const data = Buffer.from(JSON.stringify(message))
    const sends = lanInterfaces().flatMap(({ address, broadcast }) =>
      [GROUP, broadcast].map((target) => this.sendFrom(address, data, target)),
    )
    await Promise.all(sends)
  }

  private sendFrom(address: string, data: Buffer, target: string): Promise<void> {
    return new Promise((resolve) => {
      const socket = this.senders.get(address)
      if (!socket) return resolve()
      try {
        socket.send(data, this.options.port, target, () => resolve())
      } catch {
        resolve()
      }
    })
  }

  private receive(data: Buffer, address: string): void {
    let message: Message
    try {
      message = JSON.parse(data.toString('utf8'))
    } catch {
      return
    }
    if (message?.app !== 'shyrly' || message.v !== 1) return
    if (!/^[0-9a-f]{64}$/.test(message.id) || message.id === this.options.selfId) return
    if (message.type === 'bye') return this.options.onBye(message.id)
    if (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return
    this.options.onHello(message, address)
    if (message.ask) this.announce(false)
  }
}
