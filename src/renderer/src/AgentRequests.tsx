import { File, Folder } from 'lucide-react'
import { useState } from 'react'
import type { AgentRequest, AppState } from '../../shared/types'
import type { Run } from './App'
import { countFiles, formatBytes } from './format'

/** Agents wait here for the user, whichever device is open. */
export function AgentRequests({ state, run }: { state: AppState; run: Run }) {
  const request = state.agentRequests[0]
  if (!request) return null
  return <Request key={request.id} request={request} more={state.agentRequests.length - 1} run={run} />
}

function Request({ request, more, run }: { request: AgentRequest; more: number; run: Run }) {
  const { id, agent, peerName, items, fileCount, totalBytes, secrets, canAlwaysAllow } = request
  const [always, setAlways] = useState(false)
  const answer = (allow: boolean) => run(() => window.shyrly.answerAgent(id, allow, always))
  return (
    <section className="offer" aria-live="polite">
      <h2>
        {agent} wants to send {countFiles(fileCount)}, {formatBytes(totalBytes)}, to {peerName}
      </h2>
      {/* Every item is listed: an agent could hide one behind "and 40 more". */}
      <ul className="items">
        {items.map((item) => (
          <li key={item.path}>
            {item.kind === 'folder' ? <Folder size={15} aria-hidden /> : <File size={15} aria-hidden />}
            <span className="item-path">{item.path}</span>
            <span className="item-size">
              {item.kind === 'folder' && `${countFiles(item.fileCount)}, `}
              {formatBytes(item.size)}
            </span>
          </li>
        ))}
      </ul>
      {secrets.length > 0 && (
        <div className="offer-warning" role="alert">
          <p>This may contain passwords or keys. Decline unless you asked for exactly this.</p>
          <ul className="secrets">
            {secrets.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="offer-actions">
        {canAlwaysAllow && (
          <label className="check">
            <input type="checkbox" checked={always} onChange={(event) => setAlways(event.target.checked)} />
            Always allow agents to send to {peerName}
          </label>
        )}
        {more > 0 && <span className="offer-more">{more} more waiting</span>}
        <button className="button push" onClick={() => answer(false)}>
          Decline
        </button>
        <button className="button button-primary" onClick={() => answer(true)}>
          Allow sending
        </button>
      </div>
    </section>
  )
}
