import 'fake-indexeddb/auto'

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue, WalletServices } from '../../src/app/appContext'
import { HomeView } from '../../src/features/home/HomeView'
import { HelmClient } from '../../src/lib/helm/client'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import {
  BACKUP_REMINDER_KEY,
  type ActivityRecord,
  type CachedBalance,
} from '../../src/lib/storage/db'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'
import { makeVaultMock, type VaultMock } from '../vault/component-fixtures'
import {
  ACCOUNT,
  NODE_PROFILE,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

const FETCHED_AT = '2026-12-03T12:30:00.000Z'
const REVISION = 'aa'.repeat(32)

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-home-view')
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

function homeServices(
  opened: TestStorage,
  vault: VaultMock = makeVaultMock(),
): WalletServices {
  return {
    db: opened.db,
    repos: opened.repos,
    vault: vault as unknown as VaultService,
    sync: createInMemoryVaultSync(),
  }
}

function homeApp(
  services: WalletServices,
  overrides: Partial<AppContextValue> = {},
): AppContextValue {
  return makeAppContext({
    services,
    vaultStatus: { exists: true, locked: false, accountCount: 1 },
    accounts: [ACCOUNT],
    selectedAccountId: ACCOUNT.id,
    selectedAccount: ACCOUNT,
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    nodeConnection: 'ready',
    ...overrides,
  }).app
}

function renderHome(app: AppContextValue) {
  return render(
    <AppContextHarness value={app}>
      <HomeView />
    </AppContextHarness>,
  )
}

function freshCache(overrides: Partial<CachedBalance> = {}): CachedBalance {
  const amount = overrides.amount ?? '150'
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount,
    spendableAmount: amount,
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    fetchedAt: FETCHED_AT,
    stale: false,
    epoch: 0,
    ...overrides,
  }
}

function activity(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'activity-1',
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
    ...overrides,
  }
}

