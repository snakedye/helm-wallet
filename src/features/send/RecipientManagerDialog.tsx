import { useRef, useState } from 'react'
import { useDialogFocus } from '../../app/useDialogFocus'
import { AddressMark } from '../../app/AddressMark'
import { Icon } from '../../app/icons'
import { shortAddress } from '../../lib/helm/units'
import type { RecipientRecord } from '../../lib/storage/db'
import { recipientAddress, type RecentRecipient } from './useRecipients'
import { SendDialog } from './SendDialog'

const ICON_BUTTON =
  'grid size-11 shrink-0 place-items-center rounded-[9px] text-muted hover:bg-surface-muted hover:text-ink'
const SMALL_PRIMARY =
  'inline-flex min-h-11 items-center rounded-[10px] bg-accent px-3 text-[13px] font-semibold text-accent-ink disabled:opacity-50'
const CANCEL_BUTTON =
  'inline-flex min-h-11 items-center rounded-[10px] px-2 text-[13px] text-muted hover:text-ink'
const ROW_BUTTON =
  'flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-[9px] px-1 text-left transition-colors hover:bg-surface-muted'
const RECENT_BUTTON =
  'flex min-h-12 w-full items-center gap-3 rounded-[9px] px-1 text-left transition-colors hover:bg-surface-muted'
const DANGER_PANEL =
  'mt-2 rounded-[10px] border border-danger/25 bg-danger-soft/50 p-3'
const DANGER_BUTTON =
  'inline-flex min-h-11 items-center rounded-[9px] bg-danger px-3 text-[13px] font-semibold text-danger-ink disabled:opacity-50'
const KEEP_BUTTON =
  'inline-flex min-h-11 items-center rounded-[9px] px-3 text-[13px] text-muted hover:text-ink'

/**
 * Pick, rename, or remove saved recipients. Names live in the wallet database
 * and are erased with the vault, so this dialog deliberately has no account or
 * node context.
 */
