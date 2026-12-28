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

const here = dirname(fileURLToPath(import.meta.url))

// Lets a second copy run beside the first during development.
if (process.env.SHYRLY_DATA_DIR) app.setPath('userData', process.env.SHYRLY_DATA_DIR)

let window: BrowserWindow | undefined
let node: ShareNode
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
    if (!node.hasOpenTransfers()) return
    const choice = dialog.showMessageBoxSync(window!, {
      type: 'question',
      message: 'Files are still being transferred',
      detail: 'Closing Shyrly cancels them.',
      buttons: ['Keep open', 'Cancel transfers and close'],
      defaultId: 0,
      cancelId: 0,
    })
    if (choice === 0) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(here, '../renderer/index.html'))
}

function focusWindow(): void {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function notify(title: string, body: string): void {
  if (window?.isFocused() || !Notification.isSupported()) return
  const notification = new Notification({ title, body })
  notification.on('click', focusWindow)
  notification.show()
}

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
  updateSettings: async ({ name, saveDir, visible, theme, tailscale }) => {
    node.updateSettings({ name, saveDir, visible, theme, tailscale })
    if (theme) nativeTheme.themeSource = theme
  },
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
  node.on('change', () => window?.webContents.send('state', node.snapshot()))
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
    if (transfer.status === 'done') {
      const title = transfer.direction === 'in' ? 'Received from' : 'Sent to'
      notify(`${title} ${transfer.peerName}`, describe(transfer))
    } else if (transfer.status === 'failed') {
      notify(`Transfer with ${transfer.peerName} failed`, transfer.error ?? describe(transfer))
    }
  })
  registerIpc()
  createWindow()
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', focusWindow)
  app.on('activate', focusWindow)
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', (event) => {
    if (stopped || !node) return
    event.preventDefault()
    stopped = true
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
