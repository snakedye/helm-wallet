import type { HelmClient } from '../../lib/helm/client'
import {
  isHelmAbortError,
  isHelmTransportError,
} from '../../lib/helm/errors'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
import {
  networkBindingFromInfo,
  networkBindingsEqual,
} from './profileStore'

export type NodeConnectionState =
  | 'idle'
  | 'checking'
  | 'ready'
  | 'syncing'
  | 'unbound'
  | 'mismatch'
  | 'unreachable'
  | 'incompatible'
  /** @deprecated Legacy UI compatibility until AW-007/AW-008 remove quarantine. */
  | 'quarantined'

export interface NodeConnectionResult {
  state: Exclude<NodeConnectionState, 'idle' | 'checking'>
  info: RevisedNodeInfo | null
  syncing: boolean
  expectedBinding: NetworkBinding | null
  reportedBinding: NetworkBinding | null
  error: string | null
}

type InfoClient = Pick<HelmClient, 'getNodeInfo'>

function failureState(error: unknown): 'unreachable' | 'incompatible' {
  return isHelmTransportError(error) || isHelmAbortError(error)
    ? 'unreachable'
    : 'incompatible'
}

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
  const requestOptions =
    options.signal === undefined ? {} : { signal: options.signal }
  const expectedBinding = profile.network ?? null

  try {
    const info = await client.getNodeInfo(requestOptions)
    const reportedBinding = networkBindingFromInfo(info)
    const state = (() => {
      if (expectedBinding === null) {
        return 'unbound' as const
      }
      if (!networkBindingsEqual(expectedBinding, reportedBinding)) {
        return 'mismatch' as const
      }
      if (info.syncing) {
        return 'syncing' as const
      }
      return 'ready' as const
    })()
    return {
      state,
      info,
      syncing: info.syncing,
      expectedBinding,
      reportedBinding,
      error: null,
    }
  } catch (error) {
    const state = failureState(error)
    return {
      state,
      info: null,
      syncing: false,
      expectedBinding,
      reportedBinding: null,
      error:
        state === 'unreachable'
          ? 'The Helm node could not be reached.'
          : 'The Helm node response is incompatible or returned an error.',
    }
  }
}
