import { useId } from 'react'

import { Icon } from '../../app/icons'
import { Badge, InlineNotice } from '../../app/ui'
import type { NodeConnectionState } from './connection'
import {
  CONNECTION_STATE_LABEL,
  CONNECTION_STATE_TONE,
  connectionErrorTone,
} from './connectionPresentation'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NodeProfile } from '../../lib/helm/types'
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

  if (profile === null) {
    return (
      <InlineNotice tone="info">
        Select a node profile to check a connection.
      </InlineNotice>
    )
  }

  const expected = profile.network ?? null
  const reported =
    info === null
      ? null
      : { networkId: info.network_id, genesisHash: info.genesis_hash }
  const mismatchHeadingId = `${baseId}-mismatch`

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

      {!online ? (
        <InlineNotice tone="warning">
          The browser reports no network connection. Connection checks are
          disabled until it reports a connection.
        </InlineNotice>
      ) : null}

      {isInsecureNodeUrl(profile.baseUrl) ? (
        <InlineNotice tone="warning">
          This profile uses unencrypted HTTP. Use HTTPS for any node that is not
          on this machine.
        </InlineNotice>
      ) : null}

      {state === 'syncing' ? (
        <InlineNotice tone="warning">
          The node is syncing. Balances may be stale and payments are blocked
          until sync finishes.
        </InlineNotice>
      ) : null}

      {state === 'unbound' ? (
        <InlineNotice tone="warning">
          This profile's network is not confirmed. Confirm the network on the
          profile before reading balances or sending.
        </InlineNotice>
      ) : null}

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
            <div className="min-w-0">
              <dt className="text-xs font-medium">Expected network ID</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {expected?.networkId ?? 'Not recorded'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium">Expected genesis hash</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {expected?.genesisHash ?? 'Not recorded'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium">Reported network ID</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {reported?.networkId ?? 'Not reported'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium">Reported genesis hash</dt>
              <dd className="mt-0.5 font-mono text-xs break-all">
                {reported?.genesisHash ?? 'Not reported'}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}

      {error === null ? null : (
        <InlineNotice tone={connectionErrorTone(state)}>{error}</InlineNotice>
      )}

      {state === 'unreachable' && error === null ? (
        <InlineNotice tone="danger">
          The Helm node could not be reached.
        </InlineNotice>
      ) : null}

      {state === 'incompatible' && error === null ? (
        <InlineNotice tone="warning">
          The Helm node response is incompatible or returned an error.
        </InlineNotice>
      ) : null}

      <p className="flex gap-2 text-sm text-muted">
        <Icon name="info" size={13} className="mt-0.5" />
        <span>
          A successful check proves the node answered with a compatible
          <code className="mx-1 rounded bg-surface-muted px-1">/info</code>
          response. The reported network identity is a node assertion; a
          dishonest node can claim the expected values and lie about balances.
        </span>
      </p>
    </div>
  )
}
