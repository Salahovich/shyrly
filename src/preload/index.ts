import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppState, ShyrlyApi } from '../shared/types'

const call =
  (channel: string) =>
  async (...args: unknown[]) => {
    const result = await ipcRenderer.invoke(channel, ...args)
    if (result?.error) throw new Error(result.error)
    return result?.value
  }

const channels = [
  'getState',
  'describe',
  'pickFiles',
  'pickFolder',
  'send',
  'respond',
  'cancel',
  'sendAgain',
  'clearHistory',
  'showInFolder',
  'openSaveDir',
  'chooseSaveDir',
  'updateSettings',
  'getStartAtLogin',
  'setStartAtLogin',
  'untrust',
  'addAddress',
  'removeAddress',
  'openPairing',
  'closePairing',
  'forgetPhone',
  'setAgentAccess',
  'getAgentSetup',
  'resetAgentKey',
  'answerAgent',
  'disallowAgents',
  'startVerification',
  'finishVerification',
  'unverify',
  'isFirewallBlocking',
  'allowThroughFirewall',
] as const satisfies (keyof ShyrlyApi)[]

contextBridge.exposeInMainWorld('shyrly', {
  ...Object.fromEntries(channels.map((channel) => [channel, call(channel)])),
  platform: process.platform,
  onState(listener: (state: AppState) => void) {
    const forward = (_event: unknown, state: AppState): void => listener(state)
    ipcRenderer.on('state', forward)
    return () => ipcRenderer.off('state', forward)
  },
  pathsOf: (files: File[]) => files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
})
