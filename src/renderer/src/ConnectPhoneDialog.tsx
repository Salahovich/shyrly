import { Check } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { encode } from 'uqr'
import type { AppState } from '../../shared/types'
import { Dialog } from './Dialog'
import { FirewallNotice, type Firewall } from './FirewallNotice'

/** Always dark on white: many phone cameras cannot read inverted codes. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 3 })
    const path = data
      .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
      .join('')
    return { size, path }
  }, [text])
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code to scan with your phone">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" shapeRendering="crispEdges" />
    </svg>
  )
}

interface Props {
  state: AppState
  firewall: Firewall
  onClose: () => void
}

export function ConnectPhoneDialog({ state, firewall, onClose }: Props) {
  const [links, setLinks] = useState<string[]>()
  const [link, setLink] = useState<string>()

  useEffect(() => {
    let closed = false
    window.shyrly.openPairing().then(
      (found) => {
        if (closed) return
        setLinks(found)
        setLink(found[0])
      },
      () => setLinks([]),
    )
    return () => {
      closed = true
      void window.shyrly.closePairing()
    }
  }, [])

  const connected = state.devices.filter((device) => device.kind === 'phone' && device.online)

  return (
    <Dialog title="Connect phone" onClose={onClose}>
      <FirewallNotice firewall={firewall} />
      {link && (
        <div className="pairing">
          <QrCode text={link} />
          <div>
            <p>Scan this with your phone's camera and open the link. The phone has to be on the same Wi‑Fi.</p>
            <p>You can scan it with several phones while this window is open.</p>
            <p className="pairing-link">{link.replace('http://', '')}</p>
          </div>
        </div>
      )}
      {links?.length === 0 && (
        <p>This computer is not connected to a network. Connect it to your Wi-Fi or router, then try again.</p>
      )}
      {links && links.length > 1 && (
        <label className="setting">
          <span>If the page does not open, try another network</span>
          <select value={link} onChange={(event) => setLink(event.target.value)}>
            {links.map((entry) => (
              <option key={entry} value={entry}>
                {new URL(entry).hostname}
              </option>
            ))}
          </select>
        </label>
      )}
      {connected.length > 0 && (
        <ul className="connected" aria-live="polite">
          {connected.map((device) => (
            <li key={device.id}>
              <Check size={15} aria-hidden /> {device.name} connected
            </li>
          ))}
        </ul>
      )}
      <p className="field-note">
        Files to and from phones are not encrypted on their way, so use this on a network you trust.
      </p>
    </Dialog>
  )
}
