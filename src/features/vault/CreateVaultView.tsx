import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '../../app/ui'
import { MIN_VAULT_PASSWORD_LENGTH } from '../../lib/vault/crypto'
import { clearAccountSecret, newAccountRecord } from '../../lib/vault/accounts'
import type { AccountRecord } from '../../lib/storage/db'
import { ErrorNotice, Form, InputField, RevealField } from './fields'
import { PASSWORD_TOO_SHORT, useVaultAction } from './useVaultAction'
export function CreateVaultView({
  onCreated,
}: {
  onCreated: (account: AccountRecord) => void
}) {
  const baseId = useId()
  const { error, busy, run } = useVaultAction()
  const [name, setName] = useState('Account 1')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(
      () =>
        name.trim().length === 0
          ? 'Enter an account name.'
          : password.length < MIN_VAULT_PASSWORD_LENGTH
            ? PASSWORD_TOO_SHORT
            : password !== confirmation
              ? 'The password confirmation does not match.'
              : null,
      async (services) => {
        let record: Awaited<ReturnType<typeof newAccountRecord>> | null = null
        try {
          record = await newAccountRecord(name)
          await services.vault.create({ password, account: record })
          return {
            id: record.id,
            name: record.name,
            publicKeyHex: record.publicKeyHex,
            address: record.address,
            createdAt: record.createdAt,
          } satisfies AccountRecord
        } finally {
          if (record !== null) clearAccountSecret(record)
        }
      },
      (created) => {
        setPassword('')
        setConfirmation('')
        onCreated(created)
      },
    )
  }
  return (
    <Form onSubmit={handleSubmit}>
      <h2 className="text-xl font-semibold">Create a new wallet</h2>
      <p className="text-sm text-muted">
        A new independent account is generated in this browser. The password
        encrypts it locally and cannot be recovered.
      </p>
      <InputField
        id={`${baseId}-name`}
        label="First account name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="off"
      />
      <RevealField
        id={`${baseId}-password`}
        label="Vault password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        show={showPassword}
        onToggle={() => setShowPassword((v) => !v)}
        revealLabel="password"
        minLength={MIN_VAULT_PASSWORD_LENGTH}
        aria-describedby={`${baseId}-password-help`}
        helpId={`${baseId}-password-help`}
        help={`At least ${MIN_VAULT_PASSWORD_LENGTH} characters. There is no password recovery.`}
      />
      <InputField
        id={`${baseId}-confirmation`}
        label="Confirm password"
        type={showPassword ? 'text' : 'password'}
        value={confirmation}
        onChange={(event) => setConfirmation(event.target.value)}
        autoComplete="new-password"
      />
      <ErrorNotice error={error} />
      <Button type="submit" disabled={busy}>
        {busy ? 'Creating encrypted vault…' : 'Create wallet'}
      </Button>
      <p className="text-sm text-muted">
        The vault is encrypted with PBKDF2-SHA-256 and AES-256-GCM. The node
        never receives the password or private key.
      </p>
    </Form>
  )
}
