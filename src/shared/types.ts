export type ThemeChoice = 'system' | 'light' | 'dark'

export interface Device {
  /**
   * SHA-256 fingerprint of the device's certificate, or "phone-" and a UUID.
   * Phones of another computer have "@" and that computer's id added.
   */
  id: string
  name: string
  kind: 'computer' | 'phone'
  platform: string
  online: boolean
  address?: string
  /** How this device is reached right now. */
  via?: 'local' | 'tailscale'
  /** Phones on plain Wi-Fi are the only connections without encryption. */
  encrypted: boolean
  /** Name of the computer this phone is connected to, if it is not this one. */
  through?: string
}

export interface TransferItem {
  name: string
  kind: 'file' | 'folder'
  size: number
  fileCount: number
}

export type TransferStatus =
  | 'waiting'
  | 'active'
  | 'done'
  | 'declined'
  | 'cancelled'
  | 'failed'

export interface Transfer {
  id: string
  direction: 'in' | 'out'
  peerId: string
  peerName: string
  /** Set when this computer only passes the files on, for one of the phones involved. */
  from?: { id: string; name: string }
  items: TransferItem[]
  fileCount: number
  totalBytes: number
  doneBytes: number
  /** Bytes per second, only meaningful while active. */
  speed: number
  status: TransferStatus
  error?: string
  /** Name of the agent that asked for this, if one did. */
  agent?: string
  createdAt: number
  finishedAt?: number
  /** Incoming: where the items were saved. */
  savedPaths?: string[]
  /** Outgoing: the files and folders that were picked, kept for "Send again". */
  sourcePaths?: string[]
}

/** A phone that uses Shyrly through its browser. */
export interface PairedPhone {
  id: string
  name: string
}

/** One way for a phone to open the page. */
export interface PhoneLink {
  network: 'local' | 'tailscale'
  address: string
  url: string
  /** Wi-Fi only: the encrypted page, for phones that installed the certificate. */
  encrypted?: { url: string; certificateUrl: string; fingerprint: string }
}

/** Shown on both computers at the same time. */
export interface Verification {
  peerId: string
  peerName: string
  code: string
}

/** An agent wants to send something and waits for the user's answer. */
export interface AgentRequest {
  id: string
  agent: string
  peerId: string
  peerName: string
  /** Real locations, with links already followed. */
  items: (TransferItem & { path: string })[]
  fileCount: number
  totalBytes: number
  /** Files that look like they hold passwords or keys. */
  secrets: string[]
  /** Whether the device is safe enough to skip the question next time. */
  canAlwaysAllow: boolean
  createdAt: number
}

export interface TrustedDevice {
  id: string
  name: string
}

export interface Settings {
  name: string
  saveDir: string
  visible: boolean
  theme: ThemeChoice
  /** Look for the user's own computers on their tailnet. */
  tailscale: boolean
  /** Closing the window leaves Shyrly running beside the clock. */
  closeToTray: boolean
  /** Whether the user was told that closing the window does not quit. */
  explainedTray: boolean
  /** Devices whose files are accepted without asking. */
  trusted: TrustedDevice[]
  /** Devices whose code was compared on both screens. */
  verified: TrustedDevice[]
  agentAccess: boolean
  /** Devices agents may send to without asking. */
  agentDevices: TrustedDevice[]
  /** Devices added by hand, as host or host:port. */
  addresses: string[]
}

export type EditableSettings = Pick<
  Settings,
  'name' | 'saveDir' | 'visible' | 'theme' | 'tailscale' | 'closeToTray' | 'explainedTray'
>

export interface AppState {
  self: { id: string; platform: string; addresses: string[]; port: number }
  settings: Settings
  devices: Device[]
  phones: PairedPhone[]
  hasTailscale: boolean
  verification?: Verification
  agentsRunning: boolean
  agentRequests: AgentRequest[]
  /** Newest last. */
  transfers: Transfer[]
}

export interface PickedPath {
  path: string
  name: string
  kind: 'file' | 'folder'
  size: number
}

export interface ShyrlyApi {
  platform: string
  getState(): Promise<AppState>
  onState(listener: (state: AppState) => void): () => void
  /** Real paths behind dropped or pasted files. */
  pathsOf(files: File[]): string[]
  describe(paths: string[]): Promise<PickedPath[]>
  pickFiles(): Promise<PickedPath[]>
  pickFolder(): Promise<PickedPath[]>
  send(deviceIds: string[], paths: string[]): Promise<void>
  respond(transferId: string, accept: boolean, always: boolean): Promise<void>
  cancel(transferId: string): Promise<void>
  sendAgain(transferId: string): Promise<void>
  clearHistory(): Promise<void>
  showInFolder(transferId: string): Promise<void>
  openSaveDir(): Promise<void>
  chooseSaveDir(): Promise<void>
  updateSettings(patch: Partial<EditableSettings>): Promise<void>
  /** Undefined where the system or this copy of Shyrly does not support it. */
  getStartAtLogin(): Promise<boolean | undefined>
  setStartAtLogin(enabled: boolean): Promise<void>
  untrust(deviceId: string): Promise<void>
  addAddress(address: string): Promise<void>
  removeAddress(address: string): Promise<void>
  /** Lets phones connect until closePairing(). Returns links, the most likely one first. */
  openPairing(): Promise<PhoneLink[]>
  closePairing(): Promise<void>
  /** Shows the same code on both computers. */
  startVerification(deviceId: string): Promise<void>
  finishVerification(matches: boolean): Promise<void>
  unverify(deviceId: string): Promise<void>
  setAgentAccess(enabled: boolean): Promise<void>
  /** Contains the secret key, so it is only read when the user opens the setup. */
  getAgentSetup(): Promise<{ url: string; key: string }>
  resetAgentKey(): Promise<void>
  answerAgent(requestId: string, allow: boolean, always: boolean): Promise<void>
  disallowAgents(deviceId: string): Promise<void>
  forgetPhone(phoneId: string): Promise<void>
  isFirewallBlocking(): Promise<boolean>
  allowThroughFirewall(): Promise<void>
}
