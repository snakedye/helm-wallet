import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue, MempoolReader } from '../../src/app/appContext'
import { HeaderRefresh } from '../../src/app/AppShell'
import { RefreshProvider } from '../../src/app/RefreshProvider'
import { ActivityView } from '../../src/features/activity/ActivityView'
import { TransactionDetailDialog } from '../../src/features/activity/TransactionDetailDialog'
import type {
  LegacyIncomingObservationMap,
  WalletActivityItem,
} from '../../src/features/activity/useWalletActivity'
import { HelmClient } from '../../src/lib/helm/client'
import type { MempoolEntry } from '../../src/lib/helm/types'
import { readBoundMempool } from '../../src/lib/workflows/mempool'
import {
  INCOMING_ACTIVITY_KEY,
  REVISED_INCOMING_ACTIVITY_KEY,
  type ActivityRecord,
  type ActivityRepository,
  type CachedBalance,
  type SettingsRepository,
  type WalletRepositories,
} from '../../src/lib/storage/db'
import { shortAddress } from '../../src/lib/helm/units'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'
import { ACCOUNT, NODE_PROFILE, ZERO_32, makeUtxo } from '../workflows/fixtures'

function activityRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: 'activity-1',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: 'bb'.repeat(32),
    accountId: 'account-1',
    nodeProfileId: NODE_PROFILE.id,
    recipient: 'cc'.repeat(32),
    amount: '400',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

function makeActivityApp(
  records: ActivityRecord[],
  overrides: Partial<AppContextValue> = {},
  mempool: MempoolReader = { read: vi.fn(async () => []) },
  caches: CachedBalance[] = [],
): AppContextValue {
  const activity = {
    list: vi.fn(async () => records),
  } as unknown as ActivityRepository
  const cache = {
    list: vi.fn(async () => caches),
  }
  const { app } = makeAppContext({
    services: {
      db: {} as IDBDatabase,
      repos: { activity, cache } as unknown as WalletRepositories,
      vault: {} as unknown as VaultService,
      sync: createInMemoryVaultSync(),
      mempool,
    },
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    activityVersion: 1,
    ...overrides,
  })
  return app
}

