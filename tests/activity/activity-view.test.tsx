import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import type { AppContextValue, MempoolReader } from '../../src/app/appContext'
import { ActivityView } from '../../src/features/activity/ActivityView'
import type { LegacyIncomingObservationMap } from '../../src/features/activity/useWalletActivity'
import type { MempoolEntry } from '../../src/lib/helm/types'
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
      screen.getByText(/Money you send and receive/i),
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
  })
})
