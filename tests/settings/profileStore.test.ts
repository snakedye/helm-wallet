import { describe, expect, it } from 'vitest'

import type { SettingsRepository } from '../../src/lib/storage/db'
import type { NodeProfile } from '../../src/lib/helm/types'
import {
  DEDICATED_PROFILE_ID,
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
  dedicatedProfileFromConfig,
  deleteCustomProfile,
  loadCustomProfiles,
  loadSelectedProfileId,
  networkBindingFromInfo,
  networkBindingsEqual,
  newProfileId,
  saveCustomProfile,
  saveCustomProfiles,
  saveSelectedProfileId,
} from '../../src/features/settings/profileStore'

function fakeSettings(): SettingsRepository {
  const values = new Map<string, unknown>()
  return {
    async get(key) {
      return values.get(key)
    },
    async put(key, value) {
      values.set(key, value)
    },
    async update(key, change) {
      const next = change(values.get(key))
      values.set(key, next)
      return next
    },
    async clear() {
      values.clear()
    },
  }
}

const PILOT_NETWORK =
  '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
const PILOT_GENESIS =
  '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'
const PILOT_BINDING = {
  networkId: PILOT_NETWORK,
  genesisHash: PILOT_GENESIS,
}

const CUSTOM: NodeProfile = {
  id: 'custom-1',
  name: 'My Node',
  baseUrl: 'http://127.0.0.1:3333',
  networkLabel: 'local',
  dedicated: false,
}

describe('node profile storage', () => {
  it('builds a read-only dedicated profile from runtime config', () => {
    expect(dedicatedProfileFromConfig(null)).toBeNull()
    expect(
      dedicatedProfileFromConfig({
        dedicatedNode: {
          name: 'Dedicated Node',
          baseUrl: 'http://helm-node:3333',
          networkLabel: 'helm-testnet',
        },
      }),
    ).toEqual({
      id: DEDICATED_PROFILE_ID,
      name: 'Dedicated Node',
      baseUrl: 'http://helm-node:3333',
      networkLabel: 'helm-testnet',
      dedicated: true,
      network: PILOT_BINDING,
    })
  })

  it('extracts and compares network bindings from /info', () => {
    expect(
      networkBindingFromInfo({
        network_id: PILOT_NETWORK,
        genesis_hash: PILOT_GENESIS,
      }),
    ).toEqual(PILOT_BINDING)
    expect(networkBindingsEqual(PILOT_BINDING, { ...PILOT_BINDING })).toBe(
      true,
    )
    expect(
      networkBindingsEqual(PILOT_BINDING, {
        ...PILOT_BINDING,
        networkId: 'ff'.repeat(32),
      }),
    ).toBe(false)
    expect(networkBindingsEqual(PILOT_BINDING, undefined)).toBe(false)
  })

  it('round-trips custom profiles and rejects invalid or dedicated entries on save', async () => {
    const settings = fakeSettings()
    const bound = { ...CUSTOM, id: 'custom-2', network: PILOT_BINDING }
    await expect(
      saveCustomProfiles(settings, [CUSTOM, bound]),
    ).resolves.toBeUndefined()
    expect(await loadCustomProfiles(settings)).toEqual([CUSTOM, bound])

    await expect(
      saveCustomProfiles(settings, [{ ...CUSTOM, dedicated: true }]),
    ).rejects.toThrow(/built in/i)
    await expect(
      saveCustomProfiles(settings, [
        { ...CUSTOM, baseUrl: '' },
      ]),
    ).rejects.toBeTruthy()
  })

  it('skips malformed bindings, dedicated, and duplicate stored profiles', async () => {
    const settings = fakeSettings()
    await settings.put(NODE_PROFILES_KEY, [
      CUSTOM,
      {
        ...CUSTOM,
        id: 'custom-bad-binding',
        network: { networkId: 'bad', genesisHash: PILOT_GENESIS },
      },
      { ...CUSTOM, id: 'custom-2', name: '', baseUrl: 'http://x' },
      { ...CUSTOM, id: 'custom-3', dedicated: true },
      { ...CUSTOM },
      'not a profile',
    ])

    expect(await loadCustomProfiles(settings)).toEqual([CUSTOM])
    await settings.put(NODE_PROFILES_KEY, { not: 'an array' })
    expect(await loadCustomProfiles(settings)).toEqual([])
  })

  it('merges concurrent adds/edits and rejects stale edit snapshots', async () => {
    const settings = fakeSettings()
    await saveCustomProfile(settings, CUSTOM)
    const other: NodeProfile = {
      ...CUSTOM,
      id: 'custom-2',
      name: 'Other Node',
      baseUrl: 'http://127.0.0.1:4444',
    }
    await saveCustomProfile(settings, other)

    const renamed = await saveCustomProfile(
      settings,
      { ...CUSTOM, name: 'Renamed Node' },
      CUSTOM,
    )
    expect(renamed.map((profile) => profile.name)).toEqual([
      'Renamed Node',
      'Other Node',
    ])

    await expect(
      saveCustomProfile(
        settings,
        { ...CUSTOM, name: 'Stale Rename' },
        CUSTOM,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      saveCustomProfile(settings, { ...other }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      saveCustomProfile(
        settings,
        { ...CUSTOM, id: 'other-target', name: 'Wrong target' },
        CUSTOM,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('allows unbound and same-network edits, but rejects network changes', async () => {
    const settings = fakeSettings()
    await saveCustomProfile(settings, CUSTOM)
    await saveCustomProfile(settings, {
      ...CUSTOM,
      network: PILOT_BINDING,
    }, CUSTOM)

    const bound = { ...CUSTOM, network: PILOT_BINDING }
    const moved = await saveCustomProfile(
      settings,
      { ...bound, baseUrl: 'http://127.0.0.1:5555' },
      bound,
    )
    expect(moved[0]).toMatchObject({
      baseUrl: 'http://127.0.0.1:5555',
      network: PILOT_BINDING,
    })

    await expect(
      saveCustomProfile(
        settings,
        {
          ...moved[0]!,
          network: { ...PILOT_BINDING, networkId: 'ff'.repeat(32) },
        },
        moved[0]!,
      ),
    ).rejects.toMatchObject({ code: 'NETWORK_CHANGED' })
    await expect(
      saveCustomProfile(
        settings,
        { ...moved[0]!, network: undefined },
        moved[0]!,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PROFILE' })
  })

  it('deletes a custom profile atomically without dropping others', async () => {
    const settings = fakeSettings()
    await saveCustomProfiles(settings, [
      CUSTOM,
      { ...CUSTOM, id: 'custom-2', name: 'Second' },
    ])

    const remaining = await deleteCustomProfile(settings, CUSTOM.id)
    expect(remaining.map((profile) => profile.id)).toEqual(['custom-2'])
    expect(await loadCustomProfiles(settings)).toEqual(remaining)
  })

  it('round-trips the selected profile id', async () => {
    const settings = fakeSettings()
    expect(await loadSelectedProfileId(settings)).toBeNull()
    await saveSelectedProfileId(settings, 'custom-1')
    expect(await settings.get(SELECTED_PROFILE_KEY)).toBe('custom-1')
    expect(await loadSelectedProfileId(settings)).toBe('custom-1')
    await saveSelectedProfileId(settings, null)
    expect(await loadSelectedProfileId(settings)).toBeNull()
  })

  it('generates a secure custom id', () => {
    expect(newProfileId()).toMatch(/^custom-/)
  })
})
