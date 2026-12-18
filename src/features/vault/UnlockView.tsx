import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Icon } from '../../app/icons'
import { Button } from '../../app/ui'
import { ErrorNotice, Form, RevealField } from './fields'
import { STORAGE_NOT_READY, useVaultAction } from './useVaultAction'
export function UnlockView({
  lockMessage,
  onUnlocked,
  onForgotPassword,
}: {
  lockMessage?: string | undefined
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
      <div>
        <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.025em]">
          <Icon name="lock" size={21} className="shrink-0 text-accent" />
          Unlock your wallet
        </h2>
        {lockMessage && <p className="mt-2 text-sm text-muted">{lockMessage}</p>}
      </div>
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
      <div className="grid gap-1">
        <Button type="submit" disabled={busy || password.length === 0}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
        <Button type="button" variant="ghost" onClick={onForgotPassword}>
          Forgot password?
        </Button>
      </div>
    </Form>
  )
}
