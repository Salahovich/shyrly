import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  Notification,
  shell,
  type IpcMainInvokeEvent,
} from 'electron'
import { phoneInterfaces } from '../core/network'
import { ShareNode, UserError } from '../core/node'
import { describePaths } from '../core/paths'
import type { ShyrlyApi, Transfer } from '../shared/types'
import { allowThroughFirewall, isBlockedByFirewall } from './firewall'
import { canStartAtLogin, HIDDEN_FLAG, setStartAtLogin, startedAtLogin, startsAtLogin } from './startup'
import { TrayIcon } from './tray'

const here = dirname(fileURLToPath(import.meta.url))

// Lets a second copy run beside the first during development.
if (process.env.SHYRLY_DATA_DIR) app.setPath('userData', process.env.SHYRLY_DATA_DIR)

let window: BrowserWindow | undefined
let node: ShareNode
let tray: TrayIcon | undefined
let quitting = false
let stopped = false

const chrome = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#00000000', symbolColor: '#a1a1a1', background: '#0a0a0a' }
    : { color: '#00000000', symbolColor: '#52525c', background: '#fcfcfc' }

function createWindow(): void {
  const { background, ...overlay } = chrome()
  window = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 640,
    minHeight: 460,
    show: false,
    title: 'Shyrly',
    backgroundColor: background,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 18 },
    ...(process.platform !== 'darwin' && { titleBarOverlay: { ...overlay, height: 48 } }),
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: true },
  })
  window.once('ready-to-show', () => window?.show())
  window.on('focus', () => window?.flashFrame(false))
  window.on('closed', () => {
    window = undefined
    void node.closePairing()
  })
  window.on('close', (event) => {
    if (quitting) return
    if (staysInTray()) return explainTray()
    if (confirmQuit()) quitting = true
    else event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(here, '../renderer/index.html'))
}

const staysInTray = (): boolean => tray !== undefined && node.snapshot().settings.closeToTray

function explainTray(): void {
  if (node.snapshot().settings.explainedTray || !Notification.isSupported()) return
  node.updateSettings({ explainedTray: true })
  const where = process.platform === 'darwin' ? 'the menu bar' : 'the icon beside the clock'
  showNotification('Shyrly is still running', `It keeps receiving files. Quit it from ${where}.`)
}

/** Quitting cancels transfers, so it asks first when some are running. */
function confirmQuit(): boolean {
  if (!node.hasOpenTransfers()) return true
  const question = {
    type: 'question' as const,
    message: 'Files are still being transferred',
    detail: 'Quitting Shyrly cancels them.',
    buttons: ['Keep going', 'Cancel transfers and quit'],
    defaultId: 0,
    cancelId: 0,
  }
  return (window ? dialog.showMessageBoxSync(window, question) : dialog.showMessageBoxSync(question)) === 1
}

function focusWindow(): void {
  // Still starting: main() opens the window itself.
  if (!tray) return
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function notify(title: string, body: string): void {
  if (!window?.isFocused() && Notification.isSupported()) showNotification(title, body)
}

function showNotification(title: string, body: string): void {
  const notification = new Notification({ title, body })
  // Without a reference, a notification can be collected before it is clicked.
  notifications.add(notification)
  notification.on('click', () => {
    notifications.delete(notification)
    focusWindow()
  })
  notification.on('close', () => notifications.delete(notification))
  notification.show()
}

const notifications = new Set<Notification>()

const describe = ({ items }: Transfer): string =>
  items.length === 1 ? items[0]!.name : `${items[0]!.name} and ${items.length - 1} more`

type Handlers = {
  [K in Exclude<keyof ShyrlyApi, 'platform' | 'onState' | 'pathsOf'>]: ShyrlyApi[K]
}

const pick = async (kind: 'openFile' | 'openDirectory') => {
  const { filePaths } = await dialog.showOpenDialog(window!, {
    properties: [kind, 'multiSelections'],
  })
  return describePaths(filePaths)
}

const handlers: Handlers = {
  getState: async () => node.snapshot(),
  describe: describePaths,
  pickFiles: () => pick('openFile'),
  pickFolder: () => pick('openDirectory'),
  send: (deviceIds, paths) => node.send(deviceIds, paths),
  respond: async (id, accept, always) => node.respond(id, accept, always),
  cancel: (id) => node.cancel(id),
  sendAgain: (id) => node.sendAgain(id),
  clearHistory: async () => node.clearHistory(),
  showInFolder: async (id) => {
    const [first] = node.transfer(id)?.savedPaths ?? []
    if (first) shell.showItemInFolder(first)
  },
  openSaveDir: async () => void (await shell.openPath(node.snapshot().settings.saveDir)),
  chooseSaveDir: async () => {
    const { filePaths } = await dialog.showOpenDialog(window!, {
      defaultPath: node.snapshot().settings.saveDir,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (filePaths[0]) node.updateSettings({ saveDir: filePaths[0] })
  },
  updateSettings: async ({ name, saveDir, visible, theme, tailscale, closeToTray }) => {
    node.updateSettings({ name, saveDir, visible, theme, tailscale, closeToTray })
    if (theme) nativeTheme.themeSource = theme
  },
  getStartAtLogin: async () => (canStartAtLogin() ? startsAtLogin() : undefined),
  setStartAtLogin: async (enabled) => setStartAtLogin(enabled),
  untrust: async (id) => node.untrust(id),
  addAddress: (address) => node.addAddress(address),
  removeAddress: async (address) => node.removeAddress(address),
  openPairing: () => node.openPairing(),
  closePairing: () => node.closePairing(),
  startVerification: (id) => node.startVerification(id),
  finishVerification: async (matches) => node.finishVerification(matches),
  unverify: async (id) => node.unverify(id),
  setAgentAccess: (enabled) => node.setAgentAccess(enabled),
  getAgentSetup: async () => node.agentSetup(),
  resetAgentKey: async () => node.resetAgentKey(),
  answerAgent: async (id, allow, always) => node.answerAgent(id, allow, always),
  disallowAgents: async (id) => node.disallowAgents(id),
  forgetPhone: (id) => node.forgetPhone(id),
  isFirewallBlocking: async () => isBlockedByFirewall((await phoneInterfaces())[0]?.name),
  allowThroughFirewall: async () => {
    try {
      await allowThroughFirewall()
    } catch {
      throw new UserError('Windows did not allow the change. An administrator has to approve it.')
    }
  },
}

function registerIpc(): void {
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(name, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.senderFrame !== window?.webContents.mainFrame) return undefined
      try {
        return { value: await (handler as (...args: unknown[]) => unknown)(...args) }
      } catch (error) {
        if (!(error instanceof UserError)) console.error(`${name} failed`, error)
        return { error: error instanceof UserError ? error.message : 'Something went wrong.' }
      }
    })
  }
}

