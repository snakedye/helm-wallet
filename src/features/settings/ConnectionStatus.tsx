import { useId } from 'react'

import { Badge, InlineNotice } from '../../app/ui'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NodeProfile } from '../../lib/helm/types'
import type { NodeConnectionState } from './connection'
import {
  CONNECTION_STATE_LABEL,
  CONNECTION_STATE_TONE,
  connectionErrorTone,
} from './connectionPresentation'
import { isInsecureNodeUrl } from './urlValidation'
export interface ConnectionStatusProps {
  profile: NodeProfile | null
  state: NodeConnectionState
  info: RevisedNodeInfo | null
  error: string | null
  online: boolean
}
export function ConnectionStatus({
  profile,
  state,
  info,
  error,
  online,
}: ConnectionStatusProps) {
  const baseId = useId()
  if (profile === null)
    return (
      <InlineNotice tone="info">
        Select a node profile to check a connection.
      </InlineNotice>
    )
  const expected = profile.network ?? null
  const reported =
    info === null
      ? null
      : { networkId: info.network_id, genesisHash: info.genesis_hash }
  const mismatchHeadingId = `${baseId}-mismatch`
  const warnings = [
    !online &&
      'The browser reports no network connection. Connection checks are disabled until it reports a connection.',
    isInsecureNodeUrl(profile.baseUrl) &&
      'This profile uses unencrypted HTTP. Use HTTPS for any node that is not on this machine.',
    state === 'syncing' &&
      'The node is syncing. Balances may be stale and payments are blocked until sync finishes.',
    state === 'unbound' &&
      "This profile's network is not confirmed. Confirm the network on the profile before reading balances or sending.",
  ].filter((message): message is string => typeof message === 'string')
  const mismatchRows = [
    ['Expected network ID', expected?.networkId ?? 'Not recorded'],
    ['Expected genesis hash', expected?.genesisHash ?? 'Not recorded'],
    ['Reported network ID', reported?.networkId ?? 'Not reported'],
    ['Reported genesis hash', reported?.genesisHash ?? 'Not reported'],
  ]
  const fallback =
    state === 'unreachable'
      ? 'The Helm node could not be reached.'
      : state === 'incompatible'
        ? 'The Helm node response is incompatible or returned an error.'
        : null
  return (
    <div className="grid gap-3" aria-busy={state === 'checking'}>
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={CONNECTION_STATE_TONE[state]} dot role="status">
          {CONNECTION_STATE_LABEL[state]}
        </Badge>
        <span className="min-w-0 font-mono text-xs break-all text-muted">
          {profile.baseUrl}
        </span>
      </div>
      {warnings.map((warning) => (
        <InlineNotice key={warning} tone="warning">
          {warning}
        </InlineNotice>
      ))}
      {state === 'mismatch' ? (
        <div
          role="group"
          aria-labelledby={mismatchHeadingId}
          className="min-w-0 rounded-[10px] border border-warning/40 bg-warning-soft p-3 text-sm text-warning"
        >
          <p id={mismatchHeadingId} className="font-semibold">
            Expected and reported network
          </p>
          <p className="mt-1 leading-5">
            This node reports a different network than the profile expects.
            Reconnect to the expected network or add a separate profile.
          </p>
          <dl className="mt-3 grid gap-2">
            {mismatchRows.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs font-medium">{label}</dt>
                <dd className="mt-0.5 font-mono text-xs break-all">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {error !== null ? (
        <InlineNotice tone={connectionErrorTone(state)}>{error}</InlineNotice>
      ) : fallback !== null ? (
        <InlineNotice tone={state === 'unreachable' ? 'danger' : 'warning'}>
          {fallback}
        </InlineNotice>
      ) : null}
    </div>
  )
}
