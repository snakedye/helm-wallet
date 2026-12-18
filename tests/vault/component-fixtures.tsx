import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { vi } from 'vitest'
import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue } from '../../src/app/appContext'
import type { WalletRepositories } from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'

type MockFn = ReturnType<typeof vi.fn>
export type VaultMock = Record<
  | 'lock'
  | 'create'
  | 'unlock'
  | 'exportBackup'
  | 'exportBackupWithRevision'
  | 'currentBackupRevision'
  | 'restoreBackup'
  | 'importRawSecret'
  | 'deleteVault'
  | 'resetVault'
  | 'addAccount'
  | 'addAccountAddress'
  | 'renameAccount'
  | 'deleteAccount'
  | 'revealSecret',
  MockFn
>
const RESTORED = {
  name: 'Restored',
  publicKeyHex: 'aa'.repeat(32),
  address: 'bb'.repeat(32),
  createdAt: '2026-01-01T00:00:00.000Z',
}

export function makeVaultMock(overrides: Partial<VaultMock> = {}): VaultMock {
  return {
    lock: vi.fn(),
    create: vi.fn(async () => undefined),
    unlock: vi.fn(async () => ({ version: 1, accounts: [] })),
    exportBackup: vi.fn(async () => '{"version":1}'),
    exportBackupWithRevision: vi.fn(async () => ({
      serialized: '{"version":1}',
      revision: 'aa'.repeat(32),
    })),
    currentBackupRevision: vi.fn(async () => 'aa'.repeat(32)),
    restoreBackup: vi.fn(async () => []),
    importRawSecret: vi.fn(async () => ({ id: 'account-1', ...RESTORED })),
    deleteVault: vi.fn(async () => undefined),
    resetVault: vi.fn(async () => undefined),
    addAccount: vi.fn(
      async (account: {
        id: string
        name: string
        publicKeyHex: string
        address: string
        createdAt: string
      }) => ({
        id: account.id,
        name: account.name,
        publicKeyHex: account.publicKeyHex,
        address: account.address,
        createdAt: account.createdAt,
      }),
    ),
    addAccountAddress: vi.fn(async (id: string) => ({
      id,
      ...RESTORED,
      name: 'Primary',
    })),
    renameAccount: vi.fn(async (id: string, name: string) => ({
      id,
      ...RESTORED,
      name,
    })),
    deleteAccount: vi.fn(async () => undefined),
    revealSecret: vi.fn(async () => '11'.repeat(32)),
    ...overrides,
  }
}
export function makeSettingsMock(initial?: Record<string, unknown>) {
  const values = new Map<string, unknown>(Object.entries(initial ?? {}))
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: unknown) => {
      values.set(key, value)
    }),
    clear: vi.fn(async () => {
      values.clear()
    }),
  }
}
export function appWithVault(
  vault: VaultMock,
  overrides: Partial<AppContextValue> = {},
  settings: ReturnType<typeof makeSettingsMock> = makeSettingsMock(),
) {
  const context = makeAppContext({
    services: {
      db: {} as IDBDatabase,
      repos: { settings } as unknown as WalletRepositories,
      vault: vault as unknown as VaultService,
      sync: createInMemoryVaultSync(),
    },
    ...overrides,
  })
  return { ...context, settings }
}
export function renderWithApp(ui: ReactElement, app: AppContextValue) {
  return render(<AppContextHarness value={app}>{ui}</AppContextHarness>)
}
