import type { SettingsRepository } from '../../lib/storage/db'

export const ADVANCED_MODE_KEY = 'helm.advancedMode.v1'

export async function loadAdvancedMode(
  settings: SettingsRepository,
): Promise<boolean> {
  try {
    return (await settings.get(ADVANCED_MODE_KEY)) === true
  } catch {
    return false
  }
}
export async function saveAdvancedMode(
  settings: SettingsRepository,
  enabled: boolean,
): Promise<void> {
  await settings.put(ADVANCED_MODE_KEY, enabled)
}