function renderActivity(app: AppContextValue) {
  return render(
    <AppContextHarness value={app}>
      <ActivityView />
    </AppContextHarness>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('activity view list window', () => {
  it('renders a bounded first page and reveals more on request', async () => {
    const user = userEvent.setup()
    const records = Array.from({ length: 120 }, (_, index) =>
      activityRecord({
        id: `activity-${index.toString().padStart(3, '0')}`,
        transactionHash: index.toString(16).padStart(2, '0').repeat(32),
        createdAt: new Date(Date.now() - index * 60_000).toISOString(),
        updatedAt: new Date(Date.now() - index * 60_000).toISOString(),
      }),
    )
    renderActivity(makeActivityApp(records))

    // 120 rows used to render at once and cost a 319 ms long task on scroll.
    await waitFor(() =>
      expect(screen.getByText(/Showing 50 of 120/)).toBeInTheDocument(),
    )
    const list = screen.getByRole('list')
    expect(within(list).getAllByRole('listitem')).toHaveLength(50)

    await user.click(screen.getByRole('button', { name: /Show 50 more/ }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(100)
    expect(screen.getByText(/Showing 100 of 120/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Show 20 more/ }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(120)
    // Nothing left to reveal, so the control disappears.
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull()
  })
})

describe('activity view', () => {
  it('names the view Activity and shows an empty state', async () => {
    renderActivity(makeActivityApp([]))
    expect(
      await screen.findByRole('heading', { name: 'Activity' }),
    ).toBeInTheDocument()
    expect(screen.getByText('No activity yet')).toBeInTheDocument()
    expect(
      screen.getByText(/Send a payment or share your receive address/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Send ɛ' })).toHaveAttribute(
      'href',
      '#/send',
    )
  })

  it('leads with amount, recipient, relative date, and status', async () => {
    const createdAt = new Date(Date.now() - 60_000).toISOString()
    renderActivity(
      makeActivityApp([
        activityRecord({ createdAt, updatedAt: createdAt }),
      ]),
    )

    expect(await screen.findByText('To cccccc…cccccc')).toBeInTheDocument()
    expect(screen.getByText(/0\.0004/)).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    const time = screen.getByText(/ago|just now/i)
    expect(time).toHaveAttribute('title', expect.stringContaining('2026'))
  })

  it('renders confirmed counts and rejected state without extra pills', async () => {
    renderActivity(
      makeActivityApp([
        activityRecord({
          id: 'confirmed',
          status: 'confirmed',
          confirmations: '2',
        }),
        activityRecord({ id: 'rejected', status: 'rejected' }),
      ]),
    )

    expect(await screen.findByText('Confirmed')).toBeInTheDocument()
    expect(screen.getByText(/2 confirmations/)).toBeInTheDocument()
    expect(screen.getByText('Rejected')).toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
  })

  it('shows orphaned as a canonical-chain warning', async () => {
    renderActivity(
      makeActivityApp([activityRecord({ status: 'orphaned' })]),
    )

    expect(await screen.findByText('Orphaned')).toBeInTheDocument()
    expect(
      screen.getByText(/not on the canonical chain/i),
    ).toBeInTheDocument()
    expect(screen.queryByText('Confirmed')).not.toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
  })

  it('shows a persisted rejection reason after reload', async () => {
    renderActivity(
      makeActivityApp([
        activityRecord({
          status: 'rejected',
          failureCode: 'conflict',
          failureMessage:
            'The node rejected this transaction because it conflicts with 77…',
        }),
      ]),
    )

    expect(
      await screen.findByText(/conflicts with 77/i),
    ).toBeInTheDocument()
  })

  it('warns about an unknown outcome without offering a retry', async () => {
    renderActivity(
      makeActivityApp([activityRecord({ status: 'submission_unknown' })]),
    )

    expect(await screen.findByText('Outcome unknown')).toBeInTheDocument()
    expect(
      screen.getByText(/The service did not confirm this payment/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /retry/i }),
    ).not.toBeInTheDocument()
  })

  it('keeps the hash and node details inside the transaction dialog', async () => {
    const user = userEvent.setup()
    const record = activityRecord()
    renderActivity(makeActivityApp([record], { advancedMode: true }))
    await screen.findByText('To cccccc…cccccc')
    expect(screen.queryByText(record.transactionHash)).not.toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('link', { name: /To cccccc…cccccc/ }),
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText(record.transactionHash)).toBeInTheDocument()
    expect(within(dialog).getByText(NODE_PROFILE.name)).toBeInTheDocument()
  })

  it('opens full transaction details when a row is clicked', async () => {
    const user = userEvent.setup()
    const record = activityRecord({
      status: 'confirmed',
      confirmations: '3',
    })
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', {
        name: /To cccccc…cccccc/,
      }),
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText(record.transactionHash)).toBeInTheDocument()
    expect(within(dialog).getByText(record.recipient)).toBeInTheDocument()
    expect(within(dialog).getByText('Confirmed')).toBeInTheDocument()
    expect(within(dialog).getByText('3')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Copy hash' }),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', {
        name: 'Close transaction details',
      }),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Transaction details' }),
    ).not.toBeInTheDocument()
  })

  it('shows offline and recovered warnings', async () => {
    renderActivity(
      makeActivityApp([activityRecord()], {
        online: false,
        recoveredActivityCount: 2,
      }),
    )

    expect(
      await screen.findByText(/Confirmation checks and balance refresh are paused/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/interrupted payments were/i),
    ).toBeInTheDocument()
  })

  it('reloads when the activity revision changes and announces confirmation', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([activityRecord({ status: 'submitted' })])
      .mockResolvedValueOnce([
        activityRecord({ status: 'confirmed', confirmations: '1' }),
      ])
    const activity = { list } as unknown as ActivityRepository
    const { app } = makeAppContext({
      services: {
        db: {} as IDBDatabase,
        repos: { activity } as unknown as WalletRepositories,
        vault: {} as unknown as VaultService,
        sync: createInMemoryVaultSync(),
      },
      profiles: [NODE_PROFILE],
      activityVersion: 1,
    })
    const view = renderActivity(app)
    await screen.findByText('Pending')

    view.rerender(
      <AppContextHarness value={{ ...app, activityVersion: 2 }}>
        <ActivityView />
      </AppContextHarness>,
    )

    await waitFor(() =>
      expect(screen.getByText('Confirmed')).toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Payment confirmed.'),
    )
  })

  it('shows a local read failure without crashing', async () => {
    const activity = {
      list: vi.fn(async () => {
        throw new Error('read failed')
      }),
    } as unknown as ActivityRepository
    const { app } = makeAppContext({
      services: {
        db: {} as IDBDatabase,
        repos: { activity } as unknown as WalletRepositories,
        vault: {} as unknown as VaultService,
        sync: createInMemoryVaultSync(),
      },
      activityVersion: 1,
    })
    renderActivity(app)

    expect(
      await screen.findByText(/^Activity could not be read from this browser\./),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Refresh at the top of the screen to try again/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

function makeIncomingApp({
  records = [],
  balances = [],
  settings = {
    get: vi.fn(async () => undefined),
    put: vi.fn(async () => undefined),
  } as unknown as SettingsRepository,
}: {
  records?: ActivityRecord[]
  balances?: CachedBalance[]
  settings?: SettingsRepository
}): AppContextValue {
  const activity = {
    list: vi.fn(async () => records),
  } as unknown as ActivityRepository
  const cache = {
    list: vi.fn(async () => balances),
  }
  const { app } = makeAppContext({
    services: {
      db: {} as IDBDatabase,
      repos: {
        activity,
        cache,
        settings,
      } as unknown as WalletRepositories,
      vault: {} as unknown as VaultService,
      sync: createInMemoryVaultSync(),
    },
    accounts: [ACCOUNT],
    selectedAccountId: ACCOUNT.id,
    selectedAccount: ACCOUNT,
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    activityVersion: 1,
  })
  return app
}

function incomingBalance(
  amount: bigint,
  txByte = '55',
): CachedBalance {
  const utxo = makeUtxo(amount, ACCOUNT.address, txByte)
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount: amount.toString(),
    spendableAmount: amount.toString(),
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [utxo],
    ownedV1Outpoints: [utxo.id],
    fetchedAt: '2026-12-03T12:00:00.000Z',
    stale: false,
    epoch: 0,
  }
}

describe('mempool activity', () => {
  it('shows an unconfirmed incoming transaction as pending', async () => {
    const mempool: MempoolReader = {
      read: vi.fn(async () => [
        {
          transaction: {
            inputs: [],
            outputs: [
              {
                version: 1 as const,
                amount: 500n,
                data: ZERO_32,
                commitment: ACCOUNT.address,
              },
            ],
          },
          fee: 2n,
        },
      ]),
    }

    renderActivity(
      makeActivityApp([], {
        accounts: [ACCOUNT],
        selectedAccountId: ACCOUNT.id,
        selectedAccount: ACCOUNT,
      }, mempool),
    )

    expect(
      await screen.findByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
    expect(screen.getByText('In mempool')).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByText(/0\.0005/)).toBeInTheDocument()
    expect(
      screen.getByText('1 received · 0 sent · 1 pending'),
    ).toBeInTheDocument()
    expect(mempool.read).toHaveBeenCalledWith(
      NODE_PROFILE,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('shows an unconfirmed outgoing transaction from the account key', async () => {
    const recipient = 'cc'.repeat(32)
    const mempool: MempoolReader = {
      read: vi.fn(async () => [
        {
          transaction: {
            inputs: [
              {
                output_id: { tx_hash: '11'.repeat(32), index: 0 },
                public_key: ACCOUNT.publicKeyHex,
                witness: '',
                signature: '22'.repeat(64),
              },
            ],
            outputs: [
              {
                version: 1 as const,
                amount: 400n,
                data: ZERO_32,
                commitment: recipient,
              },
              {
                version: 1 as const,
                amount: 100n,
                data: ZERO_32,
                commitment: ACCOUNT.address,
              },
            ],
          },
          fee: 3n,
        },
      ]),
    }

    const ownedCache: CachedBalance = {
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '0',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      ownedV1Outpoints: [{ tx_hash: '11'.repeat(32), index: 0 }],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    }
    renderActivity(
      makeActivityApp(
        [],
        {
          accounts: [ACCOUNT],
          selectedAccountId: ACCOUNT.id,
          selectedAccount: ACCOUNT,
          advancedMode: true,
        },
        mempool,
        [ownedCache],
      ),
    )

    expect(
      await screen.findByText(`To ${shortAddress(recipient)}`),
    ).toBeInTheDocument()
    expect(screen.getByText('In mempool')).toBeInTheDocument()
    expect(screen.getByText(/0\.0004/)).toBeInTheDocument()
    expect(screen.getByText('0 received · 1 sent · 1 pending')).toBeInTheDocument()
  })

  it('keeps local activity visible when the mempool cannot be read', async () => {
    const mempool: MempoolReader = {
      read: vi.fn(async () => {
        throw new Error('node unavailable')
      }),
    }

    renderActivity(
      makeActivityApp(
        [activityRecord()],
        {
          accounts: [ACCOUNT],
          selectedAccountId: ACCOUNT.id,
          selectedAccount: ACCOUNT,
        },
        mempool,
      ),
    )

    expect(await screen.findByText(/To cccccc/)).toBeInTheDocument()
    expect(
      screen.getByText(/Some pending transactions could not be checked/i),
    ).toBeInTheDocument()
  })

  it('probes /info before reading the mempool and shows matching pending items', async () => {
    const paths: string[] = []
    const handler = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      paths.push(path)
      if (path === '/api/helm/info') {
        return infoResponse()
      }
      expect(path).toBe('/api/helm/mempool')
      return new Response(
        JSON.stringify([
          {
            transaction: {
              inputs: [],
              outputs: [
                {
                  version: 1,
                  amount: 500,
                  data: ZERO_32,
                  commitment: ACCOUNT.address,
                },
              ],
            },
            fee: 0,
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', handler)
    const mempool: MempoolReader = {
      read: (profile, options) =>
        readBoundMempool(
          new HelmClient({ nodeUrl: profile.baseUrl }),
          profile,
          options,
        ),
    }

    renderActivity(
      makeActivityApp(
        [],
        {
          accounts: [ACCOUNT],
          selectedAccountId: ACCOUNT.id,
          selectedAccount: ACCOUNT,
        },
        mempool,
      ),
    )

    expect(
      await screen.findByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
    expect(screen.getByText('In mempool')).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info', '/api/helm/mempool'])
  })

  it('drops wrong-network pending items when the live /info probe mismatches', async () => {
    const paths: string[] = []
    const handler = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      paths.push(path)
      if (path === '/api/helm/info') {
        return infoResponse({ network_id: 'ff'.repeat(32) })
      }
      throw new Error(`unexpected request ${path}`)
    })
    vi.stubGlobal('fetch', handler)
    const mempool: MempoolReader = {
      read: (profile, options) =>
        readBoundMempool(
          new HelmClient({ nodeUrl: profile.baseUrl }),
          profile,
          options,
        ),
    }

    renderActivity(
      makeActivityApp(
        [activityRecord()],
        {
          accounts: [ACCOUNT],
          selectedAccountId: ACCOUNT.id,
          selectedAccount: ACCOUNT,
        },
        mempool,
      ),
    )

    expect(await screen.findByText(/To cccccc/)).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info'])
    expect(screen.queryByText('In mempool')).not.toBeInTheDocument()
    expect(
      screen.getByText(/Some pending transactions could not be checked/i),
    ).toBeInTheDocument()
  })

  it('discards a late mempool result from a previous network scope', async () => {
    const oldProfile = {
      ...NODE_PROFILE,
      id: 'node-old',
      baseUrl: 'http://127.0.0.1:4444',
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    }
    const newProfile = {
      ...NODE_PROFILE,
      id: 'node-new',
      baseUrl: 'http://127.0.0.1:5555',
    }
    let resolveOld: (entries: MempoolEntry[]) => void = () => undefined
    const oldPromise = new Promise<MempoolEntry[]>((resolve) => {
      resolveOld = resolve
    })
    const read = vi.fn(
      (profile: { id: string }): Promise<MempoolEntry[]> =>
        profile.id === oldProfile.id
          ? oldPromise
          : Promise.resolve([
              {
                transaction: {
                  inputs: [],
                  outputs: [
                    {
                      version: 1 as const,
                      amount: 5_000_000n,
                      data: ZERO_32,
                      commitment: ACCOUNT.address,
                    },
                  ],
                },
                fee: 2n,
              },
            ]),
    )
    const mempool: MempoolReader = { read }
    const appOld = makeActivityApp(
      [],
      {
        accounts: [ACCOUNT],
        selectedAccountId: ACCOUNT.id,
        selectedAccount: ACCOUNT,
        profiles: [oldProfile],
        selectedProfileId: oldProfile.id,
        selectedProfile: oldProfile,
      },
      mempool,
    )
    const appNew = makeActivityApp(
      [],
      {
        accounts: [ACCOUNT],
        selectedAccountId: ACCOUNT.id,
        selectedAccount: ACCOUNT,
        profiles: [newProfile],
        selectedProfileId: newProfile.id,
        selectedProfile: newProfile,
      },
      mempool,
    )

    const view = renderActivity(appOld)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    view.rerender(
      <AppContextHarness value={appNew}>
        <ActivityView />
      </AppContextHarness>,
    )
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await screen.findByRole('img', { name: '+5.00 helm' })

    resolveOld([
      {
        transaction: {
          inputs: [],
          outputs: [
            {
              version: 1,
              amount: 7_000_000n,
              data: ZERO_32,
              commitment: ACCOUNT.address,
            },
          ],
        },
        fee: 2n,
      },
    ])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('img', { name: '+7.00 helm' })).toBeNull()
    expect(screen.getByRole('img', { name: '+5.00 helm' })).toBeInTheDocument()
  })
})

describe('incoming activity', () => {
  it('shows received funds with a first-seen time', async () => {
    renderActivity(makeIncomingApp({ balances: [incomingBalance(5_000_000n)] }))

    expect(
      await screen.findByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: '+5.00 helm' }),
    ).toBeInTheDocument()
    expect(screen.getByText('In balance')).toBeInTheDocument()
    expect(screen.getByText(/First seen/i)).toBeInTheDocument()
    expect(screen.queryByText(/^To /)).not.toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
  })

  it('keeps a received output after it is spent', async () => {
    const stored = new Map<string, unknown>()
    const settings = {
      get: vi.fn(async (key: string) => stored.get(key)),
      put: vi.fn(async (key: string, value: unknown) => {
        stored.set(key, value)
      }),
    } as unknown as SettingsRepository

    const first = renderActivity(
      makeIncomingApp({
        balances: [incomingBalance(5_000_000n)],
        settings,
      }),
    )
    await screen.findByText('In balance')
    first.unmount()

    renderActivity(makeIncomingApp({ balances: [], settings }))
    expect(await screen.findByText('Spent')).toBeInTheDocument()
    expect(screen.getByText(`Received into ${ACCOUNT.name}`)).toBeInTheDocument()
  })

  it('does not count change from this wallet as income', async () => {
    const txHash = '55'.repeat(32)
    renderActivity(
      makeIncomingApp({
        records: [
          activityRecord({
            id: 'sent-change',
            transactionHash: txHash,
            recipient: 'cc'.repeat(32),
            networkId: NODE_PROFILE.network.networkId,
          }),
        ],
        balances: [
          {
            ...incomingBalance(5_000_000n),
            utxos: [makeUtxo(5_000_000n, ACCOUNT.address, '55', 1)],
          },
        ],
      }),
    )

    expect(
      await screen.findByText(`To ${shortAddress('cc'.repeat(32))}`),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Received into/i)).not.toBeInTheDocument()
  })

  it('renders legacy v1 observations as Legacy network history without rewriting them', async () => {
    const user = userEvent.setup()
    const legacy: LegacyIncomingObservationMap = {
      [`${ACCOUNT.id}|${'55'.repeat(32)}:0`]: {
        accountId: ACCOUNT.id,
        accountAddress: ACCOUNT.address,
        txHash: '55'.repeat(32),
        outputIndex: 0,
        amount: '5000000',
        firstSeenAt: '2026-12-02T12:00:00.000Z',
      },
    }
    const put = vi.fn(async () => undefined)
    const get = vi.fn(async (key: string) =>
      key === INCOMING_ACTIVITY_KEY ? legacy : undefined,
    )
    const settings = { get, put } as unknown as SettingsRepository

    renderActivity(makeIncomingApp({ balances: [], settings }))

    expect(
      await screen.findByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
    expect(screen.getByText('Legacy network')).toBeInTheDocument()
    expect(screen.queryByText('In balance')).not.toBeInTheDocument()
    expect(screen.queryByText('Spent')).not.toBeInTheDocument()
    expect(get).toHaveBeenCalledWith(REVISED_INCOMING_ACTIVITY_KEY)
    expect(put).not.toHaveBeenCalledWith(
      INCOMING_ACTIVITY_KEY,
      expect.anything(),
    )

    await user.click(
      screen.getByRole('link', { name: /Received into/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText('Legacy network')).toBeInTheDocument()
    expect(within(dialog).queryByText('In balance')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Spent')).not.toBeInTheDocument()
    expect(
      within(dialog).queryByText(/credited work|settlement/i),
    ).not.toBeInTheDocument()
  })
})

const REVISED_TX = 'bb'.repeat(32)
const CREDITED_WORK =
  '123456789012345678901234567890123456789012345678901234567890'

function revisedRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return activityRecord({
    networkId: NODE_PROFILE.network.networkId,
    transactionHash: REVISED_TX,
    ...overrides,
  })
}

function revisedItem(record: ActivityRecord): WalletActivityItem {
  return {
    kind: 'sent',
    id: `sent|${record.id}`,
    at: record.createdAt,
    record,
  }
}

function settlementResponse(
  txHash: string,
  overrides: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({
      tx_hash: txHash,
      canonical: true,
      block_hash: 'dd'.repeat(32),
      confirmations: 5,
      credited_work: CREDITED_WORK,
      included_height: 12,
      ...overrides,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function infoResponse(overrides: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      status: 'ok',
      syncing: false,
      tip_hash: 'aa'.repeat(32),
      tip_height: 42,
      network_name: 'helm-wallet',
      network_id: NODE_PROFILE.network.networkId,
      genesis_hash: NODE_PROFILE.network.genesisHash,
      initial_supply: '1000000000',
      cumulative_work: '0',
      tip_solved_difficulty: 0,
      tip_announced_difficulty: 4,
      locked_supply: '0',
      outside_pool: '0',
      historical_available_supply: '0',
      public_key: 'bb'.repeat(32),
      peers: [],
      ...overrides,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function settlementFetch(
  txHash: string,
  responder: () => Response | Promise<Response>,
  expectedBaseUrl: string = NODE_PROFILE.baseUrl,
) {
  const settlement = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        `/api/helm/transactions/${txHash}/settlement`,
      )
      expect(init?.method).toBe('GET')
      expect(new Headers(init?.headers ?? {}).get('X-Helm-Node-URL')).toBe(
        expectedBaseUrl,
      )
      return responder()
    },
  )
  const info = vi.fn(async () => infoResponse())
  const handler = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers ?? {}).get('X-Helm-Node-URL')).toBe(
        expectedBaseUrl,
      )
      if (String(input) === '/api/helm/info') {
        return info()
      }
      return settlement(input, init)
    },
  )
  vi.stubGlobal('fetch', handler)
  return Object.assign(settlement, { info })
}

describe('legacy activity labeling', () => {
  it('labels a legacy sent record and leaves its details without live settlement controls', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const record = activityRecord({ networkId: undefined })

    renderActivity(makeActivityApp([record]))

    expect(await screen.findByText('Legacy network')).toBeInTheDocument()
    await user.click(
      screen.getByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText('Legacy network')).toBeInTheDocument()
    expect(
      within(dialog).queryByText(/credited work|settlement/i),
    ).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('transaction detail settlement', () => {
  it('requests canonical settlement once on open and shows exact credited work with confirmations', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(within(dialog).getByText('Confirmations')).toBeInTheDocument()
    expect(within(dialog).getByText('5')).toBeInTheDocument()
    expect(within(dialog).getByText('Credited work')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('requests settlement once under StrictMode', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeActivityApp([record])
    render(
      <StrictMode>
        <AppContextHarness value={app}>
          <ActivityView />
        </AppContextHarness>
      </StrictMode>,
    )

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    expect(
      await within(
        screen.getByRole('dialog', { name: 'Transaction details' }),
      ).findByText(CREDITED_WORK),
    ).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.info).toHaveBeenCalledTimes(1)
  })

  it('shows settlement checking while the request is pending', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    let release!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      release = resolve
    })
    settlementFetch(REVISED_TX, () => pending)
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText(/checking/i)).toBeInTheDocument()
    release(settlementResponse(REVISED_TX))
    expect(await within(dialog).findByText(CREDITED_WORK)).toBeInTheDocument()
  })

  it('shows credited work from settlement for a revised incoming observation', async () => {
    const user = userEvent.setup()
    const txHash = '55'.repeat(32)
    const fetchMock = settlementFetch(txHash, () =>
      settlementResponse(txHash, {
        confirmations: 7,
        credited_work: CREDITED_WORK,
      }),
    )
    renderActivity(
      makeIncomingApp({ balances: [incomingBalance(5_000_000n)] }),
    )

    await user.click(
      await screen.findByRole('link', { name: /Received into/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(within(dialog).getByText('7')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('requests settlement once under StrictMode when mounted open', async () => {
    const record = revisedRecord()
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    render(
      <StrictMode>
        <AppContextHarness value={app}>
          <TransactionDetailDialog
            item={revisedItem(record)}
            onClose={vi.fn()}
          />
        </AppContextHarness>
      </StrictMode>,
    )

    expect(
      await within(
        screen.getByRole('dialog', { name: 'Transaction details' }),
      ).findByText(CREDITED_WORK),
    ).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.info).toHaveBeenCalledTimes(1)
  })

  it('leaves credited work unavailable without requesting when the originating profile is unbound', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const record = revisedRecord()
    const unbound = { ...NODE_PROFILE, network: undefined }
    renderActivity(
      makeActivityApp([record], {
        profiles: [unbound],
        selectedProfileId: unbound.id,
        selectedProfile: unbound,
      }),
    )

    await userEvent.setup().click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('probes /info before settlement and makes zero settlement requests on mismatch', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    const paths: string[] = []
    const handler = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      paths.push(path)
      if (path === '/api/helm/info') {
        return infoResponse({ network_id: 'ff'.repeat(32) })
      }
      throw new Error(`unexpected request ${path}`)
    })
    vi.stubGlobal('fetch', handler)
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText('Unavailable')).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info'])
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('leaves credited work unavailable without settlement when /info is unreachable', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    const paths: string[] = []
    const handler = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      paths.push(path)
      if (path === '/api/helm/info') {
        throw new TypeError('network down')
      }
      throw new Error(`unexpected request ${path}`)
    })
    vi.stubGlobal('fetch', handler)
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText('Unavailable')).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info'])
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending /info settlement probe on close without requesting settlement', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    let release!: (response: Response) => void
    let infoSignal: AbortSignal | null | undefined
    const paths: string[] = []
    const handler = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        paths.push(path)
        if (path === '/api/helm/info') {
          infoSignal = init?.signal
          return new Promise<Response>((resolve) => {
            release = resolve
          })
        }
        throw new Error(`unexpected request ${path}`)
      },
    )
    vi.stubGlobal('fetch', handler)
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    await user.click(
      screen.getByRole('button', { name: 'Close transaction details' }),
    )
    expect(infoSignal?.aborted).toBe(true)
    release(infoResponse())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(paths).toEqual(['/api/helm/info'])
    expect(
      screen.queryByRole('dialog', { name: 'Transaction details' }),
    ).not.toBeInTheDocument()
  })

  it('targets the originating bound profile rather than the selected profile', async () => {
    const user = userEvent.setup()
    const originating = {
      ...NODE_PROFILE,
      id: 'node-origin',
      name: 'Origin node',
      baseUrl: 'http://127.0.0.1:4444',
      dedicated: false,
    }
    const selected = {
      ...NODE_PROFILE,
      id: 'node-selected',
      name: 'Selected node',
      baseUrl: 'http://127.0.0.1:5555',
      dedicated: false,
    }
    const record = revisedRecord({ nodeProfileId: originating.id })
    const fetchMock = settlementFetch(
      REVISED_TX,
      () => settlementResponse(REVISED_TX),
      originating.baseUrl,
    )
    renderActivity(
      makeActivityApp([record], {
        profiles: [originating, selected],
        selectedProfileId: selected.id,
        selectedProfile: selected,
      }),
    )

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(await within(dialog).findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'deleted',
      (record: ActivityRecord) => ({
        profiles: [{ ...NODE_PROFILE, id: 'node-other' }],
        selectedProfileId: 'node-other',
        selectedProfile: { ...NODE_PROFILE, id: 'node-other' },
        record,
      }),
    ],
    [
      'rebound',
      (record: ActivityRecord) => {
        const rebound = {
          ...NODE_PROFILE,
          id: record.nodeProfileId,
          network: {
            networkId: 'cc'.repeat(32),
            genesisHash: NODE_PROFILE.network.genesisHash,
          },
        }
        return {
          profiles: [rebound],
          selectedProfileId: rebound.id,
          selectedProfile: rebound,
          record,
        }
      },
    ] as const,
  ])(
    'requests nothing when the originating profile is %s',
    async (_name, buildCase) => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      const record = revisedRecord({ nodeProfileId: 'node-origin' })
      const testCase = buildCase(record)
      renderActivity(
        makeActivityApp([testCase.record], {
          profiles: testCase.profiles,
          selectedProfileId: testCase.selectedProfileId,
          selectedProfile: testCase.selectedProfile,
        }),
      )

      await userEvent.setup().click(
        await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
      )
      const dialog = screen.getByRole('dialog', {
        name: 'Transaction details',
      })
      expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('keeps displayed canonical settlement when lifecycle confirmations advance', async () => {
    const record = revisedRecord({ status: 'confirmed', confirmations: '2' })
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

    view.rerender(
      <AppContextHarness value={app}>
        <TransactionDetailDialog
          item={revisedItem(
            revisedRecord({
              status: 'confirmed',
              confirmations: '6',
              updatedAt: '2026-12-02T12:00:00.000Z',
            }),
          )}
          onClose={onClose}
        />
      </AppContextHarness>,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText(CREDITED_WORK)).toBeInTheDocument()
    expect(within(dialog).getByText('5')).toBeInTheDocument()
    expect(within(dialog).queryByText('Unavailable')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('clears displayed canonical settlement when confirmations decrease while confirmed', async () => {
    const record = revisedRecord({ status: 'confirmed', confirmations: '4' })
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

    view.rerender(
      <AppContextHarness value={app}>
        <TransactionDetailDialog
          item={revisedItem(
            revisedRecord({
              status: 'confirmed',
              confirmations: '2',
              updatedAt: '2026-12-02T12:00:00.000Z',
            }),
          )}
          onClose={onClose}
        />
      </AppContextHarness>,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/confirmation count went down/i),
    ).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('clears displayed canonical settlement when a reorg warning appears', async () => {
    const record = revisedRecord({ status: 'confirmed', confirmations: '4' })
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

    view.rerender(
      <AppContextHarness value={{ ...app, reorgWarningIds: [record.id] }}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/confirmation count went down/i),
    ).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps displayed canonical settlement when an unrelated profile version changes', async () => {
    const record = revisedRecord({ status: 'confirmed', confirmations: '2' })
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

    view.rerender(
      <AppContextHarness value={{ ...app, profileVersion: 7 }}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).getByText(CREDITED_WORK)).toBeInTheDocument()
    expect(within(dialog).queryByText('Unavailable')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'pending',
      () =>
        settlementResponse(REVISED_TX, {
          canonical: false,
          block_hash: null,
          included_height: null,
          confirmations: 0,
          credited_work: '0',
        }),
      /unavailable/i,
    ],
    [
      'orphaned',
      () =>
        settlementResponse(REVISED_TX, {
          canonical: false,
          block_hash: 'ee'.repeat(32),
          included_height: 4,
          confirmations: 0,
          credited_work: '0',
        }),
      /unavailable/i,
    ],
    [
      'missing',
      () =>
        new Response(
          JSON.stringify({
            code: 'transaction_not_found',
            message: 'transaction_not_found',
            details: null,
            request_id: '',
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
      /unavailable/i,
    ],
    [
      'failed',
      () => new Response('settlement exploded', { status: 500 }),
      /unavailable/i,
    ],
  ])(
    'leaves credited work unavailable for a %s settlement',
    async (_name, responder, expected) => {
      const user = userEvent.setup()
      const record = revisedRecord()
      settlementFetch(REVISED_TX, responder)
      renderActivity(makeActivityApp([record]))

      await user.click(
        await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
      )
      const dialog = screen.getByRole('dialog', {
        name: 'Transaction details',
      })
      expect(within(dialog).getByText('Credited work')).toBeInTheDocument()
      expect(await within(dialog).findByText(expected)).toBeInTheDocument()
      expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
      expect(
        within(dialog).queryByText(/settlement exploded|transaction_not_found/),
      ).not.toBeInTheDocument()
    },
  )

  it('cancels and ignores a settlement reply after the dialog closes', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    let release!: (response: Response) => void
    let signal: AbortSignal | null | undefined
    const settlement = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      },
    )
    const handler = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/helm/info') {
        return infoResponse()
      }
      return settlement(input, init)
    })
    vi.stubGlobal('fetch', handler)
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    await waitFor(() => expect(settlement).toHaveBeenCalledTimes(1))
    await user.click(
      screen.getByRole('button', { name: 'Close transaction details' }),
    )
    expect(signal?.aborted).toBe(true)
    release(settlementResponse(REVISED_TX))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      screen.queryByRole('dialog', { name: 'Transaction details' }),
    ).not.toBeInTheDocument()
  })

  it('ignores a settlement reply after the originating profile scope changes', async () => {
    const user = userEvent.setup()
    const record = revisedRecord()
    let release!: (response: Response) => void
    let signal: AbortSignal | null | undefined
    const settlement = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      },
    )
    const handler = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/helm/info') {
        return infoResponse()
      }
      return settlement(input, init)
    })
    vi.stubGlobal('fetch', handler)
    const app = makeActivityApp([record])
    const view = renderActivity(app)

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    await waitFor(() => expect(settlement).toHaveBeenCalledTimes(1))
    const changedProfile = {
      ...NODE_PROFILE,
      baseUrl: 'http://127.0.0.1:4444',
    }
    view.rerender(
      <AppContextHarness
        value={{
          ...app,
          profiles: [changedProfile],
          selectedProfile: changedProfile,
        }}
      >
        <ActivityView />
      </AppContextHarness>,
    )
    await waitFor(() => expect(signal?.aborted).toBe(true))
    release(settlementResponse(REVISED_TX))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    expect(settlement).toHaveBeenCalledTimes(1)
  })

  it('clears displayed canonical settlement after a conflicting status update', async () => {
    const record = revisedRecord({ status: 'confirmed', confirmations: '2' })
    const fetchMock = settlementFetch(REVISED_TX, () =>
      settlementResponse(REVISED_TX),
    )
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

    view.rerender(
      <AppContextHarness value={app}>
        <TransactionDetailDialog
          item={revisedItem(
            revisedRecord({
              status: 'orphaned',
              confirmations: '0',
              updatedAt: '2026-12-02T12:00:00.000Z',
            }),
          )}
          onClose={onClose}
        />
      </AppContextHarness>,
    )

    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('ignores an old settlement reply after a conflicting status update', async () => {
    const record = revisedRecord({ status: 'submitted' })
    let release!: (response: Response) => void
    let signal: AbortSignal | null | undefined
    const settlement = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      },
    )
    const handler = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/helm/info') {
        return infoResponse()
      }
      return settlement(input, init)
    })
    vi.stubGlobal('fetch', handler)
    const app = makeAppContext({
      profiles: [NODE_PROFILE],
      selectedProfileId: NODE_PROFILE.id,
      selectedProfile: NODE_PROFILE,
    }).app
    const onClose = vi.fn()
    const view = render(
      <AppContextHarness value={app}>
        <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
      </AppContextHarness>,
    )
    await waitFor(() => expect(settlement).toHaveBeenCalledTimes(1))

    view.rerender(
      <AppContextHarness value={app}>
        <TransactionDetailDialog
          item={revisedItem(
            revisedRecord({
              status: 'orphaned',
              confirmations: '0',
              updatedAt: '2026-12-02T12:00:00.000Z',
            }),
          )}
          onClose={onClose}
        />
      </AppContextHarness>,
    )
    await waitFor(() => expect(signal?.aborted).toBe(true))
    release(settlementResponse(REVISED_TX))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const dialog = screen.getByRole('dialog', {
      name: 'Transaction details',
    })
    expect(within(dialog).queryByText(CREDITED_WORK)).not.toBeInTheDocument()
    expect(within(dialog).getByText('Unavailable')).toBeInTheDocument()
    expect(settlement).toHaveBeenCalledTimes(1)
  })
})

describe('activity refresh', () => {
  it('rechecks the selected profile connection when refreshing activity', async () => {
    const user = userEvent.setup()
    const checkConnection = vi.fn(async () => undefined)
    const app = makeActivityApp([], { checkConnection })
    render(
      <AppContextHarness value={app}>
        <RefreshProvider>
          <HeaderRefresh view="activity" online connection="ready" />
          <ActivityView />
        </RefreshProvider>
      </AppContextHarness>,
    )

    await user.click(
      await screen.findByRole('button', { name: 'Refresh activity' }),
    )

    await waitFor(() =>
      expect(checkConnection).toHaveBeenCalledWith(NODE_PROFILE),
    )
  })
})
