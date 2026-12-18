import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useApp } from '../../app/appContext'
import { Button, INPUT_CLASS, InlineNotice } from '../../app/ui'
import type { AccountRecord } from '../../lib/storage/db'
import { vaultErrorMessage } from '../vault/vaultErrorMessage'
import { DialogShell } from '../vault/dialogs'
export function RevealSecretDialog({
  account,
  open,
  onClose,
}: {
  account: AccountRecord | null
  open: boolean
  onClose: () => void
}) {
  const { services } = useApp()
  const baseId = useId()
  const passwordRef = useRef<HTMLInputElement>(null)
  const hideRef = useRef<HTMLButtonElement>(null)
  const [password, setPassword] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const errorId = `${baseId}-error`
  useEffect(() => {
    if (!open) setPassword('')
    setSecret(null)
    setError(null)
  }, [account?.id, open])
  useEffect(() => {
    if (secret !== null) hideRef.current?.focus()
  }, [secret])
  function close() {
    setPassword('')
    setSecret(null)
    setError(null)
    onClose()
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (services === null || account === null) {
      setError('The encrypted wallet storage is not ready yet.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const value = await services.vault.revealSecret(account.id, password)
      setSecret(value)
      setPassword('')
    } catch (caught) {
      setError(vaultErrorMessage(caught))
      passwordRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }
  return (
    <DialogShell
      open={open && account !== null}
      title="Show private key"
      onClose={close}
      description="Anyone with this key can spend the account's funds. Show it only on a trusted device and never paste it into a website."
    >
      {secret === null ? (
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <div>
            <label
              htmlFor={`${baseId}-password`}
              className="text-sm font-medium"
            >
              Vault password
            </label>
            <input
              id={`${baseId}-password`}
              ref={passwordRef}
              type="password"
              value={password}
              className={INPUT_CLASS}
              onChange={(event) => {
                setPassword(event.target.value)
                setError(null)
              }}
              autoComplete="current-password"
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : errorId}
            />
          </div>
          {error !== null && (
            <div id={errorId}>
              <InlineNotice tone="danger">{error}</InlineNotice>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" disabled={busy}>
              {busy ? 'Checking password…' : 'Show private key'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid gap-4">
          <InlineNotice tone="warning">
            This is unencrypted key material. Close this dialog when you are
            finished.
          </InlineNotice>
          <code
            data-testid="revealed-secret"
            className="break-all rounded-[10px] border border-danger/40 bg-danger-soft p-3 font-mono text-xs"
          >
            {secret}
          </code>
          <Button
            ref={hideRef}
            type="button"
            variant="secondary"
            onClick={close}
          >
            Hide private key
          </Button>
        </div>
      )}
    </DialogShell>
  )
}
