import {
  canonicalNetworkId,
  resolveBoundProfileForNetwork,
} from '../../lib/helm/profile'
import type {
  BoundNodeProfile,
  NodeProfile,
} from '../../lib/helm/types'

import type {
  ActivityRecord,
  ActivityStatus,
} from '../../lib/storage/db'

export { canonicalNetworkId } from '../../lib/helm/profile'

export const LEGACY_NETWORK_LABEL = 'Legacy network'

export const STATUS_TEXT: Record<ActivityStatus, string> = {
  submitting: 'Pending',
  submitted: 'Pending',
  confirmed: 'Confirmed',
  orphaned: 'Orphaned',
  submission_unknown: 'Outcome unknown',
  rejected: 'Rejected',
}

export const STATUS_CLASS: Record<ActivityStatus, string> = {
  submitting: 'text-warning',
  submitted: 'text-warning',
  confirmed: 'text-muted',
  orphaned: 'text-warning',
  submission_unknown: 'text-warning',
  rejected: 'text-danger',
}

export function isPending(status: ActivityStatus): boolean {
  return status === 'submitting' || status === 'submitted'
}

/** True when a local record has no valid network provenance. */
export function isLegacyActivityRecord(
  record: Pick<ActivityRecord, 'networkId'>,
): boolean {
  return canonicalNetworkId(record.networkId) === undefined
}

/**
 * Resolves the saved bound profile that originated a revised activity item.
 * Missing, unbound, or rebound profiles never match.
 */
export function resolveOriginatingBoundProfile(
  profileId: string | null | undefined,
  networkId: string | undefined,
  profiles: readonly NodeProfile[],
): BoundNodeProfile | undefined {
  return resolveBoundProfileForNetwork(profileId, networkId, profiles)
}
