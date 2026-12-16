import 'fake-indexeddb/auto'

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue } from '../../src/app/appContext'
import { useAccountBalance } from '../../src/features/accounts/useAccountBalance'
import { HelmClient } from '../../src/lib/helm/client'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  BoundNodeProfile,
  NodeProfile,
} from '../../src/lib/helm/types'
import type {
  AccountRecord,
  CachedBalance,
} from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'
import {
  ACCOUNT,
  NODE_PROFILE,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

const NETWORK_ID = NODE_PROFILE.network.networkId

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 42n,
  profile: 'helm-revised-pilot-v1',
  network_id: NETWORK_ID,
  genesis_hash: NODE_PROFILE.network.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1_000_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: [],
}

const SECOND_ACCOUNT: AccountRecord = {
  ...ACCOUNT,
  id: 'account-2',
  name: 'Secondary',
  publicKeyHex: 'dd'.repeat(32),
  address: 'ee'.repeat(32),
  createdAt: '2026-12-03T12:00:00.000Z',
}

const UNBOUND_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  network: undefined,
}

const REBOUND_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  network: {
    networkId: 'ff'.repeat(32),
    genesisHash: NODE_PROFILE.network.genesisHash,
  },
}

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-balance-hook')
  storages.push(opened)
  return opened
}

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  for (const opened of storages.splice(0)) {
    await opened.close()
  }
})

function cache(overrides: Partial<CachedBalance> = {}): CachedBalance {
  const amount = overrides.amount ?? '150'
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NETWORK_ID,
    amount,
    spendableAmount: amount,
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    ownedV1Outpoints: [],
    fetchedAt: '2026-12-03T12:00:00.000Z',
    stale: false,
    epoch: 0,
    ...overrides,
  }
}

function Probe({
  account = ACCOUNT,
  profile = NODE_PROFILE,
  profileVersion = 0,
}: {
  account?: AccountRecord
  profile?: NodeProfile | null
  profileVersion?: number
}) {
  const balance = useAccountBalance(account, profile, profileVersion)
  return (
    <div>
      <span data-testid="freshness">{balance.freshness}</span>
      <span data-testid="amount">{balance.amount ?? 'null'}</span>
      <span data-testid="spendable">{balance.spendableAmount ?? 'null'}</span>
      <span data-testid="components">
        {String(balance.componentsKnown)}
      </span>
      <span data-testid="pending">{balance.pending.length}</span>
      <span data-testid="can-prepare">{balance.canPrepare ? 'yes' : 'no'}</span>
      <span data-testid="refreshing">{balance.refreshing ? 'yes' : 'no'}</span>
      <button type="button" onClick={() => void balance.refresh()}>
        Refresh
      </button>
    </div>
  )
}

function renderProbe(
  opened: TestStorage,
  overrides: Partial<AppContextValue> = {},
  account: AccountRecord = ACCOUNT,
  sync = createInMemoryVaultSync(),
  profile: NodeProfile | null = NODE_PROFILE,
  profileVersion = 0,
) {
  const { app } = makeAppContext({
    services: {
      db: opened.db,
      repos: opened.repos,
      vault: {} as unknown as VaultService,
      sync,
    },
    accounts: [ACCOUNT as AccountRecord, SECOND_ACCOUNT],
    selectedAccountId: account.id,
    selectedAccount: account,
    profiles: profile === null ? [] : [profile],
    selectedProfileId: profile?.id ?? null,
    selectedProfile: profile,
    ...overrides,
  })
  return {
    sync,
    app,
    ...render(
      <AppContextHarness value={app}>
        <Probe
          account={account}
          profile={profile}
          profileVersion={profileVersion}
        />
      </AppContextHarness>,
    ),
  }
}

