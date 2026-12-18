import { CodedError } from '../../lib/CodedError'
import { isRecord } from '../../lib/isRecord'
import { secureId } from '../../lib/secureId'
import {
  networkBindingsEqual,
  nodeProfilesEqual,
  normalizeNodeProfile,
} from '../../lib/helm/profile'
import { HELM_03_BINDING } from '../../lib/helm/schemas'
import type { NodeProfile } from '../../lib/helm/types'
import type { SettingsRepository } from '../../lib/storage/db'
import type { RuntimeConfig } from '../../app/runtimeConfig'

export { networkBindingsEqual }
export { networkBindingFromInfo } from '../../lib/helm/profile'
export const NODE_PROFILES_KEY = 'helm.nodeProfiles.v1'
export const SELECTED_PROFILE_KEY = 'helm.selectedProfile.v1'
export const DEDICATED_PROFILE_ID = 'dedicated'
export type ProfileStoreErrorCode =
  'INVALID_PROFILE' | 'CONFLICT' | 'NETWORK_CHANGED' | 'DEDICATED_PROFILE'

export class ProfileStoreError extends CodedError<ProfileStoreErrorCode> {
  override name = 'ProfileStoreError'
}
const storeError = (message: string, code: ProfileStoreErrorCode) =>
  new ProfileStoreError(message, code)
const conflict = (message: string) => storeError(message, 'CONFLICT')
const RELOAD_CONFLICT = 'The node profile changed in another tab. Try again.'

export function dedicatedProfileFromConfig(
  config: RuntimeConfig | null,
): NodeProfile | null {
  if (config?.dedicatedNode == null) return null
  return {
    id: DEDICATED_PROFILE_ID,
    name: config.dedicatedNode.name,
    baseUrl: config.dedicatedNode.baseUrl,
    networkLabel: config.dedicatedNode.networkLabel,
    dedicated: true,
    network: { ...HELM_03_BINDING },
  }
}
export function newProfileId(): string {
  return secureId(
    'custom',
    () => new Error('Secure profile ID generation is unavailable.'),
  )
}

function normalizeStoredProfiles(stored: unknown): NodeProfile[] {
  if (!Array.isArray(stored)) return []
  const profiles: NodeProfile[] = []
  const ids = new Set<string>()
  for (const item of stored) {
    if (!isRecord(item)) continue
    try {
      const profile = normalizeNodeProfile(item as unknown as NodeProfile)
      if (profile.dedicated || ids.has(profile.id)) continue
      ids.add(profile.id)
      profiles.push(profile)
    } catch {
      // Skip a stored profile that no longer validates rather than blocking the whole settings view.
    }
  }
  return profiles
}
function validateCustomProfile(profile: NodeProfile): NodeProfile {
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch (error) {
    throw storeError(
      error instanceof Error ? error.message : 'The node profile is invalid.',
      'INVALID_PROFILE',
    )
  }
  if (normalized.dedicated)
    throw storeError(
      'The dedicated profile is built in and cannot be saved.',
      'DEDICATED_PROFILE',
    )
  return normalized
}
export async function loadCustomProfiles(
  settings: SettingsRepository,
): Promise<NodeProfile[]> {
  try {
    return normalizeStoredProfiles(await settings.get(NODE_PROFILES_KEY))
  } catch {
    return []
  }
}
export async function saveCustomProfiles(
  settings: SettingsRepository,
  profiles: readonly NodeProfile[],
): Promise<void> {
  const normalized = profiles.map(validateCustomProfile)
  await settings.update(NODE_PROFILES_KEY, () => normalized)
}

/** One read-modify-write settings transaction merges concurrent edits to other profiles. */
export async function saveCustomProfile(
  settings: SettingsRepository,
  desiredInput: NodeProfile,
  expectedInput?: NodeProfile,
): Promise<NodeProfile[]> {
  const desired = validateCustomProfile(desiredInput)
  let expected: NodeProfile | undefined
  if (expectedInput !== undefined) {
    try {
      expected = normalizeNodeProfile(expectedInput)
    } catch {
      throw conflict(RELOAD_CONFLICT)
    }
  }
  if (expected !== undefined && desired.id !== expected.id) {
    throw conflict('The node profile target changed. Reload and try again.')
  }
  return settings.update(NODE_PROFILES_KEY, (current) => {
    const latest = normalizeStoredProfiles(current)
    if (expected === undefined) {
      if (latest.some((profile) => profile.id === desired.id))
        throw conflict('A node profile with that id already exists.')
      return [...latest, desired]
    }
    const existing = latest.find((profile) => profile.id === expected.id)
    if (existing === undefined || !nodeProfilesEqual(existing, expected))
      throw conflict(RELOAD_CONFLICT)
    if (existing.network !== undefined) {
      if (desired.network === undefined) {
        throw storeError(
          'A confirmed network binding is required to edit this node profile.',
          'INVALID_PROFILE',
        )
      }
      if (!networkBindingsEqual(existing.network, desired.network)) {
        throw storeError(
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
