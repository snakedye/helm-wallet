export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'
export const THEME_STORAGE_KEY = 'helm.theme.v1'
const THEME_PREFERENCES: readonly ThemePreference[] = [
  'light',
  'dark',
  'system',
]
export function isThemePreference(value: unknown): value is ThemePreference {
  return (
    typeof value === 'string' &&
    (THEME_PREFERENCES as readonly string[]).includes(value)
  )
}
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  return preference === 'system'
    ? systemPrefersDark
      ? 'dark'
      : 'light'
    : preference
}
const getStore = (storage?: Pick<Storage, 'getItem'>) =>
  storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
const setStore = (storage?: Pick<Storage, 'setItem'>) =>
  storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
export function readThemePreference(
  storage?: Pick<Storage, 'getItem'>,
): ThemePreference {
  try {
    const value = getStore(storage)?.getItem(THEME_STORAGE_KEY)
    return isThemePreference(value) ? value : 'system'
  } catch {
    return 'system'
  }
}
export function writeThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    setStore(storage)?.setItem(THEME_STORAGE_KEY, preference)
  } catch {
    // Storage may be unavailable; the in-memory preference still applies.
  }
}
export interface ThemeRoot {
  classList: { toggle(name: string, force?: boolean): boolean }
}
export function applyTheme(
  theme: ResolvedTheme,
  root?: ThemeRoot | null,
): void {
  const target =
    root ??
    (typeof document === 'undefined'
      ? null
      : (document.documentElement as unknown as ThemeRoot))
  target?.classList.toggle('dark', theme === 'dark')
}
export function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  )
}
