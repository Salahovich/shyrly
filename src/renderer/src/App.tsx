import { LockOpen, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, PickedPath } from '../../shared/types'
import { AddDeviceDialog } from './AddDeviceDialog'
import { AgentDialog } from './AgentDialog'
import { AgentRequests } from './AgentRequests'
import { Composer } from './Composer'
import { ConnectPhoneDialog } from './ConnectPhoneDialog'
import { FirewallNotice, useFirewall } from './FirewallNotice'
import { Offers } from './Offers'
import { SettingsDialog } from './SettingsDialog'
import { ALL, Sidebar } from './Sidebar'
import { Timeline } from './Timeline'
import { VerifyDialog } from './VerifyDialog'

export type Run = (action: () => Promise<unknown>) => Promise<boolean>

const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
const deviceUnder = (event: DragEvent): string | undefined =>
  (event.target as Element | null)?.closest?.<HTMLElement>('[data-drop-device]')?.dataset.dropDevice

export function App() {
  const [state, setState] = useState<AppState>()
  const [selected, setSelected] = useState(ALL)
  const [staged, setStaged] = useState<PickedPath[]>([])
  const [dragOver, setDragOver] = useState<string>()
  const [open, setOpen] = useState<'settings' | 'add' | 'phone' | 'agents'>()
  const [error, setError] = useState<string>()
  const firewall = useFirewall()

  useEffect(() => {
    void window.shyrly.getState().then(setState)
    return window.shyrly.onState(setState)
  }, [])

  const run = useCallback<Run>(async (action) => {
    setError(undefined)
    try {
      await action()
      return true
    } catch (reason) {
      setError((reason as Error).message)
      return false
    }
  }, [])

  const stage = useCallback((picked: PickedPath[]) => {
    setStaged((current) => {
      const known = new Set(current.map((entry) => entry.path))
      return [...current, ...picked.filter((entry) => !known.has(entry.path))]
    })
  }, [])

  // Clearing the history can remove the device that is open.
  const device = state?.devices.find((entry) => entry.id === selected)
  const target = device ? device.id : ALL
  const verified = state?.settings.verified.some((entry) => entry.id === device?.id)
  const online = state?.devices.filter((entry) => entry.online) ?? []
  const recipients = device ? (device.online ? [device] : []) : online

  // The drag listeners live on the window, so they read the latest values here.
  const latest = useRef({ online })
  latest.current = { online }

  useEffect(() => {
    let depth = 0
    const enter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      depth++
      setDragOver(deviceUnder(event) ?? '')
    }
    const over = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = 'copy'
      setDragOver(deviceUnder(event) ?? '')
    }
    const leave = (event: DragEvent): void => {
      if (hasFiles(event) && --depth <= 0) {
        depth = 0
        setDragOver(undefined)
      }
    }
    const drop = (event: DragEvent): void => {
      event.preventDefault()
      depth = 0
      setDragOver(undefined)
      const paths = window.shyrly.pathsOf([...(event.dataTransfer?.files ?? [])])
      if (paths.length === 0) return
      const id = deviceUnder(event)
      if (id && latest.current.online.some((entry) => entry.id === id)) {
        setSelected(id)
        void run(() => window.shyrly.send([id], paths))
      } else {
        void run(async () => stage(await window.shyrly.describe(paths)))
      }
    }
    const paste = (event: ClipboardEvent): void => {
      const paths = window.shyrly.pathsOf([...(event.clipboardData?.files ?? [])])
      if (paths.length > 0) void run(async () => stage(await window.shyrly.describe(paths)))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      window.removeEventListener('paste', paste)
    }
  }, [run, stage])

  if (!state) return null

  const send = async (): Promise<void> => {
    const sent = await run(() =>
      window.shyrly.send(
        recipients.map((entry) => entry.id),
        staged.map((entry) => entry.path),
      ),
    )
    if (sent) setStaged([])
  }

  const transfers = device
    ? state.transfers.filter((transfer) => transfer.peerId === device.id || transfer.from?.id === device.id)
    : state.transfers

  return (
    <div className="app">
      <Sidebar
        state={state}
        selected={target}
        dropTarget={dragOver}
        onSelect={setSelected}
        onAdd={() => setOpen('add')}
        onConnectPhone={() => setOpen('phone')}
        onSettings={() => setOpen('settings')}
      />
      <main className="main">
        <header className="titlebar">
          <h1>{device?.name ?? 'All devices'}</h1>
          {device && !device.online && <span className="titlebar-note">Offline</span>}
          {verified && (
            <span className="titlebar-note titlebar-verified">
              <ShieldCheck size={15} aria-hidden /> Verified
            </span>
          )}
          {device?.online && !device.encrypted && (
            <span className="titlebar-note">
              <LockOpen size={14} aria-hidden /> Not encrypted
            </span>
          )}
          {device?.online && device.kind === 'computer' && !verified && (
            <button
              className="text-button titlebar-action"
              onClick={() => run(() => window.shyrly.startVerification(device.id))}
            >
              Verify
            </button>
          )}
        </header>
        <Timeline
          key={target}
          transfers={transfers}
          device={device}
          hasDevices={online.length > 0}
          onAdd={() => setOpen('add')}
          onConnectPhone={() => setOpen('phone')}
          run={run}
        />
        <div className="dock">
          <FirewallNotice firewall={firewall} />
          <AgentRequests state={state} run={run} />
          <Offers state={state} run={run} />
          {error && (
            <div className="error" role="alert">
              <span>{error}</span>
              <button className="text-button" onClick={() => setError(undefined)}>
                Dismiss
              </button>
            </div>
          )}
          <Composer
            staged={staged}
            device={device}
            recipients={recipients}
            dropping={dragOver === ''}
            onStage={stage}
            onRemove={(path) => setStaged((all) => all.filter((entry) => entry.path !== path))}
            onSend={send}
            run={run}
          />
        </div>
      </main>
      {state.verification && (
        <VerifyDialog key={state.verification.code} verification={state.verification} run={run} />
      )}
      {open === 'settings' && (
        <SettingsDialog
          state={state}
          run={run}
          onAgents={() => setOpen('agents')}
          onClose={() => setOpen(undefined)}
        />
      )}
      {open === 'agents' && <AgentDialog state={state} run={run} onClose={() => setOpen(undefined)} />}
      {open === 'phone' && (
        <ConnectPhoneDialog state={state} firewall={firewall} onClose={() => setOpen(undefined)} />
      )}
      {open === 'add' && <AddDeviceDialog state={state} onClose={() => setOpen(undefined)} />}
    </div>
  )
}
