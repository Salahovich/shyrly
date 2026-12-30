import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, realpath, rename, rm, statfs } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { PassThrough, type Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { TLSSocket } from 'node:tls'
import type {
  AgentRequest,
  AppState,
  Device,
  EditableSettings,
  PhoneLink,
  Settings,
  Transfer,
  TransferItem,
  Verification,
} from '../shared/types'
import { AgentServer, type AgentTransfer } from './agents'
import { Connection, peerIdOf, readJson, WrongDeviceError } from './connection'
import { type Announcement, LanDiscovery } from './discovery'
import { type Identity, loadIdentity } from './identity'
import { UserError } from './errors'
import { reply } from './http'
import { lanInterfaces, parseAddress } from './network'
import {
  CHUNK_BYTES,
  MAX_FILES,
  openFile,
  type PlannedFile,
  planSend,
  safeSegments,
  type SendPlan,
  type SharedFile,
  uniqueName,
} from './paths'
import { parseRange, PhoneServer, type PhoneTarget } from './phones'
import { hubOf, isPhone, isPhoneId, phoneIdOf, relayedFiles, remotePhoneId } from './relay'
import { looksSecret } from './secrets'
import { JsonFile } from './store'
import { isTailscaleAddress, readTailnet, type Tailnet } from './tailscale'
import { codeFor, commitTo, isNonce, newNonce } from './verification'

export const DEFAULT_PORT = 53531
export const DISCOVERY_PORT = 53530
export const PHONE_PORT = 53532
export const ENCRYPTED_PHONE_PORT = 53533
export const AGENT_PORT = 53534

const LAN_TTL_MS = 10_000
const DIRECT_TTL_MS = 16_000
const PROBE_MS = 5000
const TAILNET_MS = 15_000
const TAILNET_TTL_MS = 40_000
const VERIFY_MS = 3 * 60_000
const IDLE_TIMEOUT_MS = 45_000
const MAX_HISTORY = 200
const MAX_AGENT_REQUESTS = 10
const AGENT_REQUEST_MS = 10 * 60_000
const MAX_WAITING_PER_DEVICE = 10
const SHARE_PHONES_MS = 15_000
const SHARED_PHONE_TTL_MS = 40_000
const MAX_SHARED_PHONES = 50
/** Saving several files at once needs more than one connection to their sender. */
const RELAY_SOCKETS = 4

export interface NodeOptions {
  dataDir: string
  defaultName: string
  defaultSaveDir: string
  platform?: string
  /** 0 picks any free port. */
  port?: number
  discoveryPort?: number
  phonePort?: number
  encryptedPhonePort?: number
  agentPort?: number
  /** Replaced in tests. */
  readTailnet?: () => Promise<Tailnet | undefined>
  /** Turn off to only reach devices added by address. */
  discovery?: boolean
}

interface Reachable {
  port: number
  expiresAt: number
}

interface Peer {
  name: string
  platform: string
  routes: Map<string, Reachable>
  /** Phones of another computer: whether their connection to it is encrypted. */
  encrypted?: boolean
}

/** A phone connected to the computer that mentions it. */
interface SharedPhone {
  id: string
  name: string
  platform: string
  encrypted?: boolean
}

/** What a hub reports back while one of its phones receives. */
type RelayStatus = Pick<Transfer, 'status' | 'doneBytes' | 'error'>

/** The other computer has started a check but not shown its half yet. */
interface PendingVerification {
  peerId: string
  commitment: string
  nonce: string
  expiresAt: number
}

interface OfferBody {
  id: string
  from: Announcement
  /** The phone that sends this, when "from" only passes it on. */
  phone?: SharedPhone
  /** The phone this is for, when it is not for the computer itself. */
  to?: string
  items: TransferItem[]
  files: { path: string; size: number }[]
}

interface Answer {
  status: number
  error?: string
}

interface Incoming {
  transfer: Transfer
  files: { path: string; size: number }[]
  received: Set<number>
  roots: Map<string, string>
  answer: (accept: boolean) => void
  streams: Set<IncomingMessage>
  lastActivity: number
}

export { UserError }

export class ShareNode extends EventEmitter<{
  change: []
  offer: [Transfer]
  verify: [Verification]
  agentRequest: [AgentRequest]
  finished: [Transfer]
}> {
  private identity!: Identity
  private server?: Server
  private discovery?: LanDiscovery
  private readonly settings: JsonFile<Settings>
  private readonly history: JsonFile<Transfer[]>
  private readonly phones: PhoneServer
  private readonly agents: AgentServer
  private readonly agentRequests = new Map<string, { request: AgentRequest; plan: SendPlan; paths: string[] }>()
  /** Requests that never became a transfer, so agents can still ask what happened. */
  private readonly refusedRequests = new Map<string, AgentTransfer>()
  private readonly peers = new Map<string, Peer>()
  private readonly incoming = new Map<string, Incoming>()
  private readonly outgoing = new Map<string, AbortController>()
  /** Files offered to phones of other computers, which fetch them when their owner taps Save. */
  private readonly served = new Map<string, { hubId: string; files: SharedFile[] }>()
  /** Which phones each computer was last told about. */
  private readonly phonesShared = new Map<string, { list: string; at: number }>()
  private readonly speedMarks = new Map<string, number>()
  private tailnet?: Tailnet
  private readingTailnet = false
  private verification?: Verification & { expiresAt: number }
  private pendingVerification?: PendingVerification
  private startingVerification = false
  private timers: NodeJS.Timeout[] = []
  private changeTimer?: NodeJS.Timeout
  private port = 0

  constructor(private readonly options: NodeOptions) {
    super()
    // Every open transfer to a phone listens for changes.
    this.setMaxListeners(0)
    this.settings = new JsonFile<Settings>(join(options.dataDir, 'settings.json'), {
      name: cleanName(options.defaultName),
      saveDir: options.defaultSaveDir,
      visible: true,
      theme: 'system',
      tailscale: true,
      // Many Linux desktops show no tray, which would leave no way back.
      closeToTray: process.platform !== 'linux',
      explainedTray: false,
      trusted: [],
      verified: [],
      agentAccess: false,
      agentDevices: [],
      addresses: [],
    })
    this.history = new JsonFile<Transfer[]>(join(options.dataDir, 'history.json'), [])
    for (const transfer of this.history.value) {
      if (transfer.status !== 'waiting' && transfer.status !== 'active') continue
      transfer.status = 'failed'
      transfer.error = 'Shyrly was closed before this finished.'
    }
    const ports = {
      plain: options.phonePort ?? PHONE_PORT,
      encrypted: options.encryptedPhonePort ?? ENCRYPTED_PHONE_PORT,
    }
    this.phones = new PhoneServer(options.dataDir, ports, {
      computerName: () => this.settings.value.name,
      nameAt: (address) => this.tailnet?.names.get(address),
      seen: ({ id, name, platform }, address, ttl) =>
        this.seePeer(id, { name, platform, port: 0 }, address, ttl),
      targetsFor: (id) => this.targetsFor(id),
      transfersWith: (id) =>
        this.history.value.filter((transfer) => transfer.peerId === id || transfer.from?.id === id),
      receiveOffer: (id, body) => {
        const { to = this.id, ...offer } = body as { to?: unknown }
        if (to !== this.id) return this.passOnFromPhone(id, String(to), parseOffer(offer))
        const received = this.receiveOffer(id, parseOffer(offer))
        return 'error' in received ? received.error : undefined
      },
      upload: async (id, transferId, index, req, res) => {
        const incoming = this.incoming.get(transferId)
        if (incoming?.transfer.peerId !== id) return reply(res, 404, { error: 'Unknown transfer.' })
        return this.handleUpload(incoming, index, req, res)
      },
      cancel: (id, transferId) => {
        const transfer = this.transfer(transferId)
        if (transfer?.peerId === id) this.cancelByPeer(transfer)
        else if (transfer?.from?.id === id) void this.cancel(transferId)
      },
      finish: (transfer, status, error) => this.finish(transfer, status, error),
      changed: () => this.changed(),
    })
    this.agents = new AgentServer(options.dataDir, options.agentPort ?? AGENT_PORT, {
      devices: () => this.devicesForAgents(),
      requestSend: (agent, device, paths) => this.requestSend(agent, device, paths),
      describe: (id) => this.describeForAgents(id),
      cancelRequest: (id) => this.cancelForAgents(id),
      waitFor: (id, timeout) => this.waitForAgentTransfer(id, timeout),
    })
  }

  get id(): string {
    return this.identity.id
  }

  async start(): Promise<void> {
    this.identity = await loadIdentity(this.options.dataDir)
    await this.listen(this.options.port ?? DEFAULT_PORT)
    if (this.options.discovery !== false) {
      this.discovery = new LanDiscovery({
        port: this.options.discoveryPort ?? DISCOVERY_PORT,
        selfId: this.id,
        self: () => (this.settings.value.visible ? this.describeSelf() : undefined),
        onHello: (peer, address) => this.seePeer(peer.id, peer, address, LAN_TTL_MS),
        onBye: (id) => {
          this.peers.get(id)?.routes.clear()
          this.changed()
        },
      })
      this.discovery.start()
    }
    await this.phones.start().catch((error) => console.warn('Phones cannot connect', error))
    if (this.settings.value.agentAccess) {
      await this.agents.start().catch((error) => console.warn('Agents cannot connect', error))
    }
    const probe = (): void => {
      for (const address of this.settings.value.addresses) void this.probe(address).catch(() => {})
    }
    probe()
    void this.searchTailnet(true)
    this.timers = [
      setInterval(() => this.tick(), 1000),
      setInterval(probe, PROBE_MS),
      setInterval(() => void this.searchTailnet(false), TAILNET_MS),
    ]
  }

  async stop(): Promise<void> {
    this.timers.forEach(clearInterval)
    clearTimeout(this.changeTimer)
    for (const transfer of this.history.value) {
      if (isOpen(transfer)) await this.cancel(transfer.id)
    }
    await this.discovery?.stop()
    await this.phones.stop()
    await this.agents.stop()
    this.server?.closeAllConnections()
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.settings.flush()
    this.history.flush()
  }

  snapshot(): AppState {
    const devices = new Map<string, Device>()
    for (const { id, name } of this.phones.list()) {
      const platform = this.phones.platformOf(id)
      const encrypted = this.phones.isEncrypted(id)
      devices.set(id, { id, name, kind: 'phone', platform, encrypted, online: false })
    }
    // Devices from the history stay listed while they are away.
    for (const { peerId, peerName } of this.history.value) {
      if (devices.get(peerId)?.kind === 'phone') continue
      const kind = isPhone(peerId) ? 'phone' : 'computer'
      devices.set(peerId, { id: peerId, name: peerName, kind, platform: '', encrypted: kind === 'computer', online: false })
    }
    for (const [id, peer] of this.peers) {
      const [address] = this.routesTo(id)[0] ?? []
      if (!address && !devices.has(id)) continue
      const hub = hubOf(id)
      devices.set(id, {
        id,
        name: peer.name,
        kind: isPhone(id) ? 'phone' : 'computer',
        platform: peer.platform,
        online: address !== undefined,
        encrypted: !isPhone(id) || (peer.encrypted ?? this.phones.isEncrypted(id)),
        ...(hub && { through: this.nameOf(hub) }),
        ...(address && { address, via: isTailscaleAddress(address) ? 'tailscale' : 'local' }),
      })
    }
    return {
      self: {
        id: this.id,
        platform: this.describeSelf().platform,
        addresses: lanInterfaces().map(({ address }) => address),
        port: this.port,
      },
      settings: this.settings.value,
      devices: [...devices.values()].sort(
        (a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name),
      ),
      phones: this.phones.list(),
      hasTailscale: this.tailnet !== undefined,
      ...(this.verification && { verification: this.verification }),
      agentsRunning: this.agents.running,
      agentRequests: [...this.agentRequests.values()].map(({ request }) => request),
      transfers: this.history.value,
    }
  }

  hasOpenTransfers(): boolean {
    return this.history.value.some((transfer) => transfer.status === 'active')
  }

  transfer(id: string): Transfer | undefined {
    return this.history.value.find((transfer) => transfer.id === id)
  }

  // Settings

  updateSettings(patch: Partial<EditableSettings>): void {
    const settings = this.settings.value
    const wasVisible = settings.visible
    if (patch.name !== undefined) settings.name = cleanName(patch.name) || settings.name
    if (patch.saveDir !== undefined) settings.saveDir = patch.saveDir
    if (patch.visible !== undefined) settings.visible = patch.visible
    if (patch.theme !== undefined) settings.theme = patch.theme
    if (patch.tailscale !== undefined) settings.tailscale = patch.tailscale
    if (patch.closeToTray !== undefined) settings.closeToTray = patch.closeToTray
    if (patch.explainedTray !== undefined) settings.explainedTray = patch.explainedTray
    if (patch.tailscale || patch.visible) void this.searchTailnet(false)
    if (wasVisible && !settings.visible) void this.discovery?.sayBye()
    else this.discovery?.announce(false)
    this.settings.save()
    this.changed()
  }

  untrust(deviceId: string): void {
    const settings = this.settings.value
    settings.trusted = settings.trusted.filter((device) => device.id !== deviceId)
    this.settings.save()
    this.changed()
  }

  /** Adds a device that discovery cannot see, for example one on another subnet or a VPN. */
  async addAddress(input: string): Promise<void> {
    const address = input.trim()
    let peerId: string
    try {
      parseAddress(address, DEFAULT_PORT)
    } catch (error) {
      throw new UserError((error as Error).message)
    }
    try {
      peerId = await this.probe(address)
    } catch {
      throw new UserError(
        `No answer from ${address}. Check that Shyrly is open there and allowed through its firewall.`,
      )
    }
    if (peerId === this.id) throw new UserError('That address is this device.')
    const settings = this.settings.value
    if (!settings.addresses.includes(address)) settings.addresses.push(address)
    this.settings.save()
    this.changed()
  }

  removeAddress(address: string): void {
    const settings = this.settings.value
    settings.addresses = settings.addresses.filter((entry) => entry !== address)
    this.settings.save()
    this.changed()
  }

  // Verification

  /** Shows a code here and on the other computer. It only matches without anyone in between. */
  async startVerification(peerId: string): Promise<void> {
    if (this.isVerifying()) throw new UserError('Finish the check that is already open first.')
    this.startingVerification = true
    let connection: Connection | undefined
    try {
      connection = await this.connectTo(peerId)
      const nonce = newNonce()
      const options = { timeout: 8000 }
      const started = await connection.json<{ nonce?: string }>(
        'POST',
        '/verify/start',
        { commitment: commitTo(nonce) },
        options,
      )
      if (started.status === 409) throw new UserError(`${this.nameOf(peerId)} is already checking a code.`)
      if (started.status !== 200 || !isNonce(started.body?.nonce)) {
        throw new UserError(`${this.nameOf(peerId)} needs a newer version of Shyrly for this.`)
      }
      const revealed = await connection.json('POST', '/verify/reveal', { nonce }, options)
      if (revealed.status !== 200) throw new UserError('The check was interrupted. Try again.')
      this.showCode(peerId, codeFor({ id: this.id, nonce }, { id: peerId, nonce: started.body.nonce }))
    } catch (error) {
      throw error instanceof UserError ? error : new UserError('The check was interrupted. Try again.')
    } finally {
      this.startingVerification = false
      connection?.close()
    }
  }

  /** One check at a time, or the two screens could show codes of different checks. */
  private isVerifying(): boolean {
    const { verification, startingVerification, pendingVerification: pending } = this
    return Boolean(verification || startingVerification || (pending && pending.expiresAt > Date.now()))
  }

  finishVerification(matches: boolean): void {
    const { verification } = this
    this.verification = undefined
    if (verification && matches) {
      const { peerId: id } = verification
      const others = this.settings.value.verified.filter((device) => device.id !== id)
      this.settings.value.verified = [...others, { id, name: this.nameOf(id) }]
      this.settings.save()
    }
    this.changed()
  }

  unverify(deviceId: string): void {
    const settings = this.settings.value
    settings.verified = settings.verified.filter((device) => device.id !== deviceId)
    this.disallowAgents(deviceId)
  }

  private showCode(peerId: string, code: string): void {
    this.verification = { peerId, peerName: this.nameOf(peerId), code, expiresAt: Date.now() + VERIFY_MS }
    this.changed()
  }

  private async handleVerify(
    peerId: string,
    step: string | undefined,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = ((await readJson(req, 4096)) ?? {}) as { commitment?: unknown; nonce?: unknown }
    const pending = this.pendingVerification
    if (step === 'start') {
      if (this.isVerifying()) return reply(res, 409, {})
      if (!isNonce(body.commitment)) return reply(res, 400, {})
      const nonce = newNonce()
      this.pendingVerification = {
        peerId,
        commitment: body.commitment,
        nonce,
        expiresAt: Date.now() + 10_000,
      }
      return reply(res, 200, { nonce })
    }
    if (step !== 'reveal' || pending?.peerId !== peerId) return reply(res, 400, {})
    this.pendingVerification = undefined
    if (!isNonce(body.nonce) || commitTo(body.nonce) !== pending.commitment) return reply(res, 400, {})
    this.showCode(peerId, codeFor({ id: peerId, nonce: body.nonce }, { id: this.id, nonce: pending.nonce }))
    this.emit('verify', this.verification!)
    reply(res, 200, {})
  }

  // Agents

  async setAgentAccess(enabled: boolean): Promise<void> {
    if (enabled) await this.agents.start()
    else await this.agents.stop()
    if (!enabled) for (const id of [...this.agentRequests.keys()]) this.refuse(id, 'cancelled', 'Agent access was turned off.')
    this.settings.value.agentAccess = enabled
    this.settings.save()
    this.changed()
  }

  agentSetup(): { url: string; key: string } {
    return this.agents.setup()
  }

  resetAgentKey(): void {
    this.agents.resetKey()
  }

  disallowAgents(deviceId: string): void {
    const settings = this.settings.value
    settings.agentDevices = settings.agentDevices.filter((device) => device.id !== deviceId)
    this.settings.save()
    this.changed()
  }

  /** The user's answer to a request. This is the only way a request turns into a transfer. */
  answerAgent(id: string, allow: boolean, always: boolean): void {
    const entry = this.agentRequests.get(id)
    if (!entry) return
    if (!allow) return this.refuse(id, 'declined', 'The user declined this. Do not try again unless they ask.')
    const { request, plan, paths } = entry
    this.agentRequests.delete(id)
    if (always && this.isSafeForAgents(request.peerId)) {
      this.settings.value.agentDevices.push({ id: request.peerId, name: request.peerName })
      this.settings.save()
    }
    this.startSending(request.peerId, plan, paths, { id, agent: request.agent })
  }

  /** Only where it is certain who receives the files and nobody else can read them. */
  private isSafeForAgents(deviceId: string): boolean {
    return isPhone(deviceId)
      ? this.phones.isEncrypted(deviceId)
      : this.settings.value.verified.some((device) => device.id === deviceId)
  }

  private skipsQuestion(deviceId: string): boolean {
    const listed = this.settings.value.agentDevices.some((device) => device.id === deviceId)
    return listed && this.isSafeForAgents(deviceId)
  }

  private devicesForAgents(): object[] {
    const { verified } = this.settings.value
    return this.snapshot().devices.map(({ id, name, kind, online, encrypted }) => ({
      id,
      name,
      kind,
      online,
      encrypted,
      verified: verified.some((device) => device.id === id),
      needsApproval: !this.skipsQuestion(id),
    }))
  }

  private async requestSend(agent: string, wanted: string, given: string[]): Promise<string> {
    const { devices } = this.snapshot()
    const matches = devices.filter(
      ({ id, name }) => id === wanted || name.toLowerCase() === wanted.trim().toLowerCase(),
    )
    if (matches.length === 0) throw new UserError(`There is no device called "${wanted}". Use list_devices.`)
    if (matches.length > 1) throw new UserError(`Several devices are called "${wanted}". Use the id instead.`)
    const device = matches[0]!
    if (!device.online) throw new UserError(`${device.name} is offline.`)
    if (this.agentRequests.size >= MAX_AGENT_REQUESTS) {
      throw new UserError('Too many requests are already waiting for the user.')
    }

    const { paths, plan } = await this.planForAgent(given)
    const secrets = plan.files.map((file) => file.source).filter(looksSecret)
    const id = randomUUID()
    if (secrets.length === 0 && this.skipsQuestion(device.id)) {
      this.startSending(device.id, plan, paths, { id, agent })
      return id
    }
    const request: AgentRequest = {
      id,
      agent,
      peerId: device.id,
      peerName: device.name,
      items: plan.items.map((item, index) => ({ ...item, path: visible(paths[index]!) })),
      fileCount: plan.files.length,
      totalBytes: plan.totalBytes,
      secrets: secrets.slice(0, 20).map(visible),
      canAlwaysAllow: secrets.length === 0 && this.isSafeForAgents(device.id),
      createdAt: Date.now(),
    }
    this.agentRequests.set(id, { request, plan, paths })
    this.changed()
    this.emit('agentRequest', request)
    return id
  }

  private async planForAgent(given: string[]): Promise<{ paths: string[]; plan: SendPlan }> {
    for (const path of given) {
      // Opening a network path sends the Windows login to that server, so these are refused untouched.
      if (/^[\\/]{2}/.test(path)) throw new UserError('Network paths are not allowed. Copy the file here first.')
      if (!isAbsolute(path)) throw new UserError(`Use an absolute path instead of "${path}".`)
    }
    try {
      // Follows links, so the user is shown what is really sent.
      const paths = [...new Set(await Promise.all(given.map((path) => realpath(path))))]
      if (paths.some((path) => /^[\\/]{2}/.test(path))) throw new UserError('Network paths are not allowed.')
      const plan = await planSend(paths)
      if (plan.files.length === 0) throw new UserError('There are no files in that folder.')
      const own = await realpath(this.options.dataDir)
      const isOwn = ({ source }: PlannedFile) => {
        const path = relative(own, source)
        return !path.startsWith('..') && !isAbsolute(path)
      }
      if (plan.files.some(isOwn)) throw new UserError("Shyrly's own keys and settings cannot be sent.")
      return { paths, plan }
    } catch (error) {
      throw error instanceof UserError ? error : new UserError(describeError(error))
    }
  }

  private describeForAgents(id: string): AgentTransfer | undefined {
    if (this.agentRequests.has(id)) {
      const detail = 'The user has to approve this in the Shyrly window. Tell them, then check again later.'
      return { id, status: 'needs_approval', detail }
    }
    const transfer = this.transfer(id)
    // Agents only get to see what agents started.
    if (!transfer?.agent) return this.refusedRequests.get(id)
    const { status, error, peerName, peerId, doneBytes, totalBytes } = transfer
    const waiting = isPhone(peerId)
      ? `The user has to tap Save on ${peerName}.`
      : `Waiting for ${peerName} to accept.`
    const details = {
      waiting,
      active: `${doneBytes} of ${totalBytes} bytes sent.`,
      done: `${peerName} has the files.`,
      declined: `${peerName} declined.`,
      cancelled: 'This was cancelled.',
      failed: 'This failed.',
    }
    return { id, status, detail: error ?? details[status] }
  }

  private async cancelForAgents(id: string): Promise<boolean> {
    if (this.agentRequests.has(id)) this.refuse(id, 'cancelled', 'This was cancelled.')
    else if (this.transfer(id)?.agent) await this.cancel(id)
    else return false
    return true
  }

  private refuse(id: string, status: string, detail: string): void {
    if (!this.agentRequests.delete(id)) return
    this.refusedRequests.set(id, { id, status, detail })
    if (this.refusedRequests.size > 100) this.refusedRequests.delete(this.refusedRequests.keys().next().value!)
    this.changed()
  }

  private waitForAgentTransfer(id: string, timeout: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.off('change', check)
        resolve()
      }
      const check = (): void => {
        const transfer = this.transfer(id)
        if (transfer ? !isOpen(transfer) : !this.agentRequests.has(id)) done()
      }
      const timer = setTimeout(done, timeout)
      this.on('change', check)
      check()
    })
  }

  // Phones

  openPairing(): Promise<PhoneLink[]> {
    return this.phones.openPairing()
  }

  closePairing(): Promise<void> {
    return this.phones.closePairing()
  }

  async forgetPhone(phoneId: string): Promise<void> {
    for (const transfer of this.history.value) {
      if (transfer.peerId === phoneId || transfer.from?.id === phoneId) await this.cancel(transfer.id)
    }
    this.peers.delete(phoneId)
    this.untrust(phoneId)
    this.disallowAgents(phoneId)
    await this.phones.forget(phoneId)
  }

  clearHistory(): void {
    this.history.value.filter((entry) => !isOpen(entry)).forEach(({ id }) => this.phones.withdraw(id))
    this.history.value = this.history.value.filter(isOpen)
    this.history.save()
    this.changed()
  }

  // Sending

  async send(deviceIds: string[], paths: string[]): Promise<void> {
    let plan
    try {
      plan = await planSend(paths)
    } catch (error) {
      throw new UserError(describeError(error))
    }
    if (plan.files.length === 0) throw new UserError('There are no files in that folder.')
    for (const peerId of deviceIds) this.startSending(peerId, plan, paths)
  }

  private startSending(
    peerId: string,
    plan: { items: TransferItem[]; files: SharedFile[]; totalBytes: number },
    sourcePaths: string[] | undefined,
    { id = randomUUID(), agent, from }: { id?: string; agent?: string; from?: Transfer['from'] } = {},
  ): Transfer {
    const transfer: Transfer = {
      id,
      direction: 'out',
      peerId,
      peerName: this.nameOf(peerId),
      items: plan.items,
      fileCount: plan.files.length,
      totalBytes: plan.totalBytes,
      doneBytes: 0,
      speed: 0,
      status: 'waiting',
      createdAt: Date.now(),
      ...(sourcePaths && { sourcePaths }),
      ...(agent && { agent }),
      ...(from && { from }),
    }
    this.record(transfer)
    const hub = hubOf(peerId)
    if (hub) void this.runThroughHub(transfer, plan.files, hub)
    else if (isPhone(peerId)) this.phones.send(transfer, plan.files)
    else void this.runOutgoing(transfer, plan.files)
    return transfer
  }

  private offerFor(transfer: Transfer, files: SharedFile[]): OfferBody {
    const { id, items, from } = transfer
    const phone = from && {
      ...from,
      platform: this.phones.platformOf(from.id),
      encrypted: this.phones.isEncrypted(from.id),
    }
    return {
      id,
      from: this.describeSelf(),
      ...(phone && { phone }),
      items,
      files: files.map(({ path, size }) => ({ path, size })),
    }
  }

  async sendAgain(id: string): Promise<void> {
    const transfer = this.transfer(id)
    if (transfer?.sourcePaths) await this.send([transfer.peerId], transfer.sourcePaths)
  }

  private async runOutgoing(transfer: Transfer, files: SharedFile[]): Promise<void> {
    const abort = new AbortController()
    this.outgoing.set(transfer.id, abort)
    let connection: Connection | undefined
    try {
      connection = await this.connectTo(transfer.peerId)
      const answer = await connection.json<{ error?: string }>('POST', '/offer', this.offerFor(transfer, files), {
        signal: abort.signal,
      })
      if (answer.status === 403) return this.finish(transfer, 'declined')
      if (answer.status !== 200) {
        throw new UserError(answer.body?.error ?? 'The other device could not take these files.')
      }
      transfer.status = 'active'
      this.changed()
      for (const [index, file] of files.entries()) {
        await this.uploadFile(connection, transfer, file, index, abort.signal)
      }
      this.finish(transfer, 'done')
    } catch (error) {
      if (!isOpen(transfer)) return
      if (transfer.status === 'active' && (await this.wasCancelledByPeer(transfer))) {
        return this.finish(transfer, 'cancelled', `${transfer.peerName} cancelled this.`)
      }
      this.finish(transfer, 'failed', describeError(error))
    } finally {
      this.outgoing.delete(transfer.id)
      connection?.close()
    }
  }

  /** Offers files to a phone of another computer, and follows what happens there. */
  private async runThroughHub(transfer: Transfer, files: SharedFile[], hubId: string): Promise<void> {
    const abort = new AbortController()
    this.outgoing.set(transfer.id, abort)
    this.served.set(transfer.id, { hubId, files })
    let connection: Connection | undefined
    try {
      connection = await this.connectTo(hubId)
      const offer: OfferBody = { ...this.offerFor(transfer, files), to: phoneIdOf(transfer.peerId) }
      const answer = await connection.follow<RelayStatus>('/offer', offer, abort.signal, (update) => {
        if (!isOpen(transfer)) return
        const { status, doneBytes, error } = update
        if (isSize(doneBytes)) transfer.doneBytes = Math.min(doneBytes, transfer.totalBytes)
        if (status === 'waiting' || status === 'active') {
          transfer.status = status
          this.changed()
        } else if (status === 'done' || status === 'declined' || status === 'cancelled') {
          this.finish(transfer, status, error && String(error).slice(0, 200))
        } else this.finish(transfer, 'failed', String(error ?? 'The connection was lost.').slice(0, 200))
      })
      if (answer.status !== 200) {
        throw new UserError(answer.error ?? `${transfer.peerName} could not take these files.`)
      }
      if (isOpen(transfer)) this.finish(transfer, 'failed', 'The connection was lost.')
    } catch (error) {
      if (isOpen(transfer)) this.finish(transfer, 'failed', describeError(error))
    } finally {
      this.outgoing.delete(transfer.id)
      this.served.delete(transfer.id)
      connection?.close()
    }
  }

  /** Hands a hub part of a file that was offered to one of its phones. */
  private async serveFile(peerId: string, id: string, index: number, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const served = this.served.get(id)
    const file = served?.hubId === peerId ? served.files[index] : undefined
    const range = file && parseRange(req.headers.range, file.size)
    if (!file || !range) return reply(res, 404, { error: 'This file is not offered.' })
    res.writeHead(200, { 'content-length': range.end - range.start + 1 })
    // A phone that stops saving ends this early, which is not an error here.
    await pipeline(openFile(file, range.start, range.end), res).catch(() => res.destroy())
  }

  // Passing files on

  private targetsFor(phoneId: string): PhoneTarget[] {
    const others = this.snapshot()
      .devices.filter(({ id, online }) => online && id !== phoneId)
      .map(({ id, name, kind, platform, through }) => ({ id, name, kind, platform, through }))
    const self: PhoneTarget = {
      id: this.id,
      name: this.settings.value.name,
      kind: 'computer',
      platform: this.describeSelf().platform,
    }
    return [self, ...others]
  }

  /** Offers a phone's files to another device. Nothing is stored here on the way. */
  private passOnFromPhone(phoneId: string, to: string, offer: OfferBody | undefined): string | undefined {
    const target = this.targetsFor(phoneId).find(({ id }) => id === to)
    if (!target) return 'That device is not online any more.'
    if (this.isFlooding(phoneId)) return 'Too many offers are already waiting.'
    const files =
      offer &&
      relayedFiles(offer.items, offer.files, (index, start, end) => {
        const stream = this.phones.request(phoneId, offer.id, index, start, end)
        stream.once('error', (error) => {
          const transfer = this.transfer(offer.id)
          // A broken upload can be tried again. A page that does not answer is gone.
          if (!(error instanceof UserError) || !transfer || !isOpen(transfer)) return
          this.finish(transfer, 'failed', error.message)
          this.outgoing.get(offer.id)?.abort()
        })
        return stream
      })
    if (!files) return 'The offer was not valid.'
    this.startSending(to, planOf(offer, files), undefined, {
      id: offer.id,
      from: { id: phoneId, name: this.nameOf(phoneId) },
    })
    return undefined
  }

  /** Another computer sends something to a phone that is connected here. */
  private handlePhoneOffer(hubPeerId: string, senderId: string, offer: OfferBody, res: ServerResponse): void {
    const phoneId = offer.to!
    if (this.routesTo(phoneId).length === 0) {
      return reply(res, 404, { error: 'That phone is not connected any more.' })
    }
    if (this.isFlooding(senderId)) return reply(res, 429, { error: 'Too many offers are already waiting there.' })
    let connection: Promise<Connection> | undefined
    const fetchFile = async (index: number, start: number, end: number, output: PassThrough): Promise<void> => {
      try {
        connection ??= this.connectTo(hubPeerId, RELAY_SOCKETS)
        await (await connection).download(`/files/${offer.id}/${index}`, start, end, output)
      } catch (error) {
        connection?.then((open) => open.close()).catch(() => {})
        connection = undefined
        output.destroy(error as Error)
      }
    }
    const files = relayedFiles(offer.items, offer.files, (index, start, end): Readable => {
      const output = new PassThrough({ highWaterMark: CHUNK_BYTES })
      void fetchFile(index, start, end, output)
      return output
    })
    if (!files || this.transfer(offer.id)) return reply(res, 400, { error: 'The offer was not valid.' })

    const from = { id: senderId, name: this.nameOf(senderId) }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    const transfer = this.startSending(phoneId, planOf(offer, files), undefined, { id: offer.id, from })
    let last = ''
    const report = (): void => {
      const { status, doneBytes, error } = transfer
      const line = JSON.stringify({ status, doneBytes, error } satisfies RelayStatus)
      if (line !== last && !res.destroyed) res.write(`${line}\n`)
      last = line
      if (!isOpen(transfer)) end()
    }
    const end = (): void => {
      this.off('change', report)
      this.off('finished', report)
      res.end()
      connection?.then((open) => open.close()).catch(() => {})
    }
    this.on('change', report)
    this.on('finished', report)
    res.once('close', () => {
      if (isOpen(transfer)) this.finish(transfer, 'cancelled', `${from.name} took this back.`)
    })
    report()
  }

  private isFlooding(senderId: string): boolean {
    const waiting = this.history.value.filter(
      ({ from, status }) => from?.id === senderId && status === 'waiting',
    )
    return waiting.length >= MAX_WAITING_PER_DEVICE
  }

  /** Tells the other computers which phones can be reached through this one. */
  private sharePhones(): void {
    const online = this.phones.list().filter(({ id }) => this.settings.value.visible && this.routesTo(id).length > 0)
    const phones = online.map(
      ({ id, name }): SharedPhone => ({
        id,
        name,
        platform: this.phones.platformOf(id),
        encrypted: this.phones.isEncrypted(id),
      }),
    )
    const list = JSON.stringify(phones)
    for (const id of this.peers.keys()) {
      if (isPhone(id)) continue
      if (this.routesTo(id).length === 0) {
        this.phonesShared.delete(id)
        continue
      }
      const before = this.phonesShared.get(id)
      const isNews = list !== (before?.list ?? '[]')
      const isDue = phones.length > 0 && Date.now() - (before?.at ?? 0) > SHARE_PHONES_MS
      if (!isNews && !isDue) continue
      this.phonesShared.set(id, { list, at: Date.now() })
      // Tried again when it is due. Older versions of Shyrly answer 404, which changes nothing.
      void this.ask(id, 'POST', '/phones', { phones }).catch(() => {})
    }
  }

  private async handlePhones(hubId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { phones } = ((await readJson(req, 1 << 16)) ?? {}) as { phones?: unknown }
    if (!Array.isArray(phones) || !phones.every(isSharedPhone)) return reply(res, 400, {})
    const listed = new Set<string>()
    for (const phone of phones.slice(0, MAX_SHARED_PHONES)) listed.add(this.seeRemotePhone(hubId, phone, req))
    for (const [id, peer] of this.peers) {
      if (hubOf(id) !== hubId || listed.has(id) || peer.routes.size === 0) continue
      peer.routes.clear()
      this.changed()
    }
    reply(res, 200, {})
  }

  private seeRemotePhone(hubId: string, phone: SharedPhone, req: IncomingMessage): string {
    const id = remotePhoneId(phone.id, hubId)
    this.seePeer(id, { ...phone, port: 0 }, addressOf(req), SHARED_PHONE_TTL_MS)
    const peer = this.peers.get(id)!
    if (peer.encrypted !== (phone.encrypted === true)) {
      peer.encrypted = phone.encrypted === true
      this.changed()
    }
    return id
  }

  private async uploadFile(
    connection: Connection,
    transfer: Transfer,
    file: SharedFile,
    index: number,
    signal: AbortSignal,
  ): Promise<void> {
    let sent = 0
    const count = new Transform({
      highWaterMark: CHUNK_BYTES,
      transform: (chunk: Buffer, _encoding, done) => {
        sent += chunk.length
        transfer.doneBytes += chunk.length
        this.changed()
        done(null, chunk)
      },
      flush: (done) =>
        done(sent < file.size ? new UserError(`${file.path} changed while it was being sent.`) : null),
    })
    if (file.size === 0) count.end()
    else {
      const reader = openFile(file)
      reader.once('error', (error) => count.destroy(error))
      count.once('close', () => reader.destroy())
      reader.pipe(count)
    }
    const status = await connection.upload(`/transfers/${transfer.id}/${index}`, count, file.size, {
      signal,
      idleTimeout: IDLE_TIMEOUT_MS,
    })
    if (status !== 200) {
      throw new UserError(
        status === 507
          ? `${transfer.peerName} could not save ${file.path}. Its disk may be full.`
          : `${transfer.peerName} stopped receiving.`,
      )
    }
  }

  private async wasCancelledByPeer(transfer: Transfer): Promise<boolean> {
    try {
      const { body } = await this.ask<{ status?: string }>(transfer.peerId, 'GET', `/transfers/${transfer.id}`)
      return body.status === 'cancelled'
    } catch {
      return false
    }
  }

  // Receiving

  respond(id: string, accept: boolean, always: boolean): void {
    const incoming = this.incoming.get(id)
    if (incoming?.transfer.status !== 'waiting') return
    const { peerId, peerName } = incoming.transfer
    if (accept && always && !this.isTrusted(peerId)) {
      this.settings.value.trusted.push({ id: peerId, name: peerName })
      this.settings.save()
    }
    incoming.answer(accept)
  }

  async cancel(id: string): Promise<void> {
    const transfer = this.transfer(id)
    if (!transfer || !isOpen(transfer)) return
    const wasActive = transfer.status === 'active'
    this.finish(transfer, 'cancelled')
    if (transfer.direction === 'in') {
      const incoming = this.incoming.get(id)
      incoming?.answer(false)
      incoming?.streams.forEach((stream) => stream.destroy())
      return
    }
    if (isPhone(transfer.peerId)) {
      this.phones.withdraw(id)
      this.outgoing.get(id)?.abort()
      return
    }
    // Tell the receiver first, so it can tell a cancel from a lost connection.
    if (wasActive) {
      await this.ask(transfer.peerId, 'POST', `/transfers/${id}/cancel`).catch(() => {})
    }
    this.outgoing.get(id)?.abort()
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const peerId = peerIdOf(req.socket as TLSSocket)
    if (!peerId) return reply(res, 401, { error: 'A device certificate is required.' })
    const [, area, id, action] = (req.url ?? '').split('/')
    const route = `${req.method} ${area}`
    if (route === 'POST hello') {
      const hello = (await readJson(req, 4096)) as { searching?: boolean } | undefined
      // Someone who typed the address may knock, but a search does not find a hidden device.
      if (hello?.searching && !this.settings.value.visible) return reply(res, 404, {})
      this.seeCaller(peerId, hello, req)
      return reply(res, 200, this.describeSelf())
    }
    if (route === 'POST verify') return this.handleVerify(peerId, id, req, res)
    if (route === 'POST offer') return this.handleOffer(peerId, req, res)
    if (route === 'POST phones') return this.handlePhones(peerId, req, res)
    if (route === 'GET files') return this.serveFile(peerId, id ?? '', Number(action), req, res)

    const incoming = this.incoming.get(id ?? '')
    const sender = incoming?.transfer.peerId
    // Files of a phone arrive through its hub.
    if (area !== 'transfers' || !sender || (hubOf(sender) ?? sender) !== peerId) {
      return reply(res, 404, { error: 'Unknown transfer.' })
    }
    if (route === 'GET transfers') return reply(res, 200, { status: incoming.transfer.status })
    if (route === 'POST transfers' && action === 'cancel') {
      this.cancelByPeer(incoming.transfer)
      return reply(res, 200, {})
    }
    if (route === 'PUT transfers') return this.handleUpload(incoming, Number(action), req, res)
    reply(res, 404, { error: 'Unknown request.' })
  }

  private cancelByPeer(transfer: Transfer): void {
    if (!isOpen(transfer)) return
    const declined = transfer.direction === 'out' && transfer.status === 'waiting' && transfer.doneBytes === 0
    if (declined) this.finish(transfer, 'declined')
    else this.finish(transfer, 'cancelled', `${transfer.peerName} cancelled this.`)
    this.phones.withdraw(transfer.id)
    const incoming = this.incoming.get(transfer.id)
    incoming?.answer(false)
    incoming?.streams.forEach((stream) => stream.destroy())
  }

  private async handleOffer(peerId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const offer = parseOffer(await readJson(req, 64 << 20))
    if (offer) this.seeCaller(peerId, offer.from, req)
    const senderId = offer?.phone ? this.seeRemotePhone(peerId, offer.phone, req) : peerId
    if (offer?.to) return this.handlePhoneOffer(peerId, senderId, offer, res)
    const received = this.receiveOffer(senderId, offer)
    if ('error' in received) return reply(res, received.status, { error: received.error })
    const { transfer, answered } = received
    res.once('close', () => {
      if (res.writableEnded || transfer.status !== 'waiting') return
      this.finish(transfer, 'cancelled', `${transfer.peerName} took this back.`)
      this.incoming.get(transfer.id)?.answer(false)
    })
    const { status, error } = await answered
    reply(res, status, error ? { error } : {})
  }

  /** Shows an offer to the user. "answered" settles once files may be sent, or not. */
  private receiveOffer(
    peerId: string,
    offer: OfferBody | undefined,
  ): { transfer: Transfer; answered: Promise<Answer> } | { status: number; error: string } {
    if (!offer || this.transfer(offer.id)) return { status: 400, error: 'The offer was not valid.' }
    const waiting = this.history.value.filter(
      (entry) => entry.peerId === peerId && entry.direction === 'in' && entry.status === 'waiting',
    )
    if (waiting.length >= MAX_WAITING_PER_DEVICE) {
      return { status: 429, error: 'Too many offers are already waiting there.' }
    }

    const transfer: Transfer = {
      id: offer.id,
      direction: 'in',
      peerId,
      peerName: this.nameOf(peerId),
      items: offer.items,
      fileCount: offer.files.length,
      totalBytes: offer.files.reduce((sum, file) => sum + file.size, 0),
      doneBytes: 0,
      speed: 0,
      status: 'waiting',
      createdAt: Date.now(),
    }
    let answer!: (accept: boolean) => void
    const decision = new Promise<boolean>((resolve) => (answer = resolve))
    const incoming: Incoming = {
      transfer,
      files: offer.files,
      received: new Set(),
      roots: new Map(),
      answer,
      streams: new Set(),
      lastActivity: Date.now(),
    }
    this.incoming.set(transfer.id, incoming)
    this.record(transfer)
    if (this.isTrusted(peerId)) answer(true)
    else this.emit('offer', transfer)
    return { transfer, answered: decision.then((accepted) => this.begin(incoming, accepted)) }
  }

  private async begin(incoming: Incoming, accepted: boolean): Promise<Answer> {
    const { transfer } = incoming
    if (!accepted) {
      if (transfer.status === 'waiting') this.finish(transfer, 'declined')
      return { status: 403 }
    }
    try {
      await this.prepareSaveDir(incoming)
    } catch (error) {
      const message = error instanceof UserError ? error.message : 'The save folder is not available.'
      this.finish(transfer, 'failed', message)
      return { status: 507, error: `${this.settings.value.name}: ${message}` }
    }
    // The sender may have gone away while the disk was being checked.
    if (transfer.status !== 'waiting') return { status: 410 }
    transfer.status = 'active'
    incoming.lastActivity = Date.now()
    this.changed()
    return { status: 200 }
  }

  /** Checks space and gives every top-level item a name that does not collide. */
  private async prepareSaveDir(incoming: Incoming): Promise<void> {
    const { saveDir } = this.settings.value
    await mkdir(saveDir, { recursive: true })
    const disk = await statfs(saveDir)
    if (disk.bavail * disk.bsize < incoming.transfer.totalBytes) {
      throw new UserError('There is not enough free disk space.')
    }
    const taken = new Set<string>()
    for (const { path } of incoming.files) {
      const root = path.split('/')[0]!
      if (incoming.roots.has(root)) continue
      const name = uniqueName(saveDir, safeSegments(root)[0] ?? '_', taken)
      taken.add(name.toLowerCase())
      incoming.roots.set(root, join(saveDir, name))
    }
    incoming.transfer.savedPaths = [...incoming.roots.values()]
  }

  private async handleUpload(
    incoming: Incoming,
    index: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const { transfer } = incoming
    const file = incoming.files[index]
    if (transfer.status !== 'active') return reply(res, 410, {})
    if (!file || incoming.received.has(index) || Number(req.headers['content-length']) !== file.size) {
      return reply(res, 400, {})
    }
    incoming.received.add(index)
    incoming.streams.add(req)

    const [root, ...rest] = file.path.split('/')
    const target = join(incoming.roots.get(root!)!, ...safeSegments(rest.join('/')))
    const dir = dirname(target)
    const partial = join(dir, `.shyrly-${transfer.id.slice(0, 8)}-${index}.part`)
    let diskFailed = false
    try {
      await mkdir(dir, { recursive: true })
      const count = new Transform({
        transform: (chunk: Buffer, _encoding, done) => {
          transfer.doneBytes += chunk.length
          incoming.lastActivity = Date.now()
          this.changed()
          done(null, chunk)
        },
      })
      const writer = createWriteStream(partial, { flags: 'wx', highWaterMark: CHUNK_BYTES })
      writer.once('error', () => (diskFailed = !req.destroyed))
      await pipeline(req, count, writer)
      const name = uniqueName(dir, target.slice(dir.length + 1))
      await rename(partial, join(dir, name))
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {})
      if (diskFailed || !req.destroyed) {
        if (isOpen(transfer)) this.finish(transfer, 'failed', describeError(error))
        return reply(res, 507, {})
      }
      if (isOpen(transfer)) this.finish(transfer, 'failed', 'The connection was lost.')
      return
    } finally {
      incoming.streams.delete(req)
    }
    if (transfer.status !== 'active') return reply(res, 410, {})
    if (incoming.received.size === incoming.files.length && incoming.streams.size === 0) {
      this.finish(transfer, 'done')
    }
    reply(res, 200, {})
  }

  // Peers

  private describeSelf(): Announcement {
    return {
      id: this.id,
      name: this.settings.value.name,
      platform: this.options.platform ?? process.platform,
      port: this.port,
    }
  }

  private seeCaller(peerId: string, claimed: unknown, req: IncomingMessage): void {
    const { name, platform, port } = (claimed ?? {}) as Partial<Announcement>
    const address = addressOf(req)
    if (typeof name !== 'string' || !address || !isPort(port)) return
    this.seePeer(peerId, { name, platform: String(platform), port }, address, DIRECT_TTL_MS)
  }

  private seePeer(
    id: string,
    info: Omit<Announcement, 'id'>,
    address: string,
    ttl: number,
  ): void {
    if (id === this.id) return
    const known = this.peers.get(id)
    const wasOnline = known !== undefined && this.routesTo(id).length > 0
    const name = cleanName(info.name) || 'Unnamed device'
    const platform = String(info.platform).slice(0, 16)
    const routes = known?.routes ?? new Map<string, Reachable>()
    // A phone has one page and says itself when it leaves, so its latest word counts.
    if (isPhone(id)) routes.clear()
    const expiresAt = Math.max(Date.now() + ttl, routes.get(address)?.expiresAt ?? 0)
    // Keeps insertion order, so a device with two adapters does not flip between them.
    routes.set(address, { port: info.port, expiresAt })
    this.peers.set(id, { ...known, name, platform, routes })
    if (!wasOnline || known?.name !== name) this.changed()
    const verified = this.settings.value.verified.find((device) => device.id === id)
    if (verified && verified.name !== name) {
      verified.name = name
      this.settings.save()
    }
  }

  private routesTo(id: string): [string, Reachable][] {
    const now = Date.now()
    const hub = hubOf(id)
    if (hub) {
      const [route] = this.peers.get(id)?.routes.values() ?? []
      return route && route.expiresAt > now ? this.routesTo(hub) : []
    }
    return (
      [...(this.peers.get(id)?.routes ?? [])]
        .filter(([, route]) => route.expiresAt > now)
        // At home the direct way is faster than the one through Tailscale.
        .sort(([a], [b]) => Number(isTailscaleAddress(a)) - Number(isTailscaleAddress(b)))
    )
  }

  private async searchTailnet(first: boolean): Promise<void> {
    const { tailscale, visible } = this.settings.value
    // The first look also tells the settings whether there is a Tailscale to offer.
    if (this.readingTailnet || (!tailscale && !first)) return
    this.readingTailnet = true
    const before = this.tailnet !== undefined
    try {
      this.tailnet = await (this.options.readTailnet ?? readTailnet)()
    } catch {
      this.tailnet = undefined
    } finally {
      this.readingTailnet = false
    }
    if (before !== (this.tailnet !== undefined)) this.changed()
    // Searching tells the others who is asking, which a hidden device must not do.
    if (!tailscale || !visible) return
    for (const address of this.tailnet?.computers ?? []) {
      void this.probe(address, { searching: true, ttl: TAILNET_TTL_MS }).catch(() => {})
    }
  }

  private async connectTo(peerId: string, maxSockets = 1): Promise<Connection> {
    let failure: unknown = new UserError(`${this.nameOf(peerId)} is offline.`)
    for (const [host, { port }] of this.routesTo(peerId)) {
      const connection = new Connection(this.identity, { host, port, expectedId: peerId }, 5000, maxSockets)
      try {
        await connection.json('POST', '/hello', this.describeSelf(), { timeout: 8000 })
        return connection
      } catch (error) {
        connection.close()
        failure =
          error instanceof WrongDeviceError
            ? new UserError(`Another device is answering for ${this.nameOf(peerId)}. Nothing was sent.`)
            : new UserError(
                `Could not connect to ${this.nameOf(peerId)}. Its firewall may be blocking Shyrly.`,
              )
      }
    }
    throw failure
  }

  private async ask<T>(
    peerId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const connection = await this.connectTo(peerId)
    try {
      return await connection.json<T>(method, path, body, { timeout: 4000 })
    } finally {
      connection.close()
    }
  }

  private async probe(
    address: string,
    { searching = false, ttl = DIRECT_TTL_MS } = {},
  ): Promise<string> {
    const target = parseAddress(address, DEFAULT_PORT)
    const connection = new Connection(this.identity, target, 4000)
    try {
      const hello = { ...this.describeSelf(), searching }
      const { body } = await connection.json<Announcement>('POST', '/hello', hello, { timeout: 5000 })
      const peerId = connection.peerId!
      if (typeof body?.name !== 'string') throw new Error('Not a Shyrly device')
      this.seePeer(peerId, { ...body, port: target.port }, target.host, ttl)
      return peerId
    } finally {
      connection.close()
    }
  }

  private nameOf(peerId: string): string {
    return (
      this.peers.get(peerId)?.name ??
      this.history.value.findLast((transfer) => transfer.peerId === peerId)?.peerName ??
      'This device'
    )
  }

  private isTrusted(peerId: string): boolean {
    return this.settings.value.trusted.some((device) => device.id === peerId)
  }

  // Plumbing

  private async listen(port: number): Promise<void> {
    const server = createServer(
      {
        key: this.identity.key,
        cert: this.identity.cert,
        minVersion: 'TLSv1.3',
        requestCert: true,
        // Peers are self-signed. They are identified by fingerprint in handle().
        rejectUnauthorized: false,
        // Large files take longer than the default five minutes.
        requestTimeout: 0,
        keepAliveTimeout: 60_000,
      },
      (req, res) => {
        this.handle(req, res).catch((error) => {
          console.warn('Request failed', error)
          if (!res.headersSent) reply(res, 400, { error: 'The request was not valid.' })
          else res.destroy()
        })
      },
    )
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, () => resolve())
      })
    } catch (error) {
      if (port !== 0 && (error as NodeJS.ErrnoException).code === 'EADDRINUSE') return this.listen(0)
      throw error
    }
    server.on('error', (error) => console.warn('Server error', error))
    this.server = server
    this.port = (server.address() as AddressInfo).port
  }

  private tick(): void {
    const now = Date.now()
    if (this.verification && this.verification.expiresAt < now) this.finishVerification(false)
    for (const [id, { request }] of this.agentRequests) {
      if (request.createdAt + AGENT_REQUEST_MS < now) this.refuse(id, 'expired', 'The user did not answer in time.')
    }
    for (const [id, peer] of this.peers) {
      const before = peer.routes.size
      for (const [address, route] of peer.routes) {
        if (route.expiresAt <= now) peer.routes.delete(address)
      }
      if (before > 0 && peer.routes.size === 0) {
        this.peers.set(id, peer)
        this.changed()
      }
    }
    this.sharePhones()
    for (const transfer of this.history.value) {
      if (transfer.status !== 'active') continue
      const previous = this.speedMarks.get(transfer.id)
      this.speedMarks.set(transfer.id, transfer.doneBytes)
      // The first tick covers only part of a second, so it just sets the mark.
      if (previous !== undefined) {
        const measured = transfer.doneBytes - previous
        transfer.speed = transfer.speed === 0 ? measured : transfer.speed * 0.6 + measured * 0.4
      }
      this.changed()
      const incoming = this.incoming.get(transfer.id)
      if (incoming && now - incoming.lastActivity > IDLE_TIMEOUT_MS) {
        this.finish(transfer, 'failed', 'The connection was lost.')
        incoming.streams.forEach((stream) => stream.destroy())
      }
    }
  }

  private record(transfer: Transfer): void {
    const history = this.history.value
    history.push(transfer)
    while (history.length > MAX_HISTORY) {
      const oldest = history.findIndex((entry) => !isOpen(entry))
      if (oldest === -1) break
      const { id } = history.splice(oldest, 1)[0]!
      this.incoming.delete(id)
      this.phones.withdraw(id)
    }
    this.history.save()
    this.changed()
  }

  private finish(transfer: Transfer, status: Transfer['status'], error?: string): void {
    transfer.status = status
    transfer.finishedAt = Date.now()
    transfer.speed = 0
    if (error) transfer.error = error
    this.speedMarks.delete(transfer.id)
    // The sender only keeps files ready while the transfer is open, so they cannot be saved again.
    if (transfer.from) this.phones.withdraw(transfer.id)
    this.history.save()
    this.changed()
    this.emit('finished', transfer)
  }

  /** Progress arrives per chunk, so changes are grouped. */
  private changed(): void {
    this.changeTimer ??= setTimeout(() => {
      this.changeTimer = undefined
      this.phones.wake()
      this.emit('change')
    }, 80)
  }
}

