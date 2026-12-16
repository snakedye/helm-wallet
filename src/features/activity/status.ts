import { assertWireHex } from '../../lib/helm/hex'
import { normalizeNodeProfile } from '../../lib/helm/profile'
import type {
  BoundNodeProfile,
  Hex32,
  NodeProfile,
} from '../../lib/helm/types'
import type {
  ActivityRecord,
  ActivityStatus,
} from '../../lib/storage/db'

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

export function canonicalNetworkId(value: unknown): Hex32 | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    return assertWireHex(value, 32, 'network ID')
  } catch {
    return undefined
  }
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
  networkId: Hex32 | undefined,
  profiles: readonly NodeProfile[],
): BoundNodeProfile | undefined {
  if (profileId === null || profileId === undefined) {
    return undefined
  }
  const canonical = canonicalNetworkId(networkId)
  if (canonical === undefined) {
    return undefined
  }
  const candidate = profiles.find((profile) => profile.id === profileId)
  if (candidate === undefined) {
    return undefined
  }
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(candidate)
  } catch {
    return undefined
  }
  if (normalized.network === undefined) {
    return undefined
  }
  if (normalized.network.networkId !== canonical) {
    return undefined
  }
  return { ...normalized, network: normalized.network }
}
