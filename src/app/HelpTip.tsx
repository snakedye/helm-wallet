import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { Icon } from './icons'
import { useDismiss } from './useDismiss'

/** Place inside a relative heading row to keep the help panel within its column. */
export function HelpTip({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const ref = useRef<HTMLSpanElement>(null)
  useDismiss(open, () => setOpen(false), ref)
  return (
    <span ref={ref} className="inline-flex shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
        className="group grid size-11 place-items-center rounded-[9px] text-muted hover:text-ink aria-expanded:text-ink"
      >
        <span className="grid size-8 place-items-center rounded-[8px] group-hover:bg-surface-muted group-aria-expanded:bg-surface-muted">
          <Icon name="info" size={16} />
        </span>
      </button>
      <span
        hidden={!open}
        id={id}
        className="absolute left-0 top-full z-20 w-full max-w-xs rounded-[10px] border border-control-line bg-surface p-3 text-sm leading-5 text-ink shadow-lift"
      >
        {children}
      </span>
    </span>
  )
}
