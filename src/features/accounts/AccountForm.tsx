import { useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Button, INPUT_CLASS, InlineNotice } from '../../app/ui'
const RAW_SECRET = /^(?:0x)?[0-9a-f]{64}$/iu
export interface AccountFormInput {
  name: string
  secretKeyHex?: string
}
interface FieldErrors {
  name?: string
  secret?: string
  form?: string
}
function FieldError({ id, error }: { id: string; error?: string }) {
  return error === undefined ? null : (
    <p id={id} className="mt-1 text-sm text-danger">
      {error}
    </p>
  )
}
export function AccountForm({
  mode,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  mode: 'create' | 'import'
  submitLabel: string
  onSubmit: (input: AccountFormInput) => Promise<void>
  onCancel: () => void
}) {
  const baseId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const secretRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [busy, setBusy] = useState(false)
  const clearError = (field: keyof FieldErrors) =>
    setErrors((previous) => ({ ...previous, [field]: undefined }))
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: FieldErrors = {}
    if (name.trim().length === 0) next.name = 'Enter an account name.'
    let normalizedSecret: string | undefined
    if (mode === 'import') {
      normalizedSecret = secret.trim().replace(/^0x/iu, '').toLowerCase()
      if (!RAW_SECRET.test(normalizedSecret))
        next.secret =
          'Enter exactly 32 bytes of hexadecimal secret key material.'
    }
    setErrors(next)
    if (next.name !== undefined) {
      nameRef.current?.focus()
      return
    }
    if (next.secret !== undefined) {
      secretRef.current?.focus()
      return
    }
    setBusy(true)
    try {
      await onSubmit({ name: name.trim(), secretKeyHex: normalizedSecret })
    } catch (caught) {
      setErrors({
        form:
          caught instanceof Error
            ? caught.message
            : 'The account could not be saved.',
      })
    } finally {
      setBusy(false)
    }
  }
  const nameErrorId = `${baseId}-name-error`
  const secretErrorId = `${baseId}-secret-error`
  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-4">
      {mode === 'import' && (
        <InlineNotice tone="warning">
          A raw secret is unencrypted key material. It is imported locally and
          encrypted with your vault password, but anyone who sees it can take
          the funds.
        </InlineNotice>
      )}
      <div>
        <label htmlFor={`${baseId}-name`} className="text-sm font-medium">
          Account name
        </label>
        <input
          id={`${baseId}-name`}
          ref={nameRef}
          value={name}
          className={INPUT_CLASS}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value)
            clearError('name')
          }}
          placeholder={mode === 'create' ? 'Savings' : 'Imported account'}
          aria-invalid={errors.name !== undefined}
          aria-describedby={errors.name === undefined ? undefined : nameErrorId}
        />
        <FieldError id={nameErrorId} error={errors.name} />
      </div>
      {mode === 'import' && (
        <div>
          <label htmlFor={`${baseId}-secret`} className="text-sm font-medium">
            Raw secret key
          </label>
          <div className="flex gap-2">
            <input
              id={`${baseId}-secret`}
              ref={secretRef}
              type={showSecret ? 'text' : 'password'}
              value={secret}
              onChange={(event) => {
                setSecret(event.target.value)
                clearError('secret')
              }}
              className={`${INPUT_CLASS} font-mono`}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={errors.secret !== undefined}
              aria-describedby={`${baseId}-secret-help${errors.secret === undefined ? '' : ` ${secretErrorId}`}`}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-1"
              onClick={() => setShowSecret((value) => !value)}
              aria-label={showSecret ? 'Hide secret' : 'Show secret'}
            >
              {showSecret ? 'Hide' : 'Show'}
            </Button>
          </div>
          <p id={`${baseId}-secret-help`} className="mt-1 text-sm text-muted">
            Exactly 32 bytes, encoded as 64 hexadecimal characters.
          </p>
          <FieldError id={secretErrorId} error={errors.secret} />
        </div>
      )}
      {errors.form !== undefined && (
        <InlineNotice tone="danger">{errors.form}</InlineNotice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
