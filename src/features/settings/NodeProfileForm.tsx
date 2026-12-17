import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'

import type { NodeProfileProbe } from '../../app/appContext'
import { Button, INPUT_CLASS, InlineNotice } from '../../app/ui'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
import { errorMessage } from './errorMessage'
import { NetworkReviewCard } from './networkBindingUi'
import { networkBindingsEqual } from './profileStore'
import { validateNodeUrl } from './urlValidation'

interface FieldErrors {
  name?: string
  url?: string
  networkLabel?: string
  form?: string
}
type Phase = 'editing' | 'probing' | 'review' | 'probe-failed' | 'saving'

export interface NodeProfileFormInput {
  name: string
  baseUrl: string
  networkLabel: string
  network?: NetworkBinding
}
export interface NodeProfileFormProps {
  initial?: NodeProfile
  submitLabel: string
  probeProfile: (
    input: { baseUrl: string },
    options?: { signal?: AbortSignal },
  ) => Promise<NodeProfileProbe>
  onSubmit: (input: NodeProfileFormInput) => Promise<void>
  onCancel: () => void
}
function ProfileFieldInput({
  id,
  label,
  value,
  onChange,
  inputRef,
  error,
  placeholder,
  help,
  mono,
  type,
  spellCheck,
  disabled,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  error?: string
  placeholder: string
  help?: string
  mono?: boolean
  type?: 'text' | 'url'
  spellCheck?: boolean
  disabled: boolean
}) {
  const describedBy =
    [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ') ||
    undefined
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        type={type ?? 'text'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={mono ? `${INPUT_CLASS} font-mono` : INPUT_CLASS}
        disabled={disabled}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={spellCheck}
      />
      {help === undefined ? null : (
        <p id={`${id}-help`} className="mt-1 text-sm text-muted">
          {help}
        </p>
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

export function NodeProfileForm({
  initial,
  submitLabel,
  probeProfile,
  onSubmit,
  onCancel,
}: NodeProfileFormProps) {
  const baseId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const networkRef = useRef<HTMLInputElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const formErrorRef = useRef<HTMLDivElement>(null)
  const probeFailureRef = useRef<HTMLDivElement>(null)
  const [values, setValues] = useState({
    name: initial?.name ?? '',
    baseUrl: initial?.baseUrl ?? '',
    networkLabel: initial?.networkLabel ?? '',
  })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [phase, setPhase] = useState<Phase>('editing')
  const [probe, setProbe] = useState<NodeProfileProbe | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const busy = phase === 'probing' || phase === 'saving'
  const fieldsDisabled = busy || phase === 'review'
  const allowUnboundSave = initial?.network === undefined
  const boundUrlEdit = initial?.network !== undefined
  const reviewHeadingId = `${baseId}-review-heading`
  const probeWarningHeadingId = `${baseId}-probe-warning-heading`
  useEffect(() => {
    nameRef.current?.focus()
  }, [])
  useEffect(() => {
    if (phase === 'review') reviewHeadingRef.current?.focus()
    else if (phase === 'probe-failed') probeFailureRef.current?.focus()
  }, [phase])
  useEffect(() => {
    if (errors.form !== undefined) formErrorRef.current?.focus()
  }, [errors.form])
  function resetProbeState(): void {
    if (phase !== 'probe-failed') return
    setPhase('editing')
    setProbeError(null)
  }

  function trimmedValues(baseUrl = values.baseUrl): NodeProfileFormInput {
    return {
      name: values.name.trim(),
      baseUrl,
      networkLabel: values.networkLabel.trim(),
    }
  }
  async function saveValues(next: NodeProfileFormInput): Promise<void> {
    setPhase('saving')
    setErrors({})
    try {
      await onSubmit(next)
    } catch (error) {
      setPhase('editing')
      setProbe(null)
      setErrors({
        form: errorMessage(error, 'The node profile could not be saved.'),
      })
    }
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const next: FieldErrors = {}
    if (values.name.trim().length === 0) next.name = 'Enter a profile name.'
    if (values.networkLabel.trim().length === 0)
      next.networkLabel = 'Enter a network label.'
    const validated = validateNodeUrl(values.baseUrl)
    if (!validated.ok) next.url = validated.message
    setErrors(next)
    if (Object.keys(next).length > 0) {
      const focusRef =
        next.name !== undefined
          ? nameRef
          : next.url !== undefined
            ? urlRef
            : networkRef
      focusRef.current?.focus()
      return
    }
    const normalizedUrl = validated.ok ? validated.baseUrl : values.baseUrl
    if (initial !== undefined && normalizedUrl === initial.baseUrl)
      return saveValues(trimmedValues(normalizedUrl))
    setPhase('probing')
    setProbe(null)
    setProbeError(null)
    try {
      const result = await probeProfile({ baseUrl: normalizedUrl })
      if (
        initial?.network !== undefined &&
        !networkBindingsEqual(initial.network, result.binding)
      ) {
        setPhase('editing')
        setErrors({
          form: 'This endpoint is on a different network. Add a new node profile instead.',
        })
        return
      }
      setProbe(result)
      setPhase('review')
    } catch (error) {
      setProbe(null)
      setProbeError(
        errorMessage(
          error,
          'The node did not answer a compatible /info check.',
        ),
      )
      setPhase('probe-failed')
    }
  }
  async function handleSaveUnbound(): Promise<void> {
    const validated = validateNodeUrl(values.baseUrl)
    if (!validated.ok) {
      setPhase('editing')
      setProbeError(null)
      setErrors({ url: validated.message })
      urlRef.current?.focus()
      return
    }
    await saveValues(trimmedValues(validated.baseUrl))
  }

  const showReview =
    (phase === 'review' || phase === 'saving') && probe !== null
  const saving = phase === 'saving'
  const onFieldChange = (field: keyof typeof values) => (value: string) => {
    setValues((current) => ({ ...current, [field]: value }))
    resetProbeState()
  }
  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-busy={busy}
      className="grid gap-4"
    >
      <ProfileFieldInput
        id={`${baseId}-name`}
        label="Profile name"
        value={values.name}
        placeholder="My Helm node"
        inputRef={nameRef}
        error={errors.name}
        disabled={fieldsDisabled}
        onChange={onFieldChange('name')}
      />
      <ProfileFieldInput
        id={`${baseId}-url`}
        label="Node URL"
        value={values.baseUrl}
        placeholder="http://127.0.0.1:3333"
        inputRef={urlRef}
        error={errors.url}
        disabled={fieldsDisabled}
        mono
        type="url"
        spellCheck={false}
        onChange={onFieldChange('baseUrl')}
        help="Full http:// or https:// URL. A base path is allowed. The wallet sends requests only through its same-origin gateway."
      />
      <ProfileFieldInput
        id={`${baseId}-network`}
        label="Network label"
        value={values.networkLabel}
        placeholder="helm-testnet"
        inputRef={networkRef}
        error={errors.networkLabel}
        disabled={fieldsDisabled}
        onChange={onFieldChange('networkLabel')}
        help="This label is user-assigned. The Helm API does not prove chain identity, so it is never treated as verified."
      />
      {phase === 'probe-failed' && probeError !== null ? (
        <div
          ref={probeFailureRef}
          role="group"
          aria-labelledby={probeWarningHeadingId}
          tabIndex={-1}
          className="rounded-[10px]"
        >
          <InlineNotice tone="warning">
            <p id={probeWarningHeadingId} className="font-medium">
              Network not confirmed
            </p>
            <p className="mt-1">
              {probeError}{' '}
              {allowUnboundSave
                ? 'You can fix the URL and check again, or save this profile without a network binding. It stays unbound and payments remain blocked until you confirm the network.'
                : 'This profile keeps its saved URL and network binding. Restore the saved URL or check again once the node is reachable.'}
            </p>
          </InlineNotice>
        </div>
      ) : null}
      {errors.form === undefined ? null : (
        <div ref={formErrorRef} tabIndex={-1} className="rounded-[10px]">
          <InlineNotice tone="danger">{errors.form}</InlineNotice>
        </div>
      )}
      {showReview ? (
        <NetworkReviewCard
          title="Review network"
          titleId={reviewHeadingId}
          headingRef={reviewHeadingRef}
          description={
            boundUrlEdit
              ? 'This endpoint reports the same network as the saved profile. Confirm to save the new URL.'
              : 'Confirm the network this node reports before saving it with the profile.'
          }
          networkName={probe.info.network_name}
          binding={probe.binding}
          syncing={probe.info.syncing}
        >
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={saving}
              onClick={() =>
                void saveValues({
                  ...trimmedValues(probe.baseUrl),
                  network: probe.binding,
                })
              }
            >
              {saving ? 'Saving…' : 'Confirm and save'}
            </Button>
            {allowUnboundSave ? (
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => void handleSaveUnbound()}
              >
                Save without network
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              onClick={onCancel}
              disabled={saving}
            >
              Cancel
            </Button>
          </div>
        </NetworkReviewCard>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {phase === 'probing'
              ? 'Checking node…'
              : saving
                ? 'Saving…'
                : submitLabel}
          </Button>
          {phase === 'probe-failed' && allowUnboundSave ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => void handleSaveUnbound()}
            >
              Save without network
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </Button>
        </div>
      )}
    </form>
  )
}
