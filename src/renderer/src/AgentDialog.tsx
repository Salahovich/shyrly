import { useCallback, useEffect, useState } from 'react'
import type { AppState } from '../../shared/types'
import type { Run } from './App'
import { Dialog } from './Dialog'

type Client = 'claude' | 'codex' | 'other'
const clients: [Client, string][] = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['other', 'Other'],
]

const hints: Record<Client, string> = {
  claude: 'Run this once in a terminal, then start a new session.',
  codex: 'Add this to .codex/config.toml in your user folder, then restart Codex.',
  other: 'Add this to the MCP settings of your agent. The names can differ slightly.',
}

function snippetFor(client: Client, url: string, key: string): string {
  switch (client) {
    case 'claude':
      return `claude mcp add --scope user --transport http shyrly ${url} --header "Authorization: Bearer ${key}"`
    case 'codex':
      return `[mcp_servers.shyrly]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${key}" }`
    case 'other':
      return JSON.stringify(
        { mcpServers: { shyrly: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } },
        null,
        2,
      )
  }
}

export function AgentDialog({ state, run, onClose }: { state: AppState; run: Run; onClose: () => void }) {
  const { agentAccess, agentDevices } = state.settings
  const [client, setClient] = useState<Client>('claude')
  const [setup, setSetup] = useState<{ url: string; key: string }>()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string>()

  const load = useCallback(async () => setSetup(await window.shyrly.getAgentSetup()), [])
  useEffect(() => {
    if (state.agentsRunning) void load()
  }, [state.agentsRunning, load])

  // Errors belong in here, because the page behind the dialog is dimmed.
  const attempt = async (action: () => Promise<void>): Promise<void> => {
    setError(undefined)
    try {
      await action()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(snippetFor(client, setup!.url, setup!.key))
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <Dialog title="Agent access" onClose={onClose}>
      <label className="setting">
        <div>
          <h3>Let agents send files</h3>
          <p>Agents on this computer can ask to send files. You approve each one here.</p>
        </div>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={agentAccess}
          onChange={(event) => attempt(() => window.shyrly.setAgentAccess(event.target.checked))}
        />
      </label>
      {agentAccess && !state.agentsRunning && !error && (
        <p className="field-error">
          Agents cannot connect right now. Another program may be using their port. Turn this off and on to try
          again.
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {state.agentsRunning && setup && (
        <div className="setting-list">
          <h3>Set up an agent</h3>
          <div className="segments segments-wide" role="radiogroup" aria-label="Agent">
            {clients.map(([value, label]) => (
              <label key={value}>
                <input type="radio" name="client" checked={client === value} onChange={() => setClient(value)} />
                {label}
              </label>
            ))}
          </div>
          <p className="field-note">{hints[client]}</p>
          <pre className="snippet">{snippetFor(client, setup.url, `${setup.key.slice(0, 6)}…`)}</pre>
          <div className="setting-row">
            <button
              className="text-button"
              title="Agents that are already set up stop working until you set them up again"
              onClick={() => attempt(async () => (await window.shyrly.resetAgentKey(), load()))}
            >
              Replace key
            </button>
            <button className="button button-primary" onClick={() => attempt(copy)}>
              {copied ? 'Copied' : 'Copy with key'}
            </button>
          </div>
        </div>
      )}

      {agentDevices.length > 0 && (
        <div className="setting-list">
          <h3>Agents send without asking to</h3>
          {agentDevices.map((device) => (
            <div key={device.id} className="setting-row">
              <span>{device.name}</span>
              <button
                className="text-button"
                onClick={() => run(() => window.shyrly.disallowAgents(device.id))}
              >
                Ask again
              </button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}
