import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../app/icons'

const CLOSE_BUTTON =
  'grid size-11 shrink-0 place-items-center rounded-[9px] text-muted hover:bg-surface-muted hover:text-ink'
const PANEL_CLASS =
  'pop-in max-h-[calc(100dvh-1rem)] w-full overflow-y-auto overscroll-contain rounded-t-[18px] border border-line bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-lift sm:max-h-[calc(100dvh-2rem)] sm:rounded-[16px] sm:pb-5'
/** Shared portal, backdrop, and header for the send dialogs. */
export function SendDialog({
  onClose,
  labelledBy,
  descriptionId,
  title,
  titleClass,
  description,
  panelClass,
  dimClass,
  closeLabel,
  panelRef,
  closeRef,
  children,
}: {
  onClose: () => void
  labelledBy: string
  descriptionId?: string
  title: string
  titleClass: string
  description: ReactNode
  panelClass: string
  dimClass: string
  closeLabel: string
  panelRef: RefObject<HTMLDivElement | null>
  closeRef: RefObject<HTMLButtonElement | null>
  children: ReactNode
}) {
  return createPortal(
    <div
      className={`fixed inset-0 z-50 grid place-items-end p-0 sm:place-items-center sm:p-4 ${dimClass}`}
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={descriptionId}
        className={`${PANEL_CLASS} ${panelClass}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={labelledBy} className={titleClass}>
              {title}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 text-[13px] leading-5 text-muted"
            >
              {description}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            className={CLOSE_BUTTON}
          >
            <Icon name="x" size={17} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
