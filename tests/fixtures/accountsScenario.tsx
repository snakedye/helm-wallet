import { fireEvent, render, screen } from '@testing-library/react'
import { expect, onTestFinished, vi } from 'vitest'
import { AccountsView } from '../../src/features/accounts/AccountsView'
import { useAccountBalance } from '../../src/features/accounts/useAccountBalance'
import {
  AppContextHarness,
  type AppContextValue,
} from '../../src/app/appContext'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { BoundNodeProfile, NodeProfile } from '../../src/lib/helm/types'
import type {
  AccountRecord,
  ActivityRecord,
  CachedBalance,
} from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import { VaultError } from '../../src/lib/vault/crypto'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'
import {
  appWithVault,
  makeVaultMock,
  renderWithApp,
} from '../vault/component-fixtures'
import {
  ACCOUNT,
  NODE_PROFILE,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'
import { cachedBalance, nodeInfo } from './wallet'

export { ACCOUNT, NODE_PROFILE }
export type { TestStorage }

export const NETWORK_ID = NODE_PROFILE.network.networkId
export const INFO: RevisedNodeInfo = nodeInfo({
  tip_height: 42n,
  network_id: NETWORK_ID,
})
export const SECOND_ACCOUNT: AccountRecord = {
  ...ACCOUNT,
  id: 'account-2',
  name: 'Secondary',
  publicKeyHex: 'dd'.repeat(32),
  address: 'ee'.repeat(32),
  createdAt: '2026-12-03T12:00:00.000Z',
}
export const UNBOUND_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  network: undefined,
}
export const REBOUND_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  network: {
    networkId: 'ff'.repeat(32),
    genesisHash: NODE_PROFILE.network.genesisHash,
  },
}

export async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-balance-hook')
  onTestFinished(() => opened.close())
  return opened
}

export function cache(overrides: Partial<CachedBalance> = {}): CachedBalance {
  return cachedBalance(overrides.amount ?? '150', {
    networkId: NETWORK_ID,
    ownedV1Outpoints: [],
    ...overrides,
  })
}

const ACTIVITY_BASE: Omit<ActivityRecord, 'id'> = {
  planFingerprint: 'aa'.repeat(32),
  transactionHash: 'bb'.repeat(32),
  accountId: ACCOUNT.id,
  nodeProfileId: NODE_PROFILE.id,
  recipient: 'cc'.repeat(32),
  amount: '100',
  fee: '0',
  status: 'submitted',
  confirmations: '0',
  createdAt: '2026-12-03T12:00:00.000Z',
  updatedAt: '2026-12-03T12:00:00.000Z',
}
export const pendingActivity = (
  overrides: Partial<ActivityRecord> & { id: string },
): ActivityRecord => ({ ...ACTIVITY_BASE, ...overrides })

