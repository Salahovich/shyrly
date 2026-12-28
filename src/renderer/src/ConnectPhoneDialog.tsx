import { Check } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { encode } from 'uqr'
import type { AppState, PhoneLink } from '../../shared/types'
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

function Scan({ url, children }: { url: string; children: ReactNode }) {
  return (
    <div className="pairing">
      <QrCode text={url} />
      <div>
        {children}
        <p className="pairing-link">{url}</p>
      </div>
    </div>
  )
}

type Way = 'wifi' | 'encrypted' | 'tailscale'

/** "AB:CD:EF" as phones show it, in rows that are easy to compare. */
const Fingerprint = ({ value }: { value: string }) => (
  <code className="fingerprint">{value.replaceAll(':', ' ')}</code>
)

function EncryptedSetup({ link }: { link: NonNullable<PhoneLink['encrypted']> }) {
  const [step, setStep] = useState<1 | 2>(1)
  if (step === 2) {
    return (
      <>
        <Scan url={link.url}>
          <h3>2. Connect</h3>
          <p>Scan this code with the phone that has the certificate.</p>
          <p>If the browser shows a warning, the certificate is not installed yet. Do not continue past it.</p>
        </Scan>
        <div className="dialog-actions">
          <button className="button" onClick={() => setStep(1)}>
            Back to certificate
          </button>
        </div>
      </>
    )
  }
  return (
    <>
      <Scan url={link.certificateUrl}>
        <h3>1. Install the certificate</h3>
        <p>Scan this and follow the steps on the phone. Each phone needs this once.</p>
      </Scan>
      <div className="setting-list">
        <h3>SHA-256 fingerprint</h3>
        <Fingerprint value={link.fingerprint} />
        <p className="field-note">
          Compare this with the certificate on the phone. If they differ, someone on your network has swapped it:
          remove it from the phone.
        </p>
      </div>
      <div className="dialog-actions">
        <button className="button button-primary" onClick={() => setStep(2)}>
          Certificate is installed
        </button>
      </div>
    </>
  )
}

interface Props {
  state: AppState
  firewall: Firewall
  onClose: () => void
}

export function ConnectPhoneDialog({ state, firewall, onClose }: Props) {
  const [links, setLinks] = useState<PhoneLink[]>()
  const [way, setWay] = useState<Way>('wifi')
  const [address, setAddress] = useState<string>()

  useEffect(() => {
    let closed = false
    window.shyrly.openPairing().then(
      (found) => {
        if (closed) return
        setLinks(found)
        if (!found.some((link) => link.network === 'local') && found.length > 0) setWay('tailscale')
      },
      () => setLinks([]),
    )
    return () => {
      closed = true
      void window.shyrly.closePairing()
    }
  }, [])

  const local = links?.filter((link) => link.network === 'local') ?? []
  const tailscale = links?.find((link) => link.network === 'tailscale')
  const wifi = local.find((link) => link.address === address) ?? local[0]
  const connected = state.devices.filter((device) => device.kind === 'phone' && device.online)
  const ways: [Way, string, boolean][] = [
    ['wifi', 'Wi-Fi', wifi !== undefined],
    ['encrypted', 'Encrypted Wi-Fi', wifi !== undefined],
    ['tailscale', 'Tailscale', tailscale !== undefined],
  ]

  return (
    <Dialog title="Connect phone" onClose={onClose}>
      {way !== 'tailscale' && <FirewallNotice firewall={firewall} />}
      {links && links.length > 0 && (
        <div className="segments segments-wide" role="radiogroup" aria-label="Connection">
          {ways
            .filter(([, , available]) => available)
            .map(([value, label]) => (
              <label key={value}>
                <input type="radio" name="way" checked={way === value} onChange={() => setWay(value)} />
                {label}
              </label>
            ))}
        </div>
      )}

      {way === 'wifi' && wifi && (
        <>
          <Scan url={wifi.url}>
            <p>Scan this with your phone's camera and open the link. The phone has to be on the same Wi‑Fi.</p>
            <p>You can scan it with several phones while this window is open.</p>
          </Scan>
          <p className="field-note">
            Works right away, but files are not encrypted on their way. Use it on a network you trust.
          </p>
        </>
      )}
      {way === 'encrypted' && wifi?.encrypted && <EncryptedSetup link={wifi.encrypted} />}
      {way === 'tailscale' && tailscale && (
        <>
          <Scan url={tailscale.url}>
            <p>Turn on Tailscale on your phone, signed in to the same account, then scan this.</p>
            <p>This also works away from home, as long as this computer is on.</p>
          </Scan>
          <p className="field-note">
            Tailscale encrypts everything between the phone and this computer. The browser may still say "Not
            secure", because it cannot see that.
          </p>
        </>
      )}

      {way !== 'tailscale' && local.length > 1 && (
        <label className="setting">
          <span>If the page does not open, try another network</span>
          <select value={wifi?.address} onChange={(event) => setAddress(event.target.value)}>
            {local.map((link) => (
              <option key={link.address}>{link.address}</option>
            ))}
          </select>
        </label>
      )}
      {links?.length === 0 && (
        <p>This computer is not connected to a network. Connect it to your Wi‑Fi or router, then try again.</p>
      )}
      {connected.length > 0 && (
        <ul className="connected" aria-live="polite">
          {connected.map((device) => (
            <li key={device.id}>
              <Check size={15} aria-hidden /> {device.name} connected{device.encrypted && ', encrypted'}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}
