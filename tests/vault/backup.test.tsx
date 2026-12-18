import { act, cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackupView } from '../../src/features/vault/BackupView'
import { VaultSettings } from '../../src/features/vault/VaultSettings'
import { BACKUP_REMINDER_KEY } from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { Hex32 } from '../../src/lib/helm/types'
import {
  appWithVault,
  makeSettingsMock,
  makeVaultMock,
  renderWithApp,
} from './component-fixtures'
const REVISION_A = 'aa'.repeat(32) as Hex32
const REVISION_B = 'bb'.repeat(32) as Hex32
const ACKNOWLEDGED_AT = '2026-12-03T10:00:00.000Z'
const user = userEvent.setup()
afterEach(cleanup)
afterEach(() => vi.restoreAllMocks())
const backupVault = (overrides: Parameters<typeof makeVaultMock>[0] = {}) =>
  makeVaultMock({
    exportBackupWithRevision: vi.fn(async () => ({
      serialized: '{"version":1,"encrypted":true}',
      revision: REVISION_A,
    })),
    currentBackupRevision: vi.fn(async () => REVISION_A),
    ...overrides,
  })
function renderBackup(vault = backupVault(), settings = makeSettingsMock()) {
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined)
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:backup'),
    configurable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    configurable: true,
  })
  renderWithApp(<BackupView />, appWithVault(vault, {}, settings).app)
  return { click, vault, settings }
}
const downloadCases = [
  {
    name: 'acknowledges only after an explicit confirmation of the exported revision',
    ack: true,
    message: /backup marked as saved/i,
    put: { version: 1, vaultRevision: REVISION_A },
  },
  {
    name: 'refuses an acknowledgment when the vault changed after the export',
    ack: true,
    vault: backupVault({
      currentBackupRevision: vi.fn(async () => REVISION_B),
    }),
    message: /vault changed after you downloaded/i,
  },
  {
    name: 'shows a download failure and never offers acknowledgment',
    ack: false,
    vault: backupVault({
      exportBackupWithRevision: vi.fn(async () => {
        throw new Error('Download could not be prepared.')
      }),
    }),
    message: 'Download could not be prepared.',
  },
]
describe('backup view', () => {
  it('starts a download without acknowledging it', async () => {
    const { click, vault, settings } = renderBackup()
    expect(
      screen.getByText(/keep the file and its password/i),
    ).toBeInTheDocument()
    const help = screen.getByRole('button', { name: 'About encrypted backups' })
    await user.click(help)
    expect(screen.getByText(/there is no recovery key/i)).toBeVisible()
    await user.keyboard('{Escape}')
    expect(help).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: 'Download backup' }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(vault.exportBackupWithRevision).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/backup download started/i)).toBeInTheDocument()
    expect(
      screen.getByText(/check that the file was saved before confirming/i),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'I saved this backup' }),
    ).toBeInTheDocument()
    expect(settings.put).not.toHaveBeenCalled()
  })
  it.each(downloadCases)('$name', async ({ vault, ack, message, put }) => {
    const { settings } = renderBackup(vault)
    await user.click(screen.getByRole('button', { name: 'Download backup' }))
    if (ack)
      await user.click(
        screen.getByRole('button', { name: 'I saved this backup' }),
      )
    await waitFor(() => {
      expect(screen.getByText(message)).toBeInTheDocument()
      if (put)
        expect(settings.put).toHaveBeenCalledWith(
          BACKUP_REMINDER_KEY,
          expect.objectContaining(put),
        )
    })
    if (!put) expect(settings.put).not.toHaveBeenCalled()
    expect(
      screen.queryByRole('button', { name: 'I saved this backup' }),
    ).not.toBeInTheDocument()
  })
  it('shows the reminder again on reload when the vault revision changed', async () => {
    renderBackup(
      backupVault(),
      makeSettingsMock({
        [BACKUP_REMINDER_KEY]: {
          version: 1,
          vaultRevision: REVISION_B,
          acknowledgedAt: ACKNOWLEDGED_AT,
        },
      }),
    )
    await waitFor(() =>
      expect(
        screen.getByText(/vault changes need a backup/i),
      ).toBeInTheDocument(),
    )
  })
  it('re-checks the reminder when another tab changes accounts', async () => {
    const { vault } = renderBackup(
      backupVault(),
      makeSettingsMock({
        [BACKUP_REMINDER_KEY]: {
          version: 1,
          vaultRevision: REVISION_A,
          acknowledgedAt: ACKNOWLEDGED_AT,
        },
      }),
    )
    await waitFor(() =>
      expect(
        screen.queryByText(/vault changes need a backup/i),
      ).not.toBeInTheDocument(),
    )
    vault.currentBackupRevision.mockResolvedValue(REVISION_B)
    const otherTab = createInMemoryVaultSync()
    act(() => otherTab.post({ type: 'accounts', at: Date.now() }))
    otherTab.close()
    await waitFor(() =>
      expect(
        screen.getByText(/vault changes need a backup/i),
      ).toBeInTheDocument(),
    )
  })
  it('settings exposes backup, delete, and reset controls', async () => {
    renderWithApp(<VaultSettings />, appWithVault(makeVaultMock()).app)
    expect(
      screen.getByRole('button', { name: 'Download backup' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete vault' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Delete this vault')
    expect(
      screen.getByText(/backup file and its password/i),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reset local wallet' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleName(
      'Reset local wallet',
    )
    expect(
      screen.getByText(/without the backup file and its password/i),
    ).toBeInTheDocument()
  })
})
