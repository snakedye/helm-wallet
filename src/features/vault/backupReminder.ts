import type { Hex32 } from '../../lib/helm/types'
import type { BackupReminder, SettingsRepository } from '../../lib/storage/db'
import { BACKUP_REMINDER_KEY } from '../../lib/storage/db'
export type BackupSettings = Pick<SettingsRepository, 'get' | 'put'>
export interface BackupRevisionSource {
  currentBackupRevision(): Promise<Hex32>
}
export interface BackupReminderStatus {
  reminder: BackupReminder | null
  currentRevision: Hex32
  active: boolean
}
export interface AcknowledgeBackupResult {
  acknowledged: boolean
  reminder: BackupReminder | null
  currentRevision: Hex32
}
const HEX_32 = /^[0-9a-f]{64}$/
function isBackupReminder(value: unknown): value is BackupReminder {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.version === 1 &&
    typeof candidate.vaultRevision === 'string' &&
    HEX_32.test(candidate.vaultRevision) &&
    typeof candidate.acknowledgedAt === 'string' &&
    candidate.acknowledgedAt.length > 0
  )
}
export async function readBackupReminder(
  settings: BackupSettings,
): Promise<BackupReminder | null> {
  const stored = await settings.get(BACKUP_REMINDER_KEY)
  return isBackupReminder(stored) ? stored : null
}
export async function writeBackupReminder(
  settings: BackupSettings,
  reminder: BackupReminder,
): Promise<void> {
  await settings.put(BACKUP_REMINDER_KEY, reminder)
}
export async function checkBackupReminder(
  settings: BackupSettings,
  vault: BackupRevisionSource,
): Promise<BackupReminderStatus> {
  const reminder = await readBackupReminder(settings)
  const currentRevision = await vault.currentBackupRevision()
  return {
    reminder,
    currentRevision,
    active: reminder === null || reminder.vaultRevision !== currentRevision,
  }
}
/** Records a backup acknowledgment only when the vault still matches the exported revision. */
export async function acknowledgeBackupRevision(
  settings: BackupSettings,
  vault: BackupRevisionSource,
  exportedRevision: Hex32,
  now: () => number = Date.now,
): Promise<AcknowledgeBackupResult> {
  const currentRevision = await vault.currentBackupRevision()
  if (currentRevision !== exportedRevision)
    return { acknowledged: false, reminder: null, currentRevision }
  const reminder: BackupReminder = {
    version: 1,
    vaultRevision: exportedRevision,
    acknowledgedAt: new Date(now()).toISOString(),
  }
  await writeBackupReminder(settings, reminder)
  return { acknowledged: true, reminder, currentRevision }
}