async function main(): Promise<void> {
  app.setAppUserModelId('com.shyrly.app')
  await app.whenReady()
  node = new ShareNode({
    dataDir: join(app.getPath('userData'), 'shyrly'),
    defaultName: hostname().replace(/\.local$/, ''),
    defaultSaveDir: join(app.getPath('downloads'), 'Shyrly'),
  })
  await node.start()
  nativeTheme.themeSource = node.snapshot().settings.theme
  nativeTheme.on('updated', () => {
    const { background, ...overlay } = chrome()
    window?.setBackgroundColor(background)
    if (process.platform !== 'darwin') window?.setTitleBarOverlay(overlay)
  })
  tray = new TrayIcon({
    resources: join(here, '../../resources'),
    onOpen: focusWindow,
    onQuit: () => app.quit(),
  })
  node.on('change', () => {
    const state = node.snapshot()
    window?.webContents.send('state', state)
    const offers = state.transfers.filter(({ direction, status }) => direction === 'in' && status === 'waiting')
    tray?.update(offers.length + state.agentRequests.length + (state.verification ? 1 : 0))
  })
  node.on('offer', (transfer) => {
    if (!window?.isFocused()) window?.flashFrame(true)
    notify(`${transfer.peerName} wants to send you files`, describe(transfer))
  })
  node.on('agentRequest', (request) => {
    if (!window?.isFocused()) window?.flashFrame(true)
    const [first, ...more] = request.items
    const what = more.length === 0 ? first!.name : `${first!.name} and ${more.length} more`
    notify(`${request.agent} wants to send files to ${request.peerName}`, `${what}. Open Shyrly to answer.`)
  })
  node.on('verify', ({ peerName }) => {
    if (!window?.isFocused()) window?.flashFrame(true)
    notify(`${peerName} wants to verify this computer`, 'Compare the code on both screens.')
  })
  node.on('finished', (transfer) => {
    // Files that only pass through are the business of the devices at both ends.
    if (transfer.from) return
    if (transfer.status === 'done') {
      const title = transfer.direction === 'in' ? 'Received from' : 'Sent to'
      notify(`${title} ${transfer.peerName}`, describe(transfer))
    } else if (transfer.status === 'failed') {
      notify(`Transfer with ${transfer.peerName} failed`, transfer.error ?? describe(transfer))
    }
  })
  registerIpc()
  if (!startedAtLogin()) createWindow()
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes(HIDDEN_FLAG)) focusWindow()
  })
  app.on('activate', focusWindow)
  app.on('window-all-closed', () => {
    if (quitting || !staysInTray()) app.quit()
  })
  app.on('before-quit', (event) => {
    if (quitting || !node) return
    if (confirmQuit()) quitting = true
    else event.preventDefault()
  })
  app.on('will-quit', (event) => {
    if (stopped || !node) return
    event.preventDefault()
    stopped = true
    tray?.destroy()
    // An unreachable device must not hold up quitting.
    const limit = new Promise((resolve) => setTimeout(resolve, 2000))
    // Windows are closed by now, and a second app.quit() can be ignored here.
    void Promise.race([node.stop(), limit]).finally(() => app.exit(0))
  })
  main().catch((error) => {
    dialog.showErrorBox('Shyrly could not start', String(error))
    app.exit(1)
  })
} else {
  app.quit()
}
