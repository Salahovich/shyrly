import { useEffect, useState } from 'react'
import type { AppState, ThemeChoice } from '../../shared/types'
import type { Run } from './App'
import { Dialog } from './Dialog'

const themes: [ThemeChoice, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]

interface Props {
  state: AppState
  run: Run
  onAgents: () => void
  onClose: () => void
}

export function SettingsDialog({ state, run, onAgents, onClose }: Props) {
  const { settings } = state
  const [name, setName] = useState(settings.name)
  const [startAtLogin, setStartAtLogin] = useState<boolean>()
  useEffect(() => void window.shyrly.getStartAtLogin().then(setStartAtLogin), [])
  const saveName = (): void => {
    if (name.trim() === '') setName(settings.name)
    else if (name !== settings.name) void run(() => window.shyrly.updateSettings({ name }))
  }
  return (
    <Dialog
      title="Settings"
      onClose={() => {
        saveName()
        onClose()
      }}
    >
      <label className="field">
        <span>Device name</span>
        <input
          value={name}
          maxLength={48}
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => event.key === 'Enter' && saveName()}
        />
      </label>

      <div className="setting">
        <div>
          <h3>Save files to</h3>
          <button className="path" title="Open folder" onClick={() => run(window.shyrly.openSaveDir)}>
            {settings.saveDir}
          </button>
        </div>
        <button className="button" onClick={() => run(window.shyrly.chooseSaveDir)}>
          Change
        </button>
      </div>

      <label className="setting">
        <div>
          <h3>Visible to others</h3>
          <p>Computers on your network can find this one and its phones.</p>
        </div>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.visible}
          onChange={(event) => run(() => window.shyrly.updateSettings({ visible: event.target.checked }))}
        />
      </label>

      {(state.hasTailscale || !settings.tailscale) && (
        <label className="setting">
          <div>
            <h3>Find computers on Tailscale</h3>
            <p>Your own computers show up here, even away from home.</p>
          </div>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={settings.tailscale}
            onChange={(event) => run(() => window.shyrly.updateSettings({ tailscale: event.target.checked }))}
          />
        </label>
      )}

      <label className="setting">
        <div>
          <h3>Keep running when closed</h3>
          <p>
            Closing the window leaves Shyrly {window.shyrly.platform === 'darwin' ? 'in the menu bar' : 'beside the clock'},
            ready to receive.
          </p>
        </div>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.closeToTray}
          onChange={(event) => run(() => window.shyrly.updateSettings({ closeToTray: event.target.checked }))}
        />
      </label>

      {startAtLogin !== undefined && (
        <label className="setting">
          <div>
            <h3>{window.shyrly.platform === 'win32' ? 'Start with Windows' : 'Open at login'}</h3>
            <p>Shyrly starts quietly, without opening its window.</p>
          </div>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={startAtLogin}
            onChange={async (event) => {
              const enabled = event.target.checked
              await run(() => window.shyrly.setStartAtLogin(enabled))
              setStartAtLogin(await window.shyrly.getStartAtLogin())
            }}
          />
        </label>
      )}

      <div className="setting">
        <div>
          <h3>Agent access</h3>
          <p>{settings.agentAccess ? 'On. Agents ask here before they send.' : 'Let Claude Code, Codex and others send files.'}</p>
        </div>
        <button
          className="button"
          onClick={() => {
            saveName()
            onAgents()
          }}
        >
          Set up
        </button>
      </div>

      <div className="setting">
        <h3 id="theme-label">Theme</h3>
        <div className="segments" role="radiogroup" aria-labelledby="theme-label">
          {themes.map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="theme"
                checked={settings.theme === value}
                onChange={() => run(() => window.shyrly.updateSettings({ theme: value }))}
              />
              {label}
            </label>
          ))}
        </div>
      </div>

      {state.phones.length > 0 && (
        <div className="setting-list">
          <h3>Phones</h3>
          {state.phones.map((phone) => (
            <div key={phone.id} className="setting-row">
              <span>{phone.name}</span>
              <button className="text-button" onClick={() => run(() => window.shyrly.forgetPhone(phone.id))}>
                Disconnect
              </button>
            </div>
          ))}
        </div>
      )}

      {settings.verified.length > 0 && (
        <div className="setting-list">
          <h3>Verified computers</h3>
          {settings.verified.map((device) => (
            <div key={device.id} className="setting-row">
              <span>{device.name}</span>
              <button className="text-button" onClick={() => run(() => window.shyrly.unverify(device.id))}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {settings.trusted.length > 0 && (
        <div className="setting-list">
          <h3>Always accepted</h3>
          {settings.trusted.map((device) => (
            <div key={device.id} className="setting-row">
              <span>{device.name}</span>
              <button className="text-button" onClick={() => run(() => window.shyrly.untrust(device.id))}>
                Ask again
              </button>
            </div>
          ))}
        </div>
      )}

      {settings.addresses.length > 0 && (
        <div className="setting-list">
          <h3>Added by address</h3>
          {settings.addresses.map((address) => (
            <div key={address} className="setting-row">
              <span>{address}</span>
              <button className="text-button" onClick={() => run(() => window.shyrly.removeAddress(address))}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="setting">
        <div>
          <h3>Transfer history</h3>
          <p>Clearing it keeps the files.</p>
        </div>
        <button
          className="button"
          disabled={state.transfers.length === 0}
          onClick={() => run(window.shyrly.clearHistory)}
        >
          Clear
        </button>
      </div>
    </Dialog>
  )
}
