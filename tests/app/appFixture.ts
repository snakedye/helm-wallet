import { vi } from 'vitest'

import type { AppContextValue } from '../../src/app/appContext'
import type { WalletRepositories } from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'

const noop = async () => undefined
const asyncMock = () => vi.fn(noop)
const errorMock = (message: string) =>
  vi.fn(async () => {
    throw new Error(message)
  })

export function makeAppContext(overrides: Partial<AppContextValue> = {}) {
  const lock = vi.fn()
  const app: AppContextValue = {
    status: 'ready',
    startupError: null,
    runtimeConfig: { dedicatedNode: null },
    runtimeConfigError: null,
    runtimeConfigLoading: false,
    reloadRuntimeConfig: asyncMock(),
    services: {
      db: {} as IDBDatabase,
      repos: {} as WalletRepositories,
      vault: { lock } as unknown as VaultService,
      sync: createInMemoryVaultSync(),
      mempool: { read: vi.fn(async () => []) },
    },
    vaultStatus: { exists: true, locked: false, accountCount: 1 },
    lockReason: null,
    refreshVaultStatus: asyncMock(),
    accounts: [],
    selectedAccountId: null,
    selectedAccount: null,
    selectAccount: vi.fn(),
    refreshAccounts: asyncMock(),
    profiles: [],
    dedicatedProfile: null,
    selectedProfileId: null,
    selectedProfile: null,
    selectProfile: asyncMock(),
    probeProfile: errorMock('probeProfile is not configured in this fixture'),
    saveProfile: vi.fn(async () => ({
      id: 'custom-test',
      name: 'Test',
      baseUrl: 'http://node',
      networkLabel: 'test',
      dedicated: false,
    })),
    confirmProfileNetwork: errorMock(
      'confirmProfileNetwork is not configured in this fixture',
    ),
    deleteProfile: asyncMock(),
    profileVersion: 0,
    nodeConnection: 'idle',
    nodeSyncing: false,
    nodeInfo: null,
    nodeError: null,
    checkConnection: asyncMock(),
    theme: 'system',
    setTheme: vi.fn(),
    unit: 'helm',
    setUnit: vi.fn(),
    advancedMode: false,
    setAdvancedMode: vi.fn(),
    online: true,
    balanceVersion: 0,
    recipientsVersion: 0,
    reconciliationReady: true,
    reconciliationError: null,
    retryReconciliation: asyncMock(),
    activityVersion: 0,
    activityError: null,
    recoveredActivityCount: 0,
    reorgWarningIds: [],
    notifyActivityChanged: vi.fn(),
    wakeActivityPoller: vi.fn(),
    pollActivityNow: asyncMock(),
    ...overrides,
  }
  return { app, lock }
}