describe('home view', () => {
  it('refreshes a cached balance automatically when the wallet opens', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache({ amount: '150' }))
    const info: RevisedNodeInfo = {
      status: 'ok',
      syncing: false,
      tip_hash: 'aa'.repeat(32),
      tip_height: 42n,
      network_name: 'testnet',
      network_id: NODE_PROFILE.network.networkId,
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
    const getInfo = vi
      .spyOn(HelmClient.prototype, 'getInfo')
      .mockResolvedValue(info)
    const getAddressUtxos = vi
      .spyOn(HelmClient.prototype, 'getAddressUtxos')
      .mockResolvedValue({
        items: [
          {
            ...makeUtxo(1_234_567n, ACCOUNT.address),
            spent_in_mempool: false,
            pending: false,
          },
        ],
        next_cursor: null,
      })

    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '1.234567',
      ),
    )
    expect(getInfo).toHaveBeenCalled()
    expect(getAddressUtxos).toHaveBeenCalled()
  })

  it('shows a network mismatch warning and keeps the matching stale balance visible', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    renderHome(homeApp(homeServices(opened), { nodeConnection: 'mismatch' }))

    expect(
      await screen.findByText(/different network than this profile expects/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00015',
      ),
    )
    expect(
      within(screen.getByTestId('home-balance-amount')).getByRole('img')
        .className,
    ).toContain('text-warning')
  })

  it('shows an unbound network warning without confirmation', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    renderHome(homeApp(homeServices(opened), { nodeConnection: 'unbound' }))

    expect(
      await screen.findByText(/network is not confirmed/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
  })

  it('never shows a legacy unscoped balance as current', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      freshCache({ networkId: undefined, amount: '150' }),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        /Balance unavailable/i,
      ),
    )
    expect(screen.getByTestId('home-balance-amount')).not.toHaveTextContent(
      '0.00015',
    )
    expect(
      screen.queryByTestId('home-balance-components'),
    ).not.toBeInTheDocument()
  })

  it('shows a syncing banner without hiding matching stale reads', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    renderHome(
      homeApp(homeServices(opened), {
        nodeConnection: 'ready',
        nodeSyncing: true,
      }),
    )

    expect(await screen.findByText(/node is syncing/i)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00015',
      ),
    )
    expect(
      within(screen.getByTestId('home-balance-amount')).getByRole('img')
        .className,
    ).toContain('text-warning')
  })

  it('asks for an account when none is selected', () => {
    const opened = {} as TestStorage
    renderHome(
      homeApp(homeServices(opened), {
        accounts: [],
        selectedAccountId: null,
        selectedAccount: null,
      }),
    )

    expect(
      screen.getByRole('heading', { name: 'Your wallet is ready' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an account' })).toHaveAttribute(
      'href',
      '#/accounts',
    )
  })

  it('shows a loading balance while the first read is pending', async () => {
    const opened = await storage()
    vi.spyOn(opened.repos.cache, 'get').mockReturnValue(
      new Promise<never>(() => undefined),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveAttribute(
        'aria-busy',
        'true',
      ),
    )
    expect(screen.getByText('Spendable balance')).toBeInTheDocument()
  })

  it('shows unknown rather than zero when no successful read exists', async () => {
    const opened = await storage()
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(
        screen.getByTestId('home-balance-amount'),
      ).toHaveTextContent('Balance unavailable'),
    )
    expect(screen.getByTestId('home-balance-amount')).not.toHaveTextContent(
      '0.00',
    )
  })

  it('does not mark a backed-off idle balance as stale inside the slow tier', async () => {
    const opened = await storage()
    // 12 minutes old: longer than the old 3 minute threshold, still inside the
    // 15 minute slow poll step, so a healthy wallet must not look broken.
    await opened.repos.cache.put(
      freshCache({
        amount: '500',
        fetchedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
      }),
    )
    renderHome(homeApp(homeServices(opened)))
    const time = await screen.findByText(/Updated/)
    expect(time.className).not.toContain('text-warning')
  })

  it('marks a balance past the slow-tier window as stale', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      freshCache({
        amount: '500',
        fetchedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
      }),
    )
    renderHome(homeApp(homeServices(opened)))
    const time = await screen.findByText(/Updated/)
    expect(time.className).toContain('text-warning')
  })

  it('shows a fresh balance in ɛ and the exact refresh time on hover', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache({ amount: '1235789' }))
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '1.235789',
      ),
    )
    const time = screen.getByText(/Updated/)
    expect(time).toHaveAttribute('title', expect.stringContaining('2026'))
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()
    expect(screen.queryByText(/units/i)).not.toBeInTheDocument()
  })

  it('leads with Spendable and explains the balance components', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      freshCache({
        amount: '180',
        spendableAmount: '100',
        mempoolSpentAmount: '50',
        unsupportedAmount: '30',
      }),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.0001',
      ),
    )
    const components = screen.getByTestId('home-balance-components')
    expect(components).toHaveTextContent('0.00018')
    expect(components).toHaveTextContent('Committed to pending payments')
    expect(components).toHaveTextContent('0.00005')
    expect(components).toHaveTextContent('cannot spend')
    expect(components).toHaveTextContent('0.00003')
  })

  it('shows a real zero Spendable with a positive Balance', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      freshCache({
        amount: '100',
        spendableAmount: '0',
        unsupportedAmount: '100',
      }),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00',
      ),
    )
    expect(screen.getByTestId('home-balance-components')).toHaveTextContent(
      'cannot spend',
    )
    expect(screen.queryByText('Spendable unavailable')).toBeNull()
  })

  it('shows Spendable unavailable for a migrated cache but keeps the old total', async () => {
    const opened = await storage()
    await opened.repos.cache.put(
      freshCache({
        amount: '150',
        spendableAmount: '0',
        componentsKnown: false,
        stale: true,
      }),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        'Spendable unavailable',
      ),
    )
    expect(screen.getByTestId('home-balance-components')).toHaveTextContent(
      '0.00015',
    )
    expect(screen.getByTestId('home-balance-components')).toHaveTextContent(
      'unavailable until the next refresh',
    )
  })

  it('shows a real zero balance as fresh zero, not unknown', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache({ amount: '0' }))
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00',
      ),
    )
    expect(screen.queryByText('Balance unavailable')).not.toBeInTheDocument()
  })

  it('marks an invalidated balance as amber while keeping the amount', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => Date.parse(FETCHED_AT),
    )
    renderHome(homeApp(homeServices(opened)))

    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00015',
      ),
    )
    expect(
      screen.getByTestId('home-balance-amount').querySelector('.text-warning'),
    ).not.toBeNull()
  })

  it('shows a storage error without turning it into a zero balance', async () => {
    const opened = await storage()
    vi.spyOn(opened.repos.cache, 'get').mockRejectedValue(
      new Error('IndexedDB read failed'),
    )
    renderHome(homeApp(homeServices(opened)))

    expect(await screen.findByText(/IndexedDB read failed/)).toBeInTheDocument()
    expect(screen.getByTestId('home-balance-amount')).not.toHaveTextContent('0.00')
  })

  it('labels a legacy sent row in recent activity as Legacy network', async () => {
    const opened = await storage()
    await opened.repos.activity.put(activity({ id: 'legacy-activity' }))
    renderHome(homeApp(homeServices(opened)))

    expect(await screen.findByText('Legacy network')).toBeInTheDocument()
  })

  it('shows submitted payments as pending and keeps the caveat visible', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    const services = homeServices(opened)
    const view = renderHome(homeApp(services))
    await waitFor(() =>
      expect(screen.getByTestId('home-balance-amount')).toHaveTextContent(
        '0.00015',
      ),
    )

    await opened.repos.activity.putWithBalanceInvalidation(
      activity({ status: 'submitted' }),
      { reason: 'submission', now: () => Date.parse(FETCHED_AT) },
    )
    view.rerender(
      <AppContextHarness
        value={homeApp(services, { balanceVersion: 1, activityVersion: 1 })}
      >
        <HomeView />
      </AppContextHarness>,
    )

    await waitFor(() =>
      expect(screen.getAllByText('Pending').length).toBeGreaterThan(0),
    )
  })

  it('shows a partial activity failure and points at the header refresh', async () => {
    const opened = await storage()
    vi.spyOn(opened.repos.activity, 'list').mockRejectedValue(
      new Error('activity read failed'),
    )
    renderHome(homeApp(homeServices(opened)))

    expect(
      await screen.findByText(/^Activity unavailable\./),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Refresh at the top of the screen to try again/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('shows the backup reminder only while unacknowledged', async () => {
    const opened = await storage()
    const vault = makeVaultMock({
      currentBackupRevision: vi.fn(async () => REVISION),
    })
    const services = homeServices(opened, vault)
    const first = renderHome(homeApp(services))

    expect(
      await screen.findByText('Back up your wallet'),
    ).toBeInTheDocument()

    await opened.repos.settings.put(BACKUP_REMINDER_KEY, {
      version: 1,
      vaultRevision: REVISION,
      acknowledgedAt: '2026-12-03T12:00:00.000Z',
    })
    first.unmount()
    vault.currentBackupRevision.mockClear()
    renderHome(homeApp(services))

    await waitFor(() => {
      expect(vault.currentBackupRevision).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByText('Back up your wallet')).not.toBeInTheDocument()
  })

  it('shows offline state with the last balance and no inline retry', async () => {
    const opened = await storage()
    await opened.repos.cache.put(freshCache())
    renderHome(homeApp(homeServices(opened), { online: false }))

    expect(
      screen.getByText(/You’re offline\. Showing the last known balance\./),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Retry/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Refresh/i })).toBeNull()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()
  })

  it('keeps technical connection details out of Wallet mode', async () => {
    const opened = await storage()
    renderHome(homeApp(homeServices(opened)))

    expect(
      screen.queryByText('Connection and cache details'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Advanced')).not.toBeInTheDocument()
  })

  it('reveals connection details only in Advanced mode', async () => {
    const user = userEvent.setup()
    const opened = await storage()
    renderHome(homeApp(homeServices(opened), { advancedMode: true }))

    await user.click(
      screen.getByText('Connection and cache details'),
    )
    expect(screen.getByText('ready')).toBeInTheDocument()
    expect(screen.getByText(NODE_PROFILE.name)).toBeInTheDocument()
  })

  it('opens the saved address from the balance header', async () => {
    const opened = await storage()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderHome(homeApp(homeServices(opened)))

    const copy = screen.getByRole('button', {
      name: /Copy address/,
    })
    expect(within(copy).getByText(/…/)).toBeInTheDocument()
  })
})
