import { useCallback, useEffect, useState } from 'react'

export interface Firewall {
  blocking: boolean
  allowing: boolean
  error: string | undefined
  allow: () => Promise<void>
}

export function useFirewall(): Firewall {
  const [blocking, setBlocking] = useState(false)
  const [allowing, setAllowing] = useState(false)
  const [error, setError] = useState<string>()

  const check = useCallback(async () => setBlocking(await window.shyrly.isFirewallBlocking()), [])
  useEffect(() => void check(), [check])

  const allow = async (): Promise<void> => {
    setAllowing(true)
    setError(undefined)
    try {
      await window.shyrly.allowThroughFirewall()
    } catch (reason) {
      setError((reason as Error).message)
    }
    await check()
    setAllowing(false)
  }
  return { blocking, allowing, error, allow }
}

export function FirewallNotice({ firewall }: { firewall: Firewall }) {
  if (!firewall.blocking) return null
  return (
    <div className="notice" role="status">
      <div>
        <h3>Windows Firewall is blocking Shyrly</h3>
        <p>
          {firewall.error ??
            'Phones and other computers cannot reach this one. Windows will ask for permission to change this.'}
        </p>
      </div>
      <button className="button" disabled={firewall.allowing} onClick={firewall.allow}>
        {firewall.allowing ? 'Waiting for Windows' : 'Fix firewall'}
      </button>
    </div>
  )
}
