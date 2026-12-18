import { describe, expect, it, vi } from 'vitest'

import {
  THEME_STORAGE_KEY,
  applyTheme,
  isThemePreference,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeThemePreference,
} from '../../src/app/theme'

const fakeStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}

describe('theme preference', () => {
  it('resolves explicit and system preferences', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
  it('reads only known stored values and defaults to system', () => {
    expect(
      readThemePreference(fakeStorage({ [THEME_STORAGE_KEY]: 'dark' })),
    ).toBe('dark')
    expect(
      readThemePreference(fakeStorage({ [THEME_STORAGE_KEY]: 'sepia' })),
    ).toBe('system')
    expect(readThemePreference(fakeStorage())).toBe('system')
  })
  it('survives storage failures', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(readThemePreference(throwing)).toBe('system')
    expect(() => writeThemePreference('dark', throwing)).not.toThrow()
    expect(isThemePreference('dark')).toBe(true)
    expect(isThemePreference('sepia')).toBe(false)
  })
  it('writes and applies the resolved theme', () => {
    const storage = fakeStorage()
    writeThemePreference('light', storage)
    expect(storage.values.get(THEME_STORAGE_KEY)).toBe('light')
    const root = document.createElement('div')
    applyTheme('dark', root)
    expect(root.classList.contains('dark')).toBe(true)
    applyTheme('light', root)
    expect(root.classList.contains('dark')).toBe(false)
  })
  it('reads the system preference through matchMedia', () => {
    vi.stubGlobal('window', { matchMedia: vi.fn(() => ({ matches: true })) })
    expect(systemPrefersDark()).toBe(true)
    vi.unstubAllGlobals()
  })
})
