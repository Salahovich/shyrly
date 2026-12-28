import { ArrowUp, File, FilePlus, Folder, FolderPlus, X } from 'lucide-react'
import type { Device, PickedPath } from '../../shared/types'
import type { Run } from './App'
import { formatBytes } from './format'

interface Props {
  staged: PickedPath[]
  device: Device | undefined
  recipients: Device[]
  dropping: boolean
  onStage: (picked: PickedPath[]) => void
  onRemove: (path: string) => void
  onSend: () => void
  run: Run
}

function hintFor({ dropping, device, recipients }: Props): string {
  if (dropping) return 'Drop to add'
  if (device?.kind === 'phone' && !device.online) {
    return `Open the Shyrly page on ${device.name} to send files to it`
  }
  if (device && !device.online) return `${device.name} is offline. Open Shyrly there to send files.`
  if (recipients.length === 0) return 'Drop files here now and send them once a device is online'
  return `Drop files here to send to ${device?.name ?? 'all devices'}`
}

export function Composer(props: Props) {
  const { staged, device, recipients, dropping, onStage, onRemove, onSend, run } = props
  const sendLabel = device || recipients.length < 2 ? 'Send' : `Send to ${recipients.length} devices`
  return (
    <form
      className="composer"
      data-dropping={dropping || undefined}
      onSubmit={(event) => {
        event.preventDefault()
        onSend()
      }}
    >
      {staged.length === 0 || dropping ? (
        <p className="composer-hint">{hintFor(props)}</p>
      ) : (
        <ul className="chips">
          {staged.map(({ path, name, kind, size }) => (
            <li key={path} className="chip" title={path}>
              {kind === 'folder' ? <Folder size={14} aria-hidden /> : <File size={14} aria-hidden />}
              <span className="chip-name">{name}</span>
              {kind === 'file' && <span className="chip-size">{formatBytes(size)}</span>}
              <button type="button" aria-label={`Remove ${name}`} onClick={() => onRemove(path)}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-actions">
        <button
          type="button"
          className="button button-quiet"
          onClick={() => run(async () => onStage(await window.shyrly.pickFiles()))}
        >
          <FilePlus size={15} aria-hidden /> Add files
        </button>
        <button
          type="button"
          className="button button-quiet"
          onClick={() => run(async () => onStage(await window.shyrly.pickFolder()))}
        >
          <FolderPlus size={15} aria-hidden /> Add folder
        </button>
        <button
          type="submit"
          className="button button-primary button-send"
          disabled={staged.length === 0 || recipients.length === 0}
        >
          {sendLabel} <ArrowUp size={15} aria-hidden />
        </button>
      </div>
    </form>
  )
}
