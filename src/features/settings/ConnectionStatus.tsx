import { Icon } from '../../app/icons'
import { Badge, InlineNotice } from '../../app/ui'
import type { NodeConnectionState } from './connection'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NodeProfile } from '../../lib/helm/types'
import { isInsecureNodeUrl } from './urlValidation'

const STATE_TONE: Record<
  NodeConnectionState,
  'neutral' | 'success' | 'warning' | 'danger'
> = {
  idle: 'neutral',
  checking: 'neutral',
  ready: 'success',
  syncing: 'neutral',
  unbound: 'warning',
  mismatch: 'warning',
  quarantined: 'warning',
  unreachable: 'danger',
  incompatible: 'warning',
}

const STATE_LABEL: Record<NodeConnectionState, string> = {
  idle: 'Not checked',
  checking: 'Checking…',
  ready: 'Ready',
  syncing: 'Syncing',
  unbound: 'Network not confirmed',
  mismatch: 'Network mismatch',
  quarantined: 'Reindex required',
  unreachable: 'Unreachable',
  incompatible: 'Incompatible',
}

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
  if (profile === null) {
    return (
      <InlineNotice tone="info">
        Select a node profile to check a connection.
      </InlineNotice>
    )
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={STATE_TONE[state]} dot>
          {STATE_LABEL[state]}
        </Badge>
        <span className="font-mono text-xs break-all text-muted">
          {profile.baseUrl}
        </span>
      </div>

      {!online ? (
        <InlineNotice tone="warning">
          The browser reports no network connection. Connection checks are disabled until it reports a connection.
        </InlineNotice>
      ) : null}

      {isInsecureNodeUrl(profile.baseUrl) ? (
        <InlineNotice tone="warning">
          This profile uses unencrypted HTTP. Use HTTPS for any node that is not
          on this machine.
        </InlineNotice>
      ) : null}

      {error === null ? null : (
        <InlineNotice tone={state === 'ready' ? 'info' : 'danger'}>
          {error}
        </InlineNotice>
      )}

      {info === null ? null : (
        <dl
          aria-busy={state === 'checking'}
          className="grid gap-x-4 gap-y-2 rounded-[10px] border border-line bg-surface-muted/40 p-3 text-sm sm:grid-cols-2"
        >
          <dt className="text-muted">Tip height</dt>
          <dd className="font-medium tabular">{info.tip_height.toString()}</dd>
          <dt className="text-muted">Historical available supply</dt>
          <dd className="font-medium tabular">
            {info.historical_available_supply.toString()}
          </dd>
          <dt className="text-muted">Peers</dt>
          <dd className="font-medium tabular">{info.peers.length}</dd>
          <dt className="text-muted">Node public key</dt>
          <dd className="font-mono text-xs break-all">{info.public_key}</dd>
          <dt className="text-muted">Tip hash</dt>
          <dd className="font-mono text-xs break-all">{info.tip_hash}</dd>
        </dl>
      )}

      <p className="flex gap-2 text-sm text-muted">
        <Icon name="info" size={13} className="mt-0.5" />
        <span>
          A successful check proves the node answered with a compatible
          <code className="mx-1 rounded bg-surface-muted px-1">/info</code>
          response. It does not prove synchronization, chain identity, or honest
          balances.
        </span>
      </p>
    </div>
  )
}
