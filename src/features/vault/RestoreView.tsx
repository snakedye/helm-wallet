import { useId, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Button, InlineNotice } from '../../app/ui'
import { MIN_VAULT_PASSWORD_LENGTH } from '../../lib/vault/crypto'
import {
  ErrorNotice,
  Field,
  Form,
  InputField,
  RevealField,
  TextInput,
} from './fields'
import {
  PASSWORD_TOO_SHORT,
  STORAGE_NOT_READY,
  useVaultAction,
} from './useVaultAction'
const MAX_BACKUP_BYTES = 2_000_000
const RAW_SECRET = /^(?:0x)?[0-9a-f]{64}$/iu
export type RestoreMode = 'backup' | 'secret'
export function RestoreView({
  mode,
  onRestored,
}: {
  mode: RestoreMode
  onRestored: (message: string) => void
}) {
  const baseId = useId()
  const { error, setError, busy, run } = useVaultAction()
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [name, setName] = useState('Restored account')
  const [secretKeyHex, setSecretKeyHex] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0] ?? null
    setError(null)
    if (next !== null && next.size > MAX_BACKUP_BYTES) {
      setFile(null)
      setError('The selected backup is larger than the supported vault size.')
      return
    }
    setFile(next)
  }
  function handleBackupRestore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(
      (services) =>
        services === null
          ? STORAGE_NOT_READY
          : file === null
            ? 'Choose an encrypted vault backup file.'
            : null,
      async (services) => {
        const accounts = await services.vault.restoreBackup({
          serialized: await file!.text(),
          password,
        })
        return `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'} restored.`
      },
      (message) => {
        setPassword('')
        onRestored(message)
      },
    )
  }
  function handleSecretRestore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const normalized = secretKeyHex.trim().replace(/^0x/iu, '').toLowerCase()
    void run(
      (services) =>
        services === null
          ? STORAGE_NOT_READY
          : name.trim().length === 0
            ? 'Enter an account name.'
            : !RAW_SECRET.test(normalized)
              ? 'Enter exactly 32 bytes of hexadecimal secret key material.'
              : password.length < MIN_VAULT_PASSWORD_LENGTH
                ? PASSWORD_TOO_SHORT
                : password !== confirmation
                  ? 'The password confirmation does not match.'
                  : null,
      async (services) => {
        await services.vault.importRawSecret({
          name,
          password,
          secretKeyHex: normalized,
        })
        return 'Raw-secret account restored.'
      },
      (message) => {
        setSecretKeyHex('')
        setPassword('')
        setConfirmation('')
        onRestored(message)
      },
    )
  }
  if (mode === 'backup') {
    return (
      <Form onSubmit={handleBackupRestore}>
        <h2 className="text-xl font-semibold">Restore an encrypted backup</h2>
        <p className="text-sm text-muted">
          Restore is allowed only when this browser has no wallet. The encrypted
          backup requires both the file and its password. There is no separate
          recovery key; a forgotten password cannot be recovered from the backup
          alone. Every derived address is validated before storage.
        </p>
        <Field id={`${baseId}-file`} label="Backup file">
          <TextInput
            id={`${baseId}-file`}
            type="file"
            accept=".json,.helm-wallet.json,application/json"
            onChange={handleFileChange}
            className="py-2"
          />
          <p className="mt-1 text-sm text-muted">
            Expected: a <code>.helm-wallet.json</code> file exported from this
            wallet.
          </p>
        </Field>
        <InputField
          id={`${baseId}-password`}
          label="Backup password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
        />
        <ErrorNotice error={error} />
        <Button type="submit" disabled={busy || file === null}>
          {busy ? 'Restoring…' : 'Restore wallet'}
        </Button>
      </Form>
    )
  }
  return (
    <Form onSubmit={handleSecretRestore}>
      <h2 className="text-xl font-semibold">Restore from a raw secret</h2>
      <InlineNotice tone="warning">
        A raw secret is unencrypted key material. Anyone who sees it can take
        the funds. Use this only when you have no encrypted backup.
      </InlineNotice>
      <InputField
        id={`${baseId}-name`}
        label="Account name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="off"
      />
      <RevealField
        id={`${baseId}-secret`}
        label="Raw secret key"
        value={secretKeyHex}
        onChange={setSecretKeyHex}
        autoComplete="off"
        show={showSecret}
        onToggle={() => setShowSecret((v) => !v)}
        revealLabel="secret"
        className="font-mono"
        spellCheck={false}
        aria-describedby={`${baseId}-secret-help`}
        helpId={`${baseId}-secret-help`}
        help="Exactly 32 bytes, encoded as 64 hexadecimal characters."
      />
      <InputField
        id={`${baseId}-password`}
        label="New vault password"
        type="password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        autoComplete="new-password"
        minLength={MIN_VAULT_PASSWORD_LENGTH}
      />
      <InputField
        id={`${baseId}-confirmation`}
        label="Confirm password"
        type="password"
        value={confirmation}
        onChange={(event) => setConfirmation(event.target.value)}
        autoComplete="new-password"
      />
      <ErrorNotice error={error} />
      <Button type="submit" disabled={busy}>
        {busy ? 'Restoring…' : 'Restore raw secret'}
      </Button>
    </Form>
  )
}
