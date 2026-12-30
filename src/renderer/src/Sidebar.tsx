import { Monitor, MonitorSmartphone, Plus, QrCode, Settings, ShieldCheck, Smartphone } from 'lucide-react'
import type { AppState, Device, Transfer } from '../../shared/types'
import { platformName, progressOf } from './format'
import { Logo } from './Logo'

export const ALL = 'all'

interface Props {
  state: AppState
  selected: string
  dropTarget: string | undefined
  onSelect: (id: string) => void
  onAdd: () => void
  onConnectPhone: () => void
  onSettings: () => void
}

function statusOf(device: Device, transfers: Transfer[]): string {
  const own = transfers.filter((transfer) => transfer.peerId === device.id)
  if (own.some((entry) => entry.status === 'waiting' && entry.direction === 'in')) return 'Wants to send'
  const active = own.find((entry) => entry.status === 'active')
  if (active) {
    return `${active.direction === 'in' ? 'Receiving' : 'Sending'} ${Math.floor(progressOf(active) * 100)}%`
  }
  if (own.some((entry) => entry.status === 'waiting')) return 'Waiting for reply'
  if (!device.online) return device.kind === 'phone' ? 'Page closed' : 'Offline'
  if (device.through) return `Phone through ${device.through}`
  const kind = device.kind === 'phone' ? 'Phone' : platformName(device.platform)
  return device.via === 'tailscale' ? `${kind} on Tailscale` : kind
}

export function Sidebar(props: Props) {
  const { state, selected, dropTarget, onSelect, onAdd, onConnectPhone, onSettings } = props
  const online = state.devices.filter((device) => device.online).length
  return (
    <aside className="sidebar">
      <div className="titlebar sidebar-title">
        <Logo size={18} />
        <span className="wordmark">Shyrly</span>
      </div>
      <nav className="devices" aria-label="Devices">
        <button
          className="device"
          aria-current={selected === ALL || undefined}
          onClick={() => onSelect(ALL)}
        >
          <MonitorSmartphone size={16} aria-hidden />
          <span className="device-name">All devices</span>
          <span className="device-status">{online === 0 ? 'None online' : `${online} online`}</span>
        </button>
        <div className="devices-heading">
          <h2>Devices</h2>
          <button className="icon-button" onClick={onAdd} aria-label="Add by address" title="Add by address">
            <Plus size={15} />
          </button>
        </div>
        {state.devices.map((device) => (
          <button
            key={device.id}
            className="device"
            data-online={device.online}
            data-drop-device={device.online ? device.id : undefined}
            data-dropping={(device.online && dropTarget === device.id) || undefined}
            aria-current={selected === device.id || undefined}
            title={device.address}
            onClick={() => onSelect(device.id)}
          >
            {device.kind === 'phone' ? <Smartphone size={16} aria-hidden /> : <Monitor size={16} aria-hidden />}
            <span className="device-name">
              {device.name}
              {state.settings.verified.some((entry) => entry.id === device.id) && (
                <ShieldCheck size={13} aria-label="Verified" />
              )}
            </span>
            <span className="device-status">
              {dropTarget === device.id ? 'Drop to send' : statusOf(device, state.transfers)}
            </span>
          </button>
        ))}
        {state.devices.length === 0 && <p className="devices-empty">Looking for computers</p>}
        <button className="connect-phone" onClick={onConnectPhone}>
          <QrCode size={16} aria-hidden /> Connect phone
        </button>
      </nav>
      <button className="self" onClick={onSettings} title="Settings">
        <span className="self-text">
          <span className="device-name">{state.settings.name}</span>
          <span className="device-status">
            {state.settings.visible ? 'Visible to others' : 'Hidden from others'}
          </span>
        </span>
        <Settings size={16} aria-hidden />
      </button>
    </aside>
  )
}
