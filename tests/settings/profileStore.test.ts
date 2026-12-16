import { describe, expect, it } from 'vitest'

import type { SettingsRepository } from '../../src/lib/storage/db'
import {
  DEDICATED_PROFILE_ID,
  NODE_PROFILES_KEY,
  SELECTED_PROFILE_KEY,
  dedicatedProfileFromConfig,
  loadCustomProfiles,
  loadSelectedProfileId,
  newProfileId,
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

const CUSTOM = {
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
    })
  })

  it('round-trips custom profiles and rejects invalid or dedicated entries on save', async () => {
    const settings = fakeSettings()
    await expect(saveCustomProfiles(settings, [CUSTOM])).resolves.toBeUndefined()
    expect(await loadCustomProfiles(settings)).toEqual([CUSTOM])

    await expect(
      saveCustomProfiles(settings, [{ ...CUSTOM, dedicated: true }]),
    ).rejects.toThrow(/built in/i)
    await expect(
      saveCustomProfiles(settings, [
        { ...CUSTOM, baseUrl: '' },
      ]),
    ).rejects.toBeTruthy()
  })

  it('skips malformed, dedicated, and duplicate stored profiles', async () => {
    const settings = fakeSettings()
    await settings.put(NODE_PROFILES_KEY, [
      CUSTOM,
      { ...CUSTOM, id: 'custom-2', name: '', baseUrl: 'http://x' },
      { ...CUSTOM, id: 'custom-3', dedicated: true },
      { ...CUSTOM },
      'not a profile',
    ])

    expect(await loadCustomProfiles(settings)).toEqual([CUSTOM])
    await settings.put(NODE_PROFILES_KEY, { not: 'an array' })
    expect(await loadCustomProfiles(settings)).toEqual([])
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
