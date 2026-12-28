export type ThemeChoice = 'system' | 'light' | 'dark'

export interface Device {
  /** SHA-256 fingerprint of the device's certificate, or "phone-" and a UUID. */
  id: string
  name: string
  kind: 'computer' | 'phone'
  platform: string
  online: boolean
  address?: string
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
  items: TransferItem[]
  fileCount: number
  totalBytes: number
  doneBytes: number
  /** Bytes per second, only meaningful while active. */
  speed: number
  status: TransferStatus
  error?: string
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

export interface TrustedDevice {
  id: string
  name: string
}

export interface Settings {
  name: string
  saveDir: string
  visible: boolean
  theme: ThemeChoice
  trusted: TrustedDevice[]
  /** Devices added by hand, as host or host:port. */
  addresses: string[]
}

export type EditableSettings = Pick<Settings, 'name' | 'saveDir' | 'visible' | 'theme'>

export interface AppState {
  self: { id: string; platform: string; addresses: string[]; port: number }
  settings: Settings
  devices: Device[]
  phones: PairedPhone[]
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
  untrust(deviceId: string): Promise<void>
  addAddress(address: string): Promise<void>
  removeAddress(address: string): Promise<void>
  /** Lets phones connect until closePairing(). Returns links, the most likely one first. */
  openPairing(): Promise<string[]>
  closePairing(): Promise<void>
  forgetPhone(phoneId: string): Promise<void>
  isFirewallBlocking(): Promise<boolean>
  allowThroughFirewall(): Promise<void>
}
