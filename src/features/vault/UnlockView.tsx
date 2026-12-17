import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Icon } from '../../app/icons'
import { Button } from '../../app/ui'
import { ErrorNotice, Form, RevealField } from './fields'
import { STORAGE_NOT_READY, useVaultAction } from './useVaultAction'
export function UnlockView({
  onUnlocked,
  onForgotPassword,
}: {
  onUnlocked: () => void
  onForgotPassword: () => void
}) {
  const baseId = useId()
  const { error, busy, run } = useVaultAction()
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(
      (services) => (services === null ? STORAGE_NOT_READY : null),
      (services) => services.vault.unlock(password),
      () => {
        setPassword('')
        onUnlocked()
      },
    )
  }
  return (
    <Form onSubmit={handleSubmit}>
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-[11px] border border-line bg-surface-muted text-accent">
          <Icon name="lock" size={19} />
        </span>
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.02em]">
            Unlock your wallet
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            Enter the password that encrypts this browser&apos;s vault.
          </p>
        </div>
      </div>
      <p className="text-sm text-muted">
        The password is never sent to a node. It is used locally to decrypt your
        keys for this session only.
      </p>
      <RevealField
        id={`${baseId}-password`}
        label="Vault password"
        value={password}
        onChange={setPassword}
        autoComplete="current-password"
        show={showPassword}
        onToggle={() => setShowPassword((v) => !v)}
        revealLabel="password"
        iconOnly
        autoFocus
      />
      <ErrorNotice error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || password.length === 0}>
          <Icon name="lock" size={15} />
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
        <Button type="button" variant="ghost" onClick={onForgotPassword}>
          Forgot password?
        </Button>
      </div>
    </Form>
  )
}
