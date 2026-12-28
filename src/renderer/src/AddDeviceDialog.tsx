import { useState } from 'react'
import type { AppState } from '../../shared/types'
import { Dialog } from './Dialog'

export function AddDeviceDialog({ state, onClose }: { state: AppState; onClose: () => void }) {
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { addresses, port } = state.self

  const add = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await window.shyrly.addAddress(address)
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog title="Add device" onClose={onClose}>
      <form
        className="add-form"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <label className="field">
          <span>IP address or computer name</span>
          <input
            autoFocus
            spellCheck={false}
            value={address}
            placeholder="192.168.1.20"
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <p className="field-note">
          Shyrly has to be open on that computer.
          {addresses.length > 0 && ` To add this one from there, use ${addresses[0]}${port === 53531 ? '' : `:${port}`}.`}
        </p>
        <div className="dialog-actions">
          <button className="button button-primary" disabled={busy || address.trim() === ''}>
            {busy ? 'Connecting' : 'Add device'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
