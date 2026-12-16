import { normalizeNodeProfile } from '../../lib/helm/profile'
import { REVISED_PILOT_BINDING } from '../../lib/helm/schemas'
import type { RevisedNodeInfo } from '../../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
import type { SettingsRepository } from '../../lib/storage/db'
import type { RuntimeConfig } from '../../app/runtimeConfig'

export const NODE_PROFILES_KEY = 'helm.nodeProfiles.v1'
export const SELECTED_PROFILE_KEY = 'helm.selectedProfile.v1'
export const DEDICATED_PROFILE_ID = 'dedicated'

export type ProfileStoreErrorCode =
  | 'INVALID_PROFILE'
  | 'CONFLICT'
  | 'NETWORK_CHANGED'
  | 'DEDICATED_PROFILE'

export class ProfileStoreError extends Error {
  readonly code: ProfileStoreErrorCode

  constructor(message: string, code: ProfileStoreErrorCode) {
    super(message)
    this.name = 'ProfileStoreError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function networkBindingFromInfo(
  info: Pick<RevisedNodeInfo, 'network_id' | 'genesis_hash'>,
): NetworkBinding {
  return {
    networkId: info.network_id,
    genesisHash: info.genesis_hash,
  }
}

export function networkBindingsEqual(
  left: NetworkBinding | undefined,
  right: NetworkBinding | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined
  }
  return (
    left.networkId === right.networkId &&
    left.genesisHash === right.genesisHash
  )
}

function sameProfile(left: NodeProfile, right: NodeProfile): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.baseUrl === right.baseUrl &&
    left.networkLabel === right.networkLabel &&
    left.dedicated === right.dedicated &&
    networkBindingsEqual(left.network, right.network)
  )
}

export function dedicatedProfileFromConfig(
  config: RuntimeConfig | null,
): NodeProfile | null {
  if (config?.dedicatedNode == null) {
    return null
  }
  return {
    id: DEDICATED_PROFILE_ID,
    name: config.dedicatedNode.name,
    baseUrl: config.dedicatedNode.baseUrl,
    networkLabel: config.dedicatedNode.networkLabel,
    dedicated: true,
    network: { ...REVISED_PILOT_BINDING },
  }
}

export function newProfileId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `custom-${globalThis.crypto.randomUUID()}`
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const suffix = Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    return `custom-${suffix}`
  }
  throw new Error('Secure profile ID generation is unavailable.')
}

function normalizeStoredProfiles(stored: unknown): NodeProfile[] {
  if (!Array.isArray(stored)) {
    return []
  }

  const profiles: NodeProfile[] = []
  const ids = new Set<string>()
  for (const item of stored) {
    if (!isRecord(item)) {
      continue
    }
    try {
      const profile = normalizeNodeProfile(item as unknown as NodeProfile)
      if (profile.dedicated || ids.has(profile.id)) {
        continue
      }
      ids.add(profile.id)
      profiles.push(profile)
    } catch {
      // Skip a stored profile that no longer validates rather than blocking the
      // whole settings view.
    }
  }
  return profiles
}

function validateCustomProfile(profile: NodeProfile): NodeProfile {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch (error) {
    throw new ProfileStoreError(
      error instanceof Error
        ? error.message
        : 'The node profile is invalid.',
      'INVALID_PROFILE',
    )
  }
  if (normalized.dedicated) {
    throw new ProfileStoreError(
      'The dedicated profile is built in and cannot be saved.',
      'DEDICATED_PROFILE',
    )
  }
  return normalized
}

function normalizeExpectedProfile(expected: NodeProfile): NodeProfile {
  try {
    return normalizeNodeProfile(expected)
  } catch {
    throw new ProfileStoreError(
      'The node profile changed in another tab. Try again.',
      'CONFLICT',
    )
  }
}

export async function loadCustomProfiles(
  settings: SettingsRepository,
): Promise<NodeProfile[]> {
  let stored: unknown
  try {
    stored = await settings.get(NODE_PROFILES_KEY)
  } catch {
    return []
  }
  return normalizeStoredProfiles(stored)
}

export async function saveCustomProfiles(
  settings: SettingsRepository,
  profiles: readonly NodeProfile[],
): Promise<void> {
  const normalized = profiles.map((profile) => validateCustomProfile(profile))
  await settings.update(NODE_PROFILES_KEY, () => normalized)
}

/**
 * Saves one custom profile in a single read-modify-write settings transaction.
 * Edits compare the persisted target with the caller's snapshot and merge into
 * the latest array so concurrent edits to other profiles survive.
 */
export async function saveCustomProfile(
  settings: SettingsRepository,
  desiredInput: NodeProfile,
  expectedInput?: NodeProfile,
): Promise<NodeProfile[]> {
  const desired = validateCustomProfile(desiredInput)
  const expected =
    expectedInput === undefined
      ? undefined
      : normalizeExpectedProfile(expectedInput)
  if (expected !== undefined && desired.id !== expected.id) {
    throw new ProfileStoreError(
      'The node profile target changed. Reload and try again.',
      'CONFLICT',
    )
  }

  return settings.update(NODE_PROFILES_KEY, (current) => {
    const latest = normalizeStoredProfiles(current)
    if (expected === undefined) {
      if (latest.some((profile) => profile.id === desired.id)) {
        throw new ProfileStoreError(
          'A node profile with that id already exists.',
          'CONFLICT',
        )
      }
      return [...latest, desired]
    }

    const existing = latest.find((profile) => profile.id === expected.id)
    if (existing === undefined || !sameProfile(existing, expected)) {
      throw new ProfileStoreError(
        'The node profile changed in another tab. Try again.',
        'CONFLICT',
      )
    }
    if (existing.network !== undefined) {
      if (desired.network === undefined) {
        throw new ProfileStoreError(
          'A confirmed network binding is required to edit this node profile.',
          'INVALID_PROFILE',
        )
      }
      if (!networkBindingsEqual(existing.network, desired.network)) {
        throw new ProfileStoreError(
          'This endpoint is on a different network. Add a new node profile instead.',
          'NETWORK_CHANGED',
        )
      }
    }
    return latest.map((profile) =>
      profile.id === desired.id ? desired : profile,
    )
  })
}

export async function deleteCustomProfile(
  settings: SettingsRepository,
  id: string,
): Promise<NodeProfile[]> {
  return settings.update(NODE_PROFILES_KEY, (current) =>
    normalizeStoredProfiles(current).filter((profile) => profile.id !== id),
  )
}

export async function loadSelectedProfileId(
  settings: SettingsRepository,
): Promise<string | null> {
  try {
    const stored = await settings.get(SELECTED_PROFILE_KEY)
    return typeof stored === 'string' && stored.length > 0 ? stored : null
  } catch {
    return null
  }
}

export async function saveSelectedProfileId(
  settings: SettingsRepository,
  id: string | null,
): Promise<void> {
  await settings.put(SELECTED_PROFILE_KEY, id)
}
