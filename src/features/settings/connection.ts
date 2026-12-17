import type { HelmClient } from '../../lib/helm/client'
import { isHelmAbortError, isHelmTransportError } from '../../lib/helm/errors'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
import { connectionState, networkBindingFromInfo } from '../../lib/helm/profile'

export type NodeConnectionState =
  | 'idle'
  | 'checking'
  | 'ready'
  | 'syncing'
  | 'unbound'
  | 'mismatch'
  | 'unreachable'
  | 'incompatible'

export interface NodeConnectionResult {
  state: Exclude<NodeConnectionState, 'idle' | 'checking'>
  info: RevisedNodeInfo | null
  syncing: boolean
  expectedBinding: NetworkBinding | null
  reportedBinding: NetworkBinding | null
  error: string | null
}
type InfoClient = Pick<HelmClient, 'getInfo'>

/**
 * `/info` is the single authority for reachability, sync, and reported
 * profile/network identity. The reported identity is compared with the
 * profile's accepted binding; the node assertion is not cryptographic proof.
 */
export async function checkNodeConnection(
  client: InfoClient,
  profile: NodeProfile,
  options: { signal?: AbortSignal } = {},
): Promise<NodeConnectionResult> {
  const expectedBinding = profile.network ?? null
  try {
    const info = await client.getInfo(
      options.signal === undefined ? {} : { signal: options.signal },
    )
    return {
      state: connectionState(profile.network, info),
      info,
      syncing: info.syncing,
      expectedBinding,
      reportedBinding: networkBindingFromInfo(info),
      error: null,
    }
  } catch (error) {
    const unreachable = isHelmTransportError(error) || isHelmAbortError(error)
    return {
      state: unreachable ? 'unreachable' : 'incompatible',
      info: null,
      syncing: false,
      expectedBinding,
      reportedBinding: null,
      error: unreachable
        ? 'The Helm node could not be reached.'
        : 'The Helm node response is incompatible or returned an error.',
    }
  }
}
