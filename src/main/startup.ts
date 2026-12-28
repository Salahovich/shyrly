import { app } from 'electron'

/** Passed by the system at sign-in, so Shyrly starts without its window. */
export const HIDDEN_FLAG = '--hidden'

const options = { args: [HIDDEN_FLAG] }

/** Linux has no such setting, and a development copy must not register itself. */
export const canStartAtLogin = (): boolean => app.isPackaged && process.platform !== 'linux'

export const startsAtLogin = (): boolean => {
  if (!canStartAtLogin()) return false
  const settings = app.getLoginItemSettings(options)
  // On Windows this also notices when the entry was turned off in Task Manager.
  return process.platform === 'win32' ? settings.executableWillLaunchAtLogin : settings.openAtLogin
}

export const setStartAtLogin = (enabled: boolean): void => {
  if (!canStartAtLogin()) return
  app.setLoginItemSettings({ openAtLogin: enabled, enabled, name: 'Shyrly', ...options })
}

export const startedAtLogin = (): boolean =>
  process.argv.includes(HIDDEN_FLAG) ||
  (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin)
