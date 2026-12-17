import type { AmountUnit } from '../lib/helm/units'
export type UnitPreference = AmountUnit
export const UNIT_STORAGE_KEY = 'helm.unit.v1'
export function isUnitPreference(value: unknown): value is UnitPreference {
  return value === 'helm' || value === 'micro'
}
const getStore = (storage?: Pick<Storage, 'getItem'>) =>
  storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
const setStore = (storage?: Pick<Storage, 'setItem'>) =>
  storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
export function readUnitPreference(
  storage?: Pick<Storage, 'getItem'>,
): UnitPreference {
  try {
    const value = getStore(storage)?.getItem(UNIT_STORAGE_KEY)
    return isUnitPreference(value) ? value : 'helm'
  } catch {
    return 'helm'
  }
}
export function writeUnitPreference(
  preference: UnitPreference,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    setStore(storage)?.setItem(UNIT_STORAGE_KEY, preference)
  } catch {
    // Storage may be unavailable; the in-memory preference still applies.
  }
}