export const isOpen = (transfer: Transfer): boolean =>
  transfer.status === 'waiting' || transfer.status === 'active'

/** Hidden characters can make a file name read like a different one. */
const visible = (path: string): string => path.replace(/[\p{Cc}\p{Cf}]/gu, '\ufffd')

const cleanName = (name: string): string =>
  name
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, 48)

const isPort = (port: unknown): port is number =>
  Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536

const isSize = (size: unknown): size is number => Number.isSafeInteger(size) && (size as number) >= 0

const addressOf = (req: IncomingMessage): string => req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? ''

const isSharedPhone = (value: unknown): value is SharedPhone => {
  const phone = value as SharedPhone | undefined
  return isPhoneId(phone?.id) && typeof phone?.name === 'string'
}

const planOf = ({ items }: OfferBody, files: SharedFile[]) => ({
  items,
  files,
  totalBytes: files.reduce((sum, file) => sum + file.size, 0),
})

function parseOffer(value: unknown): OfferBody | undefined {
  const offer = value as OfferBody
  const valid =
    typeof offer?.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(offer.id) &&
    (offer.to === undefined || isPhoneId(offer.to)) &&
    (offer.phone === undefined || isSharedPhone(offer.phone)) &&
    Array.isArray(offer.files) &&
    offer.files.length > 0 &&
    offer.files.length <= MAX_FILES &&
    offer.files.every((file) => typeof file?.path === 'string' && file.path !== '' && isSize(file.size)) &&
    Array.isArray(offer.items) &&
    offer.items.every(
      (item) => typeof item?.name === 'string' && isSize(item.size) && isSize(item.fileCount),
    )
  if (!valid) return undefined
  return {
    id: offer.id,
    from: offer.from,
    to: offer.to,
    phone: offer.phone,
    files: offer.files.map(({ path, size }) => ({ path, size })),
    items: offer.items.map(({ name, kind, size, fileCount }) => ({
      name: name.slice(0, 255),
      kind: kind === 'folder' ? 'folder' : 'file',
      size,
      fileCount,
    })),
  }
}

function describeError(error: unknown): string {
  if (error instanceof UserError) return error.message
  const { code, path } = error as NodeJS.ErrnoException
  const name = path ? path.split(/[\\/]/).pop() : 'A file'
  switch (code) {
    case 'ENOENT':
      return `${name} was moved or deleted.`
    case 'EBUSY':
      return `${name} is open in another app.`
    case 'EACCES':
    case 'EPERM':
      return `${name} could not be opened. Check its permissions.`
    case 'ENOSPC':
      return 'The disk is full.'
    default:
      return 'The connection was lost.'
  }
}