export function RecipientManagerDialog({
  open,
  items,
  loading = false,
  recent = [],
  error,
  onClose,
  onSelect,
  onEnterAddress,
  onRename,
  onRemove,
}: {
  open: boolean
  items: RecipientRecord[]
  loading?: boolean
  recent?: readonly RecentRecipient[]
  error: string | null
  onClose: () => void
  onSelect?: (address: string) => void
  onEnterAddress?: () => void
  onRename: (record: RecipientRecord, label: string) => Promise<void>
  onRemove: (record: RecipientRecord) => Promise<void>
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useDialogFocus(open, onClose, closeRef)
  const [edit, setEdit] = useState<{ id: string; label: string } | null>(null)
  const [pendingRemove, setPendingRemove] = useState<RecipientRecord | null>(
    null,
  )
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  if (!open) return null
  const unsavedRecent = recent.filter(
    (item) => !items.some((record) => record.address === item.commitment),
  )
  const empty = !loading && items.length === 0 && unsavedRecent.length === 0

  async function act(
    action: () => Promise<void>,
    fallback: string,
  ): Promise<void> {
    setBusy(true)
    setActionError(null)
    try {
      await action()
    } catch (caught) {
      setActionError(
        caught instanceof Error && caught.message.length > 0
          ? caught.message
          : fallback,
      )
    } finally {
      setBusy(false)
    }
  }
  function rename(record: RecipientRecord): void {
    const label = edit?.label.trim() ?? ''
    if (label.length === 0) {
      setActionError('Enter a name.')
      return
    }
    void act(async () => {
      await onRename(record, label)
      setEdit(null)
    }, 'The name could not be saved.')
  }
  function remove(record: RecipientRecord): void {
    void act(async () => {
      await onRemove(record)
      setPendingRemove(null)
    }, 'The name could not be removed.')
  }

  return (
    <SendDialog
      onClose={onClose}
      labelledBy="saved-names-title"
      title="Saved recipients"
      titleClass="text-[18px] font-semibold tracking-[-0.01em]"
      description="Choose a name to fill the address. Rename or remove saved names here."
      panelClass="max-w-md"
      dimClass="bg-ink/40"
      closeLabel="Close saved recipients"
      panelRef={panelRef}
      closeRef={closeRef}
    >
      {error === null ? null : (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {error}
        </p>
      )}
      {actionError === null ? null : (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {actionError}
        </p>
      )}
      {loading ? (
        <div className="mt-5 grid gap-2" aria-hidden="true">
          {[0, 1].map((row) => (
            <div key={row} className="flex items-center gap-3 py-2">
              <span className="skeleton size-8 rounded-full" />
              <span className="skeleton h-4 w-32 rounded" />
            </div>
          ))}
        </div>
      ) : null}
      {!loading && items.length === 0 && unsavedRecent.length > 0 ? (
        <p className="mt-5 text-[13px] leading-5 text-muted">
          No saved names yet. Recent recipients are below.
        </p>
      ) : null}
      {empty ? (
        <div className="mt-5 py-4">
          <p className="text-[13px] leading-5 text-muted">
            No saved names yet. After a payment, choose “Save this recipient”.
          </p>
          <button
            type="button"
            onClick={() => (onEnterAddress ?? onClose)()}
            className="mt-3 inline-flex min-h-11 items-center rounded-[10px] bg-accent px-4 text-[13px] font-semibold text-accent-ink transition-colors hover:bg-accent/90"
          >
            Enter an address
          </button>
        </div>
      ) : null}
      {items.length === 0 ? null : (
        <ul className="mt-4 divide-y divide-line">
          {items.map((record) => (
            <li key={record.id} className="py-3">
              {edit?.id === record.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    rename(record)
                  }}
                >
                  <label
                    htmlFor={`recipient-rename-${record.id}`}
                    className="text-[13px] font-medium"
                  >
                    Name for {shortAddress(record.address)}
                  </label>
                  <div className="mt-2 flex gap-2">
                    <input
                      id={`recipient-rename-${record.id}`}
                      value={edit.label}
                      autoFocus
                      maxLength={80}
                      onChange={(event) =>
                        setEdit({ id: record.id, label: event.target.value })
                      }
                      className="min-h-11 min-w-0 flex-1 rounded-[10px] border border-control-line bg-surface px-3 text-[16px] focus:border-focus sm:text-[14px]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className={SMALL_PRIMARY}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEdit(null)
                        setActionError(null)
                      }}
                      className={CANCEL_BUTTON}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onSelect?.(recipientAddress(record.address, record.data))
                    }
                    className={ROW_BUTTON}
                  >
                    <AddressMark
                      address={record.address}
                      size={32}
                      tone="ink"
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[14px] font-medium"
                        title={record.label}
                      >
                        {record.label}
                      </span>
                      <span className="block text-[12px] text-muted">
                        {shortAddress(record.address)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Rename ${record.label}`}
                    className={ICON_BUTTON}
                    onClick={() => {
                      setEdit({ id: record.id, label: record.label })
                      setPendingRemove(null)
                    }}
                  >
                    <Icon name="pencil" size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${record.label}`}
                    onClick={() => setPendingRemove(record)}
                    className="grid size-11 shrink-0 place-items-center rounded-[9px] text-muted hover:bg-danger-soft hover:text-danger"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              )}
              {pendingRemove?.id === record.id ? (
                <div className={DANGER_PANEL}>
                  <p className="text-[13px] leading-5 text-danger">
                    Remove “{record.label}”? The address stays usable if you
                    enter it again.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => remove(record)}
                      className={DANGER_BUTTON}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingRemove(null)}
                      className={KEEP_BUTTON}
                    >
                      Keep
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {unsavedRecent.length === 0 ? null : (
        <div className="mt-5">
          <p className="text-[12px] font-medium tracking-[0.02em] text-muted">
            Recent
          </p>
          <ul className="mt-1 divide-y divide-line">
            {unsavedRecent.map((item) => (
              <li key={item.address}>
                <button
                  type="button"
                  onClick={() => onSelect?.(item.address)}
                  className={RECENT_BUTTON}
                  aria-label={
                    item.label === null
                      ? `Use recent recipient ${item.short}`
                      : `Use ${item.label}`
                  }
                >
                  <span className="grid size-8 place-items-center rounded-full bg-surface-muted text-muted">
                    <Icon name="clock" size={15} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-[14px] font-medium"
                      title={item.label ?? item.short}
                    >
                      {item.label ?? item.short}
                    </span>
                    {item.label === null ? null : (
                      <span className="block text-[12px] text-muted">
                        {item.short}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SendDialog>
  )
}
