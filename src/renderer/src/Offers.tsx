import { useState } from 'react'
import type { AppState, Transfer } from '../../shared/types'
import type { Run } from './App'
import { countFiles, formatBytes } from './format'
import { ItemList } from './Timeline'

/** Incoming offers stay in view whichever device is open. */
export function Offers({ state, run }: { state: AppState; run: Run }) {
  const offers = state.transfers.filter((entry) => entry.direction === 'in' && entry.status === 'waiting')
  const offer = offers[0]
  if (!offer) return null
  const known = state.transfers.some((entry) => entry.peerId === offer.peerId && entry.status === 'done')
  const { verified } = state.settings
  const borrowsName =
    verified.some((entry) => entry.name === offer.peerName) && !verified.some((entry) => entry.id === offer.peerId)
  return (
    <Offer
      key={offer.id}
      offer={offer}
      known={known}
      borrowsName={borrowsName}
      more={offers.length - 1}
      run={run}
    />
  )
}

function Offer(props: {
  offer: Transfer
  known: boolean
  borrowsName: boolean
  more: number
  run: Run
}) {
  const { offer, known, borrowsName, more, run } = props
  const [always, setAlways] = useState(false)
  const respond = (accept: boolean) => run(() => window.shyrly.respond(offer.id, accept, always))
  return (
    <section className="offer" aria-live="polite">
      <h2>
        {offer.peerName} wants to send you {countFiles(offer.fileCount)}, {formatBytes(offer.totalBytes)}
      </h2>
      <ItemList transfer={offer} />
      {borrowsName && (
        <p className="offer-warning" role="alert">
          This is not the {offer.peerName} you verified. It is another device with the same name.
        </p>
      )}
      {!known && !borrowsName && <p>You have not shared with this device before. Accept only if you expect these files.</p>}
      <div className="offer-actions">
        <label className="check">
          <input type="checkbox" checked={always} onChange={(event) => setAlways(event.target.checked)} />
          Always accept from this device
        </label>
        {more > 0 && <span className="offer-more">{more} more waiting</span>}
        <button className="button" onClick={() => respond(false)}>
          Decline
        </button>
        <button className="button button-primary" onClick={() => respond(true)}>
          Accept
        </button>
      </div>
    </section>
  )
}
