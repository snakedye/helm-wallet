import { useId, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocus } from '../../app/useDialogFocus'
import type { WalletServices } from '../../app/appContext'
import { Button } from '../../app/ui'
import { ErrorNotice, Form, InputField } from './fields'
import { useVaultAction } from './useVaultAction'
export function DialogShell({
  open,
  title,
  description,
  onClose,
  children,
}: {
  open: boolean
  title: string
  description?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const descriptionId = useId()
  const panelRef = useDialogFocus(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-end bg-black/50 p-0 sm:place-items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[18px] border border-line bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-lift sm:max-h-[calc(100dvh-2rem)] sm:rounded-[14px] sm:p-6 sm:pb-6"
      >
        <h2 id={titleId} className="text-xl font-semibold">
          {title}
        </h2>
        {description === undefined ? null : (
          <p id={descriptionId} className="mt-2 text-sm text-muted">
            {description}
          </p>
        )}
        <div className="mt-4">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  word,
  actionLabel,
  busyLabel,
  withPassword = false,
  onConfirm,
  onReset,
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  word: string
  actionLabel: string
  busyLabel: string
  withPassword?: boolean
  onReset?: () => void
  onConfirm: (
    services: WalletServices,
    values: { password: string; confirmation: string },
  ) => Promise<void>
}) {
  const baseId = useId()
  const { error, busy, run } = useVaultAction()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(
      () => null,
      (services) => onConfirm(services, { password, confirmation }),
      () => {
        setPassword('')
        setConfirmation('')
        onReset?.()
        onClose()
      },
    )
  }
  return (
    <DialogShell
      open={open}
      title={title}
      description={description}
      onClose={onClose}
    >
      <Form onSubmit={handleSubmit}>
        {withPassword ? (
          <InputField
            id={`${baseId}-password`}
            label="Vault password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        ) : null}
        <InputField
          id={`${baseId}-confirmation`}
          label={`Type ${word} to confirm`}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
        />
        <ErrorNotice error={error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant="danger"
            disabled={busy || confirmation !== word}
          >
            {busy ? busyLabel : actionLabel}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </Button>
        </div>
      </Form>
    </DialogShell>
  )
}
export function DeleteVaultDialog({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="Delete this vault"
      description="Delete removes the encrypted vault, account metadata, activity, and cached balance data from this browser. Without the backup file and its password, the keys are unrecoverable."
      word="DELETE"
      actionLabel="Delete vault"
      busyLabel="Deleting…"
      withPassword
      onConfirm={(services, { password, confirmation }) =>
        services.vault.deleteVault({ password, confirmation })
      }
    />
  )
}
export function ResetDialog({
  open,
  onClose,
  onReset,
}: {
  open: boolean
  onClose: () => void
  onReset?: () => void
}) {
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="Reset local wallet"
      description="Reset removes the encrypted vault and cached state without needing the password. It cannot recover keys without the backup file and its password."
      word="RESET"
      actionLabel="Reset local wallet"
      busyLabel="Resetting…"
      onReset={onReset}
      onConfirm={(services, { confirmation }) =>
        services.vault.resetVault({ confirmation })
      }
    />
  )
}
