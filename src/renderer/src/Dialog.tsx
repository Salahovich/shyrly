import { X } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'

export function Dialog(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog
      ref={ref}
      aria-label={props.title}
      onClose={props.onClose}
      onMouseDown={(event) => event.target === ref.current && ref.current.close()}
    >
      <div className="dialog-body">
        <header>
          <h2>{props.title}</h2>
          <button className="icon-button" aria-label="Close" onClick={() => ref.current?.close()}>
            <X size={16} />
          </button>
        </header>
        {props.children}
      </div>
    </dialog>
  )
}
