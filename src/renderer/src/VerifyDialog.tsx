import type { Verification } from '../../shared/types'
import type { Run } from './App'
import { Dialog } from './Dialog'

/** Opens on both computers at once, whichever one started it. */
export function VerifyDialog({ verification, run }: { verification: Verification; run: Run }) {
  const { peerName, code } = verification
  const finish = (matches: boolean) => run(() => window.shyrly.finishVerification(matches))
  return (
    <Dialog title={`Verify ${peerName}`} onClose={() => finish(false)}>
      <p>{peerName} shows a code right now. Is it this one?</p>
      <p className="code" aria-label={code.split('').join(' ')}>
        {code.slice(0, 3)} {code.slice(3)}
      </p>
      <p className="field-note">
        The same code on both screens means you are connected to that computer and nobody is in between. If they
        differ, do not send files to it. Confirm on both computers.
      </p>
      <div className="dialog-actions">
        <button className="button" onClick={() => finish(false)}>
          Codes differ
        </button>
        <button className="button button-primary" onClick={() => finish(true)}>
          Codes match
        </button>
      </div>
    </Dialog>
  )
}
