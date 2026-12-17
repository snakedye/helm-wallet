import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import type { NodeProfileProbe } from '../../app/appContext'
import { Button, INPUT_CLASS, InlineNotice } from '../../app/ui'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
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

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : fallback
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
  const [name, setName] = useState(initial?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '')
  const [networkLabel, setNetworkLabel] = useState(
    initial?.networkLabel ?? '',
  )
  const [errors, setErrors] = useState<FieldErrors>({})
  const [phase, setPhase] = useState<Phase>('editing')
  const [probe, setProbe] = useState<NodeProfileProbe | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const busy = phase === 'probing' || phase === 'saving'
  const fieldsDisabled = busy || phase === 'review'
  const allowUnboundSave = initial?.network === undefined
  const reviewHeadingId = `${baseId}-review-heading`
  const probeWarningHeadingId = `${baseId}-probe-warning-heading`
  const boundUrlEdit = initial?.network !== undefined

  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  useEffect(() => {
    if (phase === 'review') {
      reviewHeadingRef.current?.focus()
    } else if (phase === 'probe-failed') {
      probeFailureRef.current?.focus()
    }
  }, [phase])

  useEffect(() => {
    if (errors.form !== undefined) {
      formErrorRef.current?.focus()
    }
  }, [errors.form])

  function resetProbeState(): void {
    if (phase === 'probe-failed') {
      setPhase('editing')
      setProbeError(null)
    }
  }

  async function saveValues(values: NodeProfileFormInput): Promise<void> {
    setPhase('saving')
    setErrors({})
    try {
      await onSubmit(values)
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
    if (busy) {
      return
    }
    const next: FieldErrors = {}
    if (name.trim().length === 0) {
      next.name = 'Enter a profile name.'
    }
    if (networkLabel.trim().length === 0) {
      next.networkLabel = 'Enter a network label.'
    }
    const validated = validateNodeUrl(baseUrl)
    if (!validated.ok) {
      next.url = validated.message
    }
    setErrors(next)
    if (Object.keys(next).length > 0) {
      if (next.name !== undefined) {
        nameRef.current?.focus()
      } else if (next.url !== undefined) {
        urlRef.current?.focus()
      } else if (next.networkLabel !== undefined) {
        networkRef.current?.focus()
      }
      return
    }
    const normalizedUrl = validated.ok ? validated.baseUrl : baseUrl
    const values: NodeProfileFormInput = {
      name: name.trim(),
      baseUrl: normalizedUrl,
      networkLabel: networkLabel.trim(),
    }

    if (initial !== undefined && normalizedUrl === initial.baseUrl) {
      await saveValues(values)
      return
    }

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
        setProbe(null)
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

  async function handleConfirm(): Promise<void> {
    if (probe === null || phase !== 'review') {
      return
    }
    const values: NodeProfileFormInput = {
      name: name.trim(),
      baseUrl: probe.baseUrl,
      networkLabel: networkLabel.trim(),
      network: probe.binding,
    }
    setPhase('saving')
    setErrors({})
    try {
      await onSubmit(values)
    } catch (error) {
      setPhase('editing')
      setProbe(null)
      setErrors({
        form: errorMessage(error, 'The node profile could not be saved.'),
      })
    }
  }

  async function handleSaveUnbound(): Promise<void> {
    const validated = validateNodeUrl(baseUrl)
    if (!validated.ok) {
      setPhase('editing')
      setProbeError(null)
      setErrors({ url: validated.message })
      urlRef.current?.focus()
      return
    }
    await saveValues({
      name: name.trim(),
      baseUrl: validated.baseUrl,
      networkLabel: networkLabel.trim(),
    })
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-busy={busy}
      className="grid gap-4"
    >
      <div>
        <label htmlFor={`${baseId}-name`} className="text-sm font-medium">
          Profile name
        </label>
        <input
          id={`${baseId}-name`}
          ref={nameRef}
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            resetProbeState()
          }}
          className={INPUT_CLASS}
          disabled={fieldsDisabled}
          aria-invalid={errors.name !== undefined}
          aria-describedby={
            errors.name === undefined ? undefined : `${baseId}-name-error`
          }
          placeholder="My Helm node"
          autoComplete="off"
        />
        {errors.name === undefined ? null : (
          <p id={`${baseId}-name-error`} className="mt-1 text-sm text-danger">
            {errors.name}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${baseId}-url`} className="text-sm font-medium">
          Node URL
        </label>
        <input
          id={`${baseId}-url`}
          ref={urlRef}
          type="url"
          value={baseUrl}
          onChange={(event) => {
            setBaseUrl(event.target.value)
            resetProbeState()
          }}
          className={`${INPUT_CLASS} font-mono`}
          disabled={fieldsDisabled}
          aria-invalid={errors.url !== undefined}
          aria-describedby={`${baseId}-url-help${errors.url === undefined ? '' : ` ${baseId}-url-error`}`}
          placeholder="http://127.0.0.1:3333"
          autoComplete="off"
          spellCheck={false}
        />
        <p id={`${baseId}-url-help`} className="mt-1 text-sm text-muted">
          Full http:// or https:// URL. A base path is allowed. The wallet sends
          requests only through its same-origin gateway.
        </p>
        {errors.url === undefined ? null : (
          <p id={`${baseId}-url-error`} className="mt-1 text-sm text-danger">
            {errors.url}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${baseId}-network`} className="text-sm font-medium">
          Network label
        </label>
        <input
          id={`${baseId}-network`}
          ref={networkRef}
          value={networkLabel}
          onChange={(event) => {
            setNetworkLabel(event.target.value)
            resetProbeState()
          }}
          className={INPUT_CLASS}
          disabled={fieldsDisabled}
          aria-invalid={errors.networkLabel !== undefined}
          aria-describedby={`${baseId}-network-help${errors.networkLabel === undefined ? '' : ` ${baseId}-network-error`}`}
          placeholder="helm-testnet"
          autoComplete="off"
        />
        <p id={`${baseId}-network-help`} className="mt-1 text-sm text-muted">
          This label is user-assigned. The Helm API does not prove chain
          identity, so it is never treated as verified.
        </p>
        {errors.networkLabel === undefined ? null : (
          <p id={`${baseId}-network-error`} className="mt-1 text-sm text-danger">
            {errors.networkLabel}
          </p>
        )}
      </div>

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

      {(phase === 'review' || phase === 'saving') && probe !== null ? (
        <div
          role="group"
          aria-labelledby={reviewHeadingId}
          className="min-w-0 rounded-[10px] border border-line bg-surface p-4"
        >
          <h4
            id={reviewHeadingId}
            ref={reviewHeadingRef}
            tabIndex={-1}
            className="text-sm font-semibold"
          >
            Review network
          </h4>
          <p className="mt-1 text-sm leading-5 text-muted">
            {boundUrlEdit
              ? 'This endpoint reports the same network as the saved profile. Confirm to save the new URL.'
              : 'Confirm the network this node reports before saving it with the profile.'}
          </p>
          {probe.info.syncing ? (
            <p className="mt-2 text-sm leading-5 text-warning">
              The node reports it is syncing. Network identity can be confirmed,
              but balances and payments stay blocked until sync finishes.
            </p>
          ) : null}
          <dl className="mt-3 grid gap-2 text-sm">
            <div className="min-w-0">
              <dt className="text-xs text-muted">Gossip namespace</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {probe.info.network_name || 'Not configured'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted">Network ID</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {probe.binding.networkId}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted">Genesis hash</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {probe.binding.genesisHash}
              </dd>
            </div>
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => {
                void handleConfirm()
              }}
              disabled={phase === 'saving'}
            >
              {phase === 'saving' ? 'Saving…' : 'Confirm and save'}
            </Button>
            {allowUnboundSave ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  void handleSaveUnbound()
                }}
                disabled={phase === 'saving'}
              >
                Save without network
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              onClick={onCancel}
              disabled={phase === 'saving'}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {phase === 'probing'
              ? 'Checking node…'
              : phase === 'saving'
                ? 'Saving…'
                : submitLabel}
          </Button>
          {phase === 'probe-failed' && allowUnboundSave ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void handleSaveUnbound()
              }}
              disabled={busy}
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
