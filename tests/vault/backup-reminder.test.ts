import { describe, expect, it, vi } from 'vitest'
import {
  acknowledgeBackupRevision,
  checkBackupReminder,
  readBackupReminder,
  writeBackupReminder,
} from '../../src/features/vault/backupReminder'
import { BACKUP_REMINDER_KEY } from '../../src/lib/storage/db'
import type { Hex32 } from '../../src/lib/helm/types'
import { makeSettingsMock } from './component-fixtures'
const REVISION_A = 'aa'.repeat(32) as Hex32
const REVISION_B = 'bb'.repeat(32) as Hex32
const ACKNOWLEDGED_AT = '2026-12-03T10:00:00.000Z'
const ACKNOWLEDGMENT = {
  version: 1 as const,
  vaultRevision: REVISION_A,
  acknowledgedAt: ACKNOWLEDGED_AT,
}
describe('backup reminder', () => {
  it('remains active when no acknowledgment exists', async () => {
    const source = { currentBackupRevision: vi.fn(async () => REVISION_A) }
    expect(await checkBackupReminder(makeSettingsMock(), source)).toEqual({
      reminder: null,
      currentRevision: REVISION_A,
      active: true,
    })
  })
  it('is inactive only when the acknowledgment matches the current revision', async () => {
    const settings = makeSettingsMock({ [BACKUP_REMINDER_KEY]: ACKNOWLEDGMENT })
    await expect(
      checkBackupReminder(settings, {
        currentBackupRevision: vi.fn(async () => REVISION_A),
      }),
    ).resolves.toMatchObject({ active: false })
    await expect(
      checkBackupReminder(settings, {
        currentBackupRevision: vi.fn(async () => REVISION_B),
      }),
    ).resolves.toMatchObject({ active: true })
  })
  it('ignores malformed reminders instead of trusting them', async () => {
    const settings = makeSettingsMock({
      [BACKUP_REMINDER_KEY]: { version: 2, vaultRevision: REVISION_A },
    })
    await expect(readBackupReminder(settings)).resolves.toBeNull()
    await expect(
      checkBackupReminder(settings, {
        currentBackupRevision: vi.fn(async () => REVISION_A),
      }),
    ).resolves.toMatchObject({ active: true })
  })
  it('writes an acknowledgment only when the exported revision still matches', async () => {
    const matchingSettings = makeSettingsMock()
    const matching = await acknowledgeBackupRevision(
      matchingSettings,
      { currentBackupRevision: vi.fn(async () => REVISION_A) },
      REVISION_A,
      () => Date.parse(ACKNOWLEDGED_AT),
    )
    expect(matching).toMatchObject({
      acknowledged: true,
      currentRevision: REVISION_A,
    })
    expect(matchingSettings.values.get(BACKUP_REMINDER_KEY)).toEqual(
      ACKNOWLEDGMENT,
    )
    const changedSettings = makeSettingsMock()
    const changed = await acknowledgeBackupRevision(
      changedSettings,
      { currentBackupRevision: vi.fn(async () => REVISION_B) },
      REVISION_A,
    )
    expect(changed).toMatchObject({
      acknowledged: false,
      currentRevision: REVISION_B,
    })
    expect(changedSettings.put).not.toHaveBeenCalled()
    expect(changedSettings.values.has(BACKUP_REMINDER_KEY)).toBe(false)
  })
  it('accepts a fresh acknowledgment after the account list changes', async () => {
    const settings = makeSettingsMock()
    const source = { currentBackupRevision: vi.fn(async () => REVISION_A) }
    await acknowledgeBackupRevision(settings, source, REVISION_A, () =>
      Date.parse(ACKNOWLEDGED_AT),
    )
    await expect(checkBackupReminder(settings, source)).resolves.toMatchObject({
      active: false,
    })
    source.currentBackupRevision.mockResolvedValue(REVISION_B)
    await expect(checkBackupReminder(settings, source)).resolves.toMatchObject({
      active: true,
    })
    await writeBackupReminder(settings, {
      ...ACKNOWLEDGMENT,
      vaultRevision: REVISION_B,
    })
    await expect(checkBackupReminder(settings, source)).resolves.toMatchObject({
      active: false,
    })
  })
})