describe('useAccountBalance', () => {
  it('reports unknown instead of zero when no successful read exists', async () => {
    const opened = await storage()
    renderProbe(opened)

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
  })

  it('reports fresh when cache epoch matches and stale otherwise', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache())

    const view = renderProbe(opened)
    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('fresh')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('150')

    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => 0,
    )
    view.unmount()
    renderProbe(opened, { balanceVersion: 1 })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('stale')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('150')
  })

  it('withholds Spendable when migrated components are unknown', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      cache({
        amount: '180',
        spendableAmount: '0',
        componentsKnown: false,
        stale: true,
      }),
    )
    renderProbe(opened)

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('stale')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('180')
    expect(screen.getByTestId('spendable')).toHaveTextContent('null')
    expect(screen.getByTestId('components')).toHaveTextContent('false')
  })

  it('hides legacy unscoped cache rows and mismatched network rows', async () => {
    const unscoped = await storage()
    await unscoped.repos.cache.put(cache({ networkId: undefined }))
    renderProbe(unscoped, { nodeConnection: 'ready' })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
    expect(screen.getByTestId('spendable')).toHaveTextContent('null')
    cleanup()

    const mismatched = await storage()
    await mismatched.repos.cache.put(
      cache({ networkId: 'ff'.repeat(32), amount: '999' }),
    )
    renderProbe(mismatched, { nodeConnection: 'ready' })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
  })

  it('hides a cache row left behind after the same profile ID is rebound to another network', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      cache({ networkId: NETWORK_ID, amount: '500' }),
    )
    renderProbe(
      opened,
      { nodeConnection: 'ready' },
      ACCOUNT,
      createInMemoryVaultSync(),
      REBOUND_PROFILE,
    )

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
    expect(screen.getByTestId('spendable')).toHaveTextContent('null')
  })

  it('shows matching network cache only for a bound profile', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache({ amount: '500' }))
    renderProbe(
      opened,
      { nodeConnection: 'ready' },
      ACCOUNT,
      createInMemoryVaultSync(),
      UNBOUND_PROFILE,
    )

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
    expect(screen.getByTestId('can-prepare')).toHaveTextContent('no')
  })

  it('exposes unresolved payment caveats for the active network only', async () => {
    const opened = await storage()
    const base = {
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0',
      status: 'submitted' as const,
      confirmations: '0',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    }
    await opened.repos.activity.put({
      ...base,
      id: 'activity-matching',
      networkId: NETWORK_ID,
    })
    await opened.repos.activity.put({
      ...base,
      id: 'activity-legacy',
    })
    await opened.repos.activity.put({
      ...base,
      id: 'activity-other-network',
      networkId: 'ff'.repeat(32),
    })
    renderProbe(opened)

    await waitFor(() => {
      expect(screen.getByTestId('pending')).toHaveTextContent('1')
    })
  })

  it('reports unknown while reconciliation is not ready', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache())
    renderProbe(opened, { reconciliationReady: false })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('null')
    expect(screen.getByTestId('can-prepare')).toHaveTextContent('no')
  })

  it.each([
    'checking',
    'syncing',
    'unbound',
    'mismatch',
    'unreachable',
    'incompatible',
  ] as const)(
    'keeps matching values visible as stale and blocks preparation while %s',
    async (state) => {
      const opened = await storage()
      await opened.repos.cache.put(cache({ amount: '150' }))
      renderProbe(opened, { nodeConnection: state })

      await waitFor(() => {
        expect(screen.getByTestId('freshness')).toHaveTextContent('stale')
      })
      expect(screen.getByTestId('amount')).toHaveTextContent('150')
      expect(screen.getByTestId('can-prepare')).toHaveTextContent('no')
    },
  )

  it('allows preparation only for a ready nonsyncing connection with a fresh matching balance', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache({ amount: '150' }))
    renderProbe(opened, { nodeConnection: 'ready' })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('fresh')
    })
    expect(screen.getByTestId('can-prepare')).toHaveTextContent('yes')

    cleanup()
    renderProbe(opened, { nodeConnection: 'ready', nodeSyncing: true })
    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('stale')
    })
    expect(screen.getByTestId('can-prepare')).toHaveTextContent('no')
  })

  it('propagates a non-ready refresh state to the app connection check', async () => {
    const opened = await storage()
    vi.spyOn(HelmClient.prototype, 'getNodeInfo').mockResolvedValue({
      ...INFO,
      network_id: 'ff'.repeat(32),
    })
    const checkConnection = vi.fn(async () => undefined)
    renderProbe(opened, { checkConnection })

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() =>
      expect(checkConnection).toHaveBeenCalledWith(NODE_PROFILE),
    )
  })

  it('keeps matching stale cache visible and blocks preparation when refresh reports syncing', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache({ amount: '150' }))
    vi.spyOn(HelmClient.prototype, 'getNodeInfo').mockResolvedValue({
      ...INFO,
      syncing: true,
    })
    const checkConnection = vi.fn(async () => undefined)
    renderProbe(opened, { nodeConnection: 'ready', checkConnection })

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('fresh')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('stale')
    })
    expect(screen.getByTestId('amount')).toHaveTextContent('150')
    expect(screen.getByTestId('can-prepare')).toHaveTextContent('no')
    expect(checkConnection).toHaveBeenCalledWith(NODE_PROFILE)
  })

  it('posts a cross-tab balance message after a refresh', async () => {
    const opened = await storage()
    vi.spyOn(HelmClient.prototype, 'getNodeInfo').mockResolvedValue(INFO)
    vi.spyOn(HelmClient.prototype, 'getAddressUtxos').mockResolvedValue({
      items: [],
      next_cursor: null,
    })
    const view = renderProbe(opened)
    const post = vi.spyOn(view.sync, 'post')

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'balance',
          accountId: ACCOUNT.id,
          nodeProfileId: NODE_PROFILE.id,
        }),
      )
    })
  })

  it('discards a late refresh response after the profile network changes', async () => {
    const opened = await storage()
    let resolveInfo: ((value: RevisedNodeInfo) => void) | undefined
    const pendingInfo = new Promise<RevisedNodeInfo>((resolve) => {
      resolveInfo = resolve
    })
    vi.spyOn(HelmClient.prototype, 'getNodeInfo').mockReturnValue(pendingInfo)
    const getAddressUtxos = vi
      .spyOn(HelmClient.prototype, 'getAddressUtxos')
      .mockResolvedValue({
        items: [
          {
            id: { tx_hash: '11'.repeat(32), index: 0 },
            output: {
              version: 1,
              amount: 999n,
              data: '00'.repeat(32),
              commitment: ACCOUNT.address,
            },
            spent_in_mempool: false,
            pending: false,
          },
        ],
        next_cursor: null,
      })
    const view = renderProbe(opened, { nodeConnection: 'ready' })
    await waitFor(() => {
      expect(screen.getByTestId('freshness')).toHaveTextContent('unknown')
    })
    await opened.repos.cache.put(
      cache({ networkId: REBOUND_PROFILE.network.networkId, amount: '42' }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(screen.getByTestId('refreshing')).toHaveTextContent('yes')
    })

    const { app: nextApp } = makeAppContext({
      services: {
        db: opened.db,
        repos: opened.repos,
        vault: {} as unknown as VaultService,
        sync: view.sync,
      },
      accounts: [ACCOUNT, SECOND_ACCOUNT],
      selectedAccountId: ACCOUNT.id,
      selectedAccount: ACCOUNT,
      profiles: [REBOUND_PROFILE],
      selectedProfileId: REBOUND_PROFILE.id,
      selectedProfile: REBOUND_PROFILE,
      nodeConnection: 'ready',
    })
    view.rerender(
      <AppContextHarness value={nextApp}>
        <Probe account={ACCOUNT} profile={REBOUND_PROFILE} />
      </AppContextHarness>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('amount')).toHaveTextContent('42')
    })
    await act(async () => {
      resolveInfo?.(INFO)
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByTestId('refreshing')).toHaveTextContent('no')
    })
    expect(getAddressUtxos).not.toHaveBeenCalled()
    expect(screen.getByTestId('amount')).toHaveTextContent('42')
    await expect(
      opened.repos.cache.get(
        ACCOUNT.id,
        NODE_PROFILE.id,
        REBOUND_PROFILE.network.networkId,
      ),
    ).resolves.toMatchObject({ amount: '42' })
  })

  it('clears the refresh spinner when an effect read supersedes it', async () => {
    const opened = await storage()
    let resolveInfo: ((value: RevisedNodeInfo) => void) | undefined
    const pendingInfo = new Promise<RevisedNodeInfo>((resolve) => {
      resolveInfo = resolve
    })
    vi.spyOn(HelmClient.prototype, 'getNodeInfo').mockReturnValue(pendingInfo)
    vi.spyOn(HelmClient.prototype, 'getAddressUtxos').mockResolvedValue({
      items: [],
      next_cursor: null,
    })
    const view = renderProbe(opened)

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(screen.getByTestId('refreshing')).toHaveTextContent('yes')
    })

    const { app: nextApp } = makeAppContext({
      services: {
        db: opened.db,
        repos: opened.repos,
        vault: {} as unknown as VaultService,
        sync: view.sync,
      },
      accounts: [ACCOUNT],
      selectedAccountId: ACCOUNT.id,
      selectedAccount: ACCOUNT,
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
      balanceVersion: 1,
    })
    view.rerender(
      <AppContextHarness value={nextApp}>
        <Probe />
      </AppContextHarness>,
    )
    await act(async () => {
      resolveInfo?.(INFO)
      await pendingInfo.catch(() => undefined)
    })

    await waitFor(() => {
      expect(screen.getByTestId('refreshing')).toHaveTextContent('no')
    })
  })

  it('keeps pending caveats across a remount', async () => {
    const opened = await storage()
    await opened.repos.activity.put({
      id: 'activity-1',
      planFingerprint: 'aa'.repeat(32),
      transactionHash: 'bb'.repeat(32),
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      recipient: 'cc'.repeat(32),
      amount: '100',
      fee: '0',
      status: 'submitted',
      confirmations: '0',
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
    })
    const first = renderProbe(opened)
    await waitFor(() => {
      expect(screen.getByTestId('pending')).toHaveTextContent('1')
    })
    first.unmount()
    renderProbe(opened)
    await waitFor(() => {
      expect(screen.getByTestId('pending')).toHaveTextContent('1')
    })
  })

  it('never shows the previous account balance after an account switch', async () => {
    const opened = await storage()
    await opened.repos.cache.put(cache({ amount: '150' }))
    await opened.repos.cache.put(
      cache({
        accountId: SECOND_ACCOUNT.id,
        amount: '200',
      }),
    )
    const view = renderProbe(opened)
    await waitFor(() => {
      expect(screen.getByTestId('amount')).toHaveTextContent('150')
    })

    const { app: nextApp } = makeAppContext({
      services: {
        db: opened.db,
        repos: opened.repos,
        vault: {} as unknown as VaultService,
        sync: view.sync,
      },
      accounts: [ACCOUNT, SECOND_ACCOUNT],
      selectedAccountId: SECOND_ACCOUNT.id,
      selectedAccount: SECOND_ACCOUNT,
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    })
    view.rerender(
      <AppContextHarness value={nextApp}>
        <Probe account={SECOND_ACCOUNT} />
      </AppContextHarness>,
    )

    expect(screen.getByTestId('amount')).toHaveTextContent('null')
    await waitFor(() => {
      expect(screen.getByTestId('amount')).toHaveTextContent('200')
    })
    expect(screen.queryByText('150')).not.toBeInTheDocument()
  })
})
