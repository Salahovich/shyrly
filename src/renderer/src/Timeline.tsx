import { File, Folder } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { Device, Transfer } from '../../shared/types'
import type { Run } from './App'
import { countFiles, formatBytes, formatRemaining, formatTime, progressOf } from './format'

interface Props {
  transfers: Transfer[]
  device: Device | undefined
  hasDevices: boolean
  onAdd: () => void
  onConnectPhone: () => void
  run: Run
}

export function Timeline({ transfers, device, hasDevices, onAdd, onConnectPhone, run }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  // Offers have their own card above the composer until they are answered.
  const shown = transfers.filter((entry) => entry.direction === 'out' || entry.status !== 'waiting')
  const newest = shown.at(-1)?.id

  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [newest])

  if (shown.length === 0) {
    return (
      <div className="timeline timeline-empty">
        {device || hasDevices ? (
          <>
            <h2>{device ? `Nothing shared with ${device.name} yet` : 'Ready to share'}</h2>
            <p>
              {device
                ? 'Drop files anywhere in this window.'
                : 'Drop files anywhere to send to everyone, or onto one device in the list.'}
            </p>
          </>
        ) : (
          <>
            <h2>Connect your first device</h2>
            <p>
              Phones connect by scanning a code. Computers on your network show up here once Shyrly is open on
              them.
            </p>
            <div className="empty-actions">
              <button className="button button-primary" onClick={onConnectPhone}>
                Connect phone
              </button>
              <button className="button" onClick={onAdd}>
                Add by address
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="timeline" ref={scroller}>
      <div className="timeline-column">
        {shown.map((transfer) => (
          <TransferRow key={transfer.id} transfer={transfer} showPeer={!device} run={run} />
        ))}
      </div>
    </div>
  )
}

const MAX_ITEMS = 5

export function ItemList({ transfer }: { transfer: Transfer }) {
  const rest = transfer.items.length - MAX_ITEMS
  return (
    <ul className="items">
      {transfer.items.slice(0, MAX_ITEMS).map((item, index) => (
        <li key={index}>
          {item.kind === 'folder' ? <Folder size={15} aria-hidden /> : <File size={15} aria-hidden />}
          <span className="item-name" title={item.name}>
            {item.name}
          </span>
          <span className="item-size">
            {item.kind === 'folder' && `${countFiles(item.fileCount)}, `}
            {formatBytes(item.size)}
          </span>
        </li>
      ))}
      {rest > 0 && <li className="items-rest">and {rest} more</li>}
    </ul>
  )
}

function statusText(transfer: Transfer): string {
  switch (transfer.status) {
    case 'waiting':
      return transfer.peerId.startsWith('phone-')
        ? `Tap Save on ${transfer.peerName} to receive this`
        : `Waiting for ${transfer.peerName} to accept`
    case 'active':
      return [
        `${formatBytes(transfer.doneBytes)} of ${formatBytes(transfer.totalBytes)}`,
        transfer.speed > 0 && `${formatBytes(transfer.speed)}/s`,
        formatRemaining(transfer),
      ]
        .filter(Boolean)
        .join(', ')
    case 'done':
      return transfer.direction === 'in' ? 'Received' : 'Sent'
    case 'declined':
      return transfer.direction === 'in' ? 'You declined this' : `${transfer.peerName} declined`
    case 'cancelled':
      return transfer.error ?? 'Cancelled'
    case 'failed':
      return transfer.error ?? 'Failed'
  }
}

function TransferRow({ transfer, showPeer, run }: { transfer: Transfer; showPeer: boolean; run: Run }) {
  const { id, status, direction, from, peerName } = transfer
  const open = status === 'waiting' || status === 'active'
  return (
    <article className="transfer" data-direction={direction} data-status={status}>
      {from ? (
        <h3>
          {from.name} to {peerName}
        </h3>
      ) : (
        showPeer && (
          <h3>
            {direction === 'in' ? 'From' : 'To'} {peerName}
          </h3>
        )
      )}
      <div className="bubble">
        <ItemList transfer={transfer} />
        {status === 'active' && (
          <progress max={1} value={progressOf(transfer)} aria-label={`${transfer.peerName} progress`} />
        )}
      </div>
      <footer>
        <span className="transfer-status">{statusText(transfer)}</span>
        {transfer.agent && <span>Asked by {transfer.agent}</span>}
        {!open && <time>{formatTime(transfer.finishedAt ?? transfer.createdAt)}</time>}
        {open && (
          <button className="text-button" onClick={() => run(() => window.shyrly.cancel(id))}>
            Cancel
          </button>
        )}
        {status === 'done' && direction === 'in' && (
          <button className="text-button" onClick={() => run(() => window.shyrly.showInFolder(id))}>
            Show in folder
          </button>
        )}
        {!open && status !== 'done' && transfer.sourcePaths && (
          <button className="text-button" onClick={() => run(() => window.shyrly.sendAgain(id))}>
            Send again
          </button>
        )}
      </footer>
    </article>
  )
}