export function deferredInfo() {
  let resolve!: (value: RevisedNodeInfo) => void
  const promise = new Promise<RevisedNodeInfo>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function Probe({
  account,
  profile,
}: {
  account: AccountRecord
  profile: NodeProfile | null
}) {
  const b = useAccountBalance(account, profile, 0)
  return (
    <div>
      <span data-testid="freshness">{b.freshness}</span>
      <span data-testid="amount">{b.amount ?? 'null'}</span>
      <span data-testid="spendable">{b.spendableAmount ?? 'null'}</span>
      <span data-testid="components">{String(b.componentsKnown)}</span>
      <span data-testid="pending">{b.pending.length}</span>
      <span data-testid="can-prepare">{b.canPrepare ? 'yes' : 'no'}</span>
      <span data-testid="refreshing">{b.refreshing ? 'yes' : 'no'}</span>
      <button type="button" onClick={() => void b.refresh()}>
        Refresh
      </button>
    </div>
  )
}

type Sync = ReturnType<typeof createInMemoryVaultSync>
interface ProbeOptions {
  overrides?: Partial<AppContextValue>
  account?: AccountRecord
  profile?: NodeProfile | null
  sync?: Sync
}
function probeApp(opened: TestStorage, sync: Sync, options: ProbeOptions) {
  const { overrides = {}, account = ACCOUNT, profile = NODE_PROFILE } = options
  return makeAppContext({
    services: {
      db: opened.db,
      repos: opened.repos,
      vault: {} as unknown as VaultService,
      sync,
    },
    accounts: [ACCOUNT, SECOND_ACCOUNT],
    selectedAccountId: account.id,
    selectedAccount: account,
    profiles: profile ? [profile] : [],
    selectedProfileId: profile?.id ?? null,
    selectedProfile: profile,
    ...overrides,
  }).app
}
export function renderProbe(opened: TestStorage, options: ProbeOptions = {}) {
  const {
    account = ACCOUNT,
    profile = NODE_PROFILE,
    sync = createInMemoryVaultSync(),
  } = options
  const app = probeApp(opened, sync, options)
  return {
    sync,
    app,
    ...render(
      <AppContextHarness value={app}>
        <Probe account={account} profile={profile} />
      </AppContextHarness>,
    ),
  }
}
export function rerenderProbe(
  view: ReturnType<typeof renderProbe>,
  opened: TestStorage,
  options: ProbeOptions = {},
) {
  const { account = ACCOUNT, profile = NODE_PROFILE } = options
  const app = probeApp(opened, view.sync, options)
  view.rerender(
    <AppContextHarness value={app}>
      <Probe account={account} profile={profile} />
    </AppContextHarness>,
  )
}

type BalanceField =
  | 'freshness'
  | 'amount'
  | 'spendable'
  | 'components'
  | 'pending'
  | 'canPrepare'
  | 'refreshing'
export function expectBalance(expected: Partial<Record<BalanceField, string>>) {
  Object.entries(expected).forEach(([field, text]) =>
    expect(
      screen.getByTestId(field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)),
    ).toHaveTextContent(String(text)),
  )
}
export const clickRefresh = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

export const ACCOUNT_A: AccountRecord = {
  id: 'account-a',
  name: 'Primary',
  publicKeyHex: 'aa'.repeat(32),
  address: '11'.repeat(32),
  createdAt: '2026-01-01T00:00:00.000Z',
}
export const ACCOUNT_B: AccountRecord = {
  id: 'account-b',
  name: 'Savings',
  publicKeyHex: 'bb'.repeat(32),
  address: '22'.repeat(32),
  createdAt: '2026-01-02T00:00:00.000Z',
}
const ADDRESS_2 = {
  id: 'address-2',
  data: '01'.repeat(32),
  address: '33'.repeat(32),
  createdAt: '2026-01-03T00:00:00.000Z',
}
export const ACCOUNT_A_WITH_ADDRESS = {
  ...ACCOUNT_A,
  additionalAddresses: [ADDRESS_2],
}
export const SECRET = '33'.repeat(32)

export function vaultWithReveal() {
  return makeVaultMock({
    revealSecret: vi.fn(async (_id: string, password: string) => {
      if (password !== 'correct horse battery')
        throw new VaultError('decrypt failed', 'DECRYPT_FAILED')
      return SECRET
    }),
  })
}
export const vaultAddingAddress = () =>
  makeVaultMock({
    addAccountAddress: vi.fn(async () => ACCOUNT_A_WITH_ADDRESS),
  })

export function expectFocusedValidationError(
  input: HTMLElement,
  errorId: string,
) {
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveFocus()
  expect(input.getAttribute('aria-describedby')).toContain(errorId)
}

export function capturingVault(seen: Array<Record<string, unknown>>) {
  return makeVaultMock({
    addAccount: vi.fn(async (account: Record<string, unknown>) => {
      seen.push({ ...account })
      return account
    }),
  })
}

function renderAccountsWith(
  overrides: Parameters<typeof appWithVault>[1],
  vault: ReturnType<typeof makeVaultMock>,
) {
  const { app } = appWithVault(vault, overrides)
  renderWithApp(<AccountsView />, app)
  return { app, vault }
}
export const renderAccounts = (
  overrides: Parameters<typeof appWithVault>[1] = {},
  vault = makeVaultMock(),
) =>
  renderAccountsWith(
    {
      accounts: [ACCOUNT_A, ACCOUNT_B],
      selectedAccountId: ACCOUNT_A.id,
      selectedAccount: ACCOUNT_A,
      ...overrides,
    },
    vault,
  )
export const renderEmptyAccounts = (vault = makeVaultMock()) =>
  renderAccountsWith({ accounts: [], selectedAccountId: null }, vault)
