import { StrictMode, type ReactNode } from 'react'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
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
import type { Input, MempoolEntry } from '../../src/lib/helm/types'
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
import { cachedBalance, wireInfo } from '../fixtures/wallet'
import { ACCOUNT, NODE_PROFILE, ZERO_32, makeUtxo } from '../workflows/fixtures'

const REVISED_TX = 'bb'.repeat(32)
const CREDITED_WORK =
  '123456789012345678901234567890123456789012345678901234567890'
const UPDATED_AT = '2026-12-02T12:00:00.000Z'
const ACCOUNT_CONTEXT: Partial<AppContextValue> = {
  accounts: [ACCOUNT],
  selectedAccountId: ACCOUNT.id,
  selectedAccount: ACCOUNT,
}

function activityRecord(o: Partial<ActivityRecord> = {}): ActivityRecord {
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
    ...o,
  }
}

const revisedRecord = (o: Partial<ActivityRecord> = {}): ActivityRecord =>
  activityRecord({
    networkId: NODE_PROFILE.network.networkId,
    transactionHash: REVISED_TX,
    ...o,
  })
const revisedItem = (record: ActivityRecord): WalletActivityItem => ({
  kind: 'sent',
  id: `sent|${record.id}`,
  at: record.createdAt,
  record,
})
const profileWith = (o: Partial<typeof NODE_PROFILE>) => ({
  ...NODE_PROFILE,
  ...o,
})
const profileContext = (
  profile: typeof NODE_PROFILE,
): Partial<AppContextValue> => ({
  profiles: [profile],
  selectedProfileId: profile.id,
  selectedProfile: profile,
})
const boundApp = () =>
  makeAppContext({
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
  }).app

function makeActivityApp(
  records: ActivityRecord[],
  overrides: Partial<AppContextValue> = {},
  mempool: MempoolReader = { read: vi.fn(async () => []) },
  caches: CachedBalance[] = [],
): AppContextValue {
  const activity = {
    list: vi.fn(async () => records),
  } as unknown as ActivityRepository
  const cache = { list: vi.fn(async () => caches) }
  return makeAppContext({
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
  }).app
}

function makeListApp(
  list: ActivityRepository['list'],
  overrides: Partial<AppContextValue> = {},
): AppContextValue {
  const activity = { list } as unknown as ActivityRepository
  return makeAppContext({
    services: {
      db: {} as IDBDatabase,
      repos: { activity } as unknown as WalletRepositories,
      vault: {} as unknown as VaultService,
      sync: createInMemoryVaultSync(),
    },
    ...overrides,
  }).app
}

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
} = {}) {
  const activity = {
    list: vi.fn(async () => records),
  } as unknown as ActivityRepository
  const cache = { list: vi.fn(async () => balances) }
  return makeAppContext({
    services: {
      db: {} as IDBDatabase,
      repos: { activity, cache, settings } as unknown as WalletRepositories,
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
  }).app
}

const activityTree = (app: AppContextValue) => (
  <AppContextHarness value={app}>
    <ActivityView />
  </AppContextHarness>
)
const detailTree = (
  app: AppContextValue,
  record: ActivityRecord,
  onClose = vi.fn(),
) => (
  <AppContextHarness value={app}>
    <TransactionDetailDialog item={revisedItem(record)} onClose={onClose} />
  </AppContextHarness>
)
const renderActivity = (app: AppContextValue) => render(activityTree(app))
const rerenderActivity = (
  view: ReturnType<typeof render>,
  app: AppContextValue,
) => view.rerender(activityTree(app))
const renderStrict = (node: ReactNode) =>
  render(<StrictMode>{node}</StrictMode>)
const renderDetail = (
  app: AppContextValue,
  record: ActivityRecord,
  onClose = vi.fn(),
) => render(detailTree(app, record, onClose))
const rerenderDetail = (
  view: ReturnType<typeof render>,
  app: AppContextValue,
  record: ActivityRecord,
  onClose = vi.fn(),
) => view.rerender(detailTree(app, record, onClose))

function incomingBalance(amount: bigint, txByte = '55'): CachedBalance {
  const utxo = makeUtxo(amount, ACCOUNT.address, txByte)
  return cachedBalance(amount.toString(), {
    utxos: [utxo],
    ownedV1Outpoints: [utxo.id],
  })
}

function mempoolEntry(
  outputs: Array<{ amount: bigint; commitment: string }>,
  { fee = 2n, inputs = [] }: { fee?: bigint; inputs?: Input[] } = {},
): MempoolEntry {
  return {
    transaction: {
      inputs,
      outputs: outputs.map(({ amount, commitment }) => ({
        version: 1 as const,
        amount,
        data: ZERO_32,
        commitment,
      })),
    },
    fee,
  }
}

const mempoolReader = (
  read: () => MempoolEntry[] | Promise<MempoolEntry[]>,
): MempoolReader => ({ read: vi.fn(async () => read()) })
const boundMempoolReader = (): MempoolReader => ({
  read: (profile, options) =>
    readBoundMempool(
      new HelmClient({ nodeUrl: profile.baseUrl }),
      profile,
      options,
    ),
})

function memorySettings() {
  const stored = new Map<string, unknown>()
  const get = vi.fn(async (key: string) => stored.get(key))
  const put = vi.fn(async (key: string, value: unknown) =>
    stored.set(key, value),
  )
  return { settings: { get, put } as unknown as SettingsRepository }
}

function legacySettings(legacy: LegacyIncomingObservationMap) {
  const put = vi.fn(async () => undefined)
  const get = vi.fn(async (key: string) =>
    key === INCOMING_ACTIVITY_KEY ? legacy : undefined,
  )
  return { settings: { get, put } as unknown as SettingsRepository, get, put }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const settlementResponse = (
  txHash: string,
  overrides: Record<string, unknown> = {},
) =>
  jsonResponse({
    tx_hash: txHash,
    canonical: true,
    block_hash: 'dd'.repeat(32),
    confirmations: 5,
    credited_work: CREDITED_WORK,
    included_height: 12,
    ...overrides,
  })
const infoResponse = (overrides: Record<string, unknown> = {}) =>
  jsonResponse({
    ...wireInfo(42),
    initial_supply: '1000000000',
    locked_supply: '0',
    ...overrides,
  })
const accountInput = (): Input => ({
  output_id: { tx_hash: '11'.repeat(32), index: 0 },
  public_key: ACCOUNT.publicKeyHex,
  witness: '',
  signature: '22'.repeat(64),
})
const rawMempoolResponse = () =>
  jsonResponse([
    {
      transaction: {
        inputs: [],
        outputs: [
          {
            version: 1,
            amount: 10,
            data: ZERO_32,
            commitment: ACCOUNT.address,
          },
        ],
      },
      fee: 0,
    },
  ])
const nodeHeader = (init?: RequestInit) =>
  new Headers(init?.headers ?? {}).get('X-Helm-Node-URL')

function settlementFetch(
  txHash: string,
  responder: () => Response | Promise<Response>,
  expectedBaseUrl = NODE_PROFILE.baseUrl,
) {
  const settlement = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`/api/helm/transactions/${txHash}/settlement`)
      expect(init?.method).toBe('GET')
      expect(nodeHeader(init)).toBe(expectedBaseUrl)
      return responder()
    },
  )
  const info = vi.fn(async () => infoResponse())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(nodeHeader(init)).toBe(expectedBaseUrl)
      return String(input) === '/api/helm/info'
        ? info()
        : settlement(input, init)
    }),
  )
  return Object.assign(settlement, { info })
}
const canonicalSettlement = () =>
  settlementFetch(REVISED_TX, () => settlementResponse(REVISED_TX))

function pendingSettlementFetch() {
  let release!: (response: Response) => void
  let signal: AbortSignal | null | undefined
  const settlement = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    signal = init?.signal
    return new Promise<Response>((resolve) => {
      release = resolve
    })
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/helm/info'
        ? infoResponse()
        : settlement(input, init),
    ),
  )
  return {
    settlement,
    release: (response: Response) => release(response),
    signal: () => signal,
  }
}

function pendingInfoFetch() {
  let release!: (response: Response) => void
  let infoSignal: AbortSignal | null | undefined
  const paths: string[] = []
  const handler = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    paths.push(path)
    if (path !== '/api/helm/info') throw new Error(`unexpected request ${path}`)
    infoSignal = init?.signal
    return new Promise<Response>((resolve) => {
      release = resolve
    })
  })
  vi.stubGlobal('fetch', handler)
  return {
    handler,
    paths,
    release: (response: Response) => release(response),
    signal: () => infoSignal,
  }
}

const stubPathFetch = (
  respond: (path: string, init?: RequestInit) => Response | Promise<Response>,
) => {
  const paths: string[] = []
  const handler = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      paths.push(path)
      return respond(path, init)
    },
  )
  vi.stubGlobal('fetch', handler)
  return { handler, paths }
}

const transactionDialog = () =>
  screen.getByRole('dialog', { name: 'Transaction details' })
const dialogScope = () => within(transactionDialog())
const openSentPayment = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole('link', { name: /To cccccc…cccccc/ }))
const closeTransactionDialog = async (
  user: ReturnType<typeof userEvent.setup>,
) =>
  user.click(screen.getByRole('button', { name: 'Close transaction details' }))
const delay = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

function expectSettlementKept(
  dialog: HTMLElement,
  fetchMock: ReturnType<typeof canonicalSettlement>,
) {
  const d = within(dialog)
  expect(d.getByText(CREDITED_WORK)).toBeInTheDocument()
  expect(d.queryByText('Unavailable')).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledTimes(1)
}

function expectSettlementCleared(
  dialog: HTMLElement,
  fetchMock: ReturnType<typeof canonicalSettlement>,
  reason?: RegExp,
) {
  const d = within(dialog)
  expect(d.queryByText(CREDITED_WORK)).not.toBeInTheDocument()
  expect(d.getByText('Unavailable')).toBeInTheDocument()
  if (reason) expect(d.getByText(reason)).toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledTimes(1)
}

async function expectSettlementIgnored(
  pending: ReturnType<typeof pendingSettlementFetch>,
  interrupt: () => Promise<void> | void,
  verify: () => void,
) {
  await waitFor(() => expect(pending.settlement).toHaveBeenCalledTimes(1))
  await interrupt()
  await waitFor(() => expect(pending.signal()?.aborted).toBe(true))
  pending.release(settlementResponse(REVISED_TX))
  await delay()
  verify()
}

const activityStatusCases: Array<{
  name: string
  records: ActivityRecord[]
  find: string | RegExp
  shows?: Array<string | RegExp>
  hides?: Array<string | RegExp>
  noButton?: RegExp
}> = [
  {
    name: 'renders confirmed counts and rejected state without extra pills',
    records: [
      activityRecord({
        id: 'confirmed',
        status: 'confirmed',
        confirmations: '2',
      }),
      activityRecord({ id: 'rejected', status: 'rejected' }),
    ],
    find: 'Confirmed',
    shows: [/2 confirmations/, 'Rejected'],
    hides: ['Pending'],
  },
  {
    name: 'shows orphaned as a canonical-chain warning',
    records: [activityRecord({ status: 'orphaned' })],
    find: 'Orphaned',
    shows: [/not on the canonical chain/i],
    hides: ['Confirmed', 'Pending'],
  },
  {
    name: 'shows a persisted rejection reason after reload',
    records: [
      activityRecord({
        status: 'rejected',
        failureCode: 'conflict',
        failureMessage:
          'The node rejected this transaction because it conflicts with 77…',
      }),
    ],
    find: /conflicts with 77/i,
  },
  {
    name: 'warns about an unknown outcome without offering a retry',
    records: [activityRecord({ status: 'submission_unknown' })],
    find: 'Outcome unknown',
    shows: [/The service did not confirm this payment/i],
    noButton: /retry/i,
  },
]

const invalidOriginCases = [
  {
    name: 'leaves credited work unavailable without requesting when the originating profile is unbound',
    build: () => {
      const unbound = profileWith({ network: undefined })
      return { record: revisedRecord(), overrides: profileContext(unbound) }
    },
  },
  {
    name: 'requests nothing when the originating profile is deleted',
    build: () => ({
      record: revisedRecord({ nodeProfileId: 'node-origin' }),
      overrides: profileContext(profileWith({ id: 'node-other' })),
    }),
  },
  {
    name: 'requests nothing when the originating profile is rebound',
    build: () => {
      const rebound = profileWith({
        id: 'node-origin',
        network: {
          networkId: 'cc'.repeat(32),
          genesisHash: NODE_PROFILE.network.genesisHash,
        },
      })
      return {
        record: revisedRecord({ nodeProfileId: 'node-origin' }),
        overrides: profileContext(rebound),
      }
    },
  },
]

const lifecycleSettlementCases: Array<{
  name: string
  initial: Partial<ActivityRecord>
  app?: Partial<AppContextValue>
  item?: ActivityRecord
  expectation: 'kept' | 'keptFive' | 'cleared' | 'clearedDown'
}> = [
  {
    name: 'keeps displayed canonical settlement when lifecycle confirmations advance',
    initial: { status: 'confirmed', confirmations: '2' },
    item: revisedRecord({
      status: 'confirmed',
      confirmations: '6',
      updatedAt: UPDATED_AT,
    }),
    expectation: 'keptFive',
  },
  {
    name: 'clears displayed canonical settlement when confirmations decrease while confirmed',
    initial: { status: 'confirmed', confirmations: '4' },
    item: revisedRecord({
      status: 'confirmed',
      confirmations: '2',
      updatedAt: UPDATED_AT,
    }),
    expectation: 'clearedDown',
  },
  {
    name: 'clears displayed canonical settlement when a reorg warning appears',
    initial: { status: 'confirmed', confirmations: '4' },
    app: { reorgWarningIds: ['activity-1'] },
    expectation: 'clearedDown',
  },
  {
    name: 'keeps displayed canonical settlement when an unrelated profile version changes',
    initial: { status: 'confirmed', confirmations: '2' },
    app: { profileVersion: 7 },
    expectation: 'kept',
  },
  {
    name: 'clears displayed canonical settlement after a conflicting status update',
    initial: { status: 'confirmed', confirmations: '2' },
    item: revisedRecord({
      status: 'orphaned',
      confirmations: '0',
      updatedAt: UPDATED_AT,
    }),
    expectation: 'cleared',
  },
]

const unavailableSettlementCases = [
  {
    name: 'pending',
    respond: () =>
      settlementResponse(REVISED_TX, {
        canonical: false,
        block_hash: null,
        included_height: null,
        confirmations: 0,
        credited_work: '0',
      }),
  },
  {
    name: 'orphaned',
    respond: () =>
      settlementResponse(REVISED_TX, {
        canonical: false,
        block_hash: 'ee'.repeat(32),
        included_height: 4,
        confirmations: 0,
        credited_work: '0',
      }),
  },
  {
    name: 'missing',
    respond: () =>
      jsonResponse(
        {
          code: 'transaction_not_found',
          message: 'transaction_not_found',
          details: null,
          request_id: '',
        },
        404,
      ),
  },
  {
    name: 'failed',
    respond: () => new Response('settlement exploded', { status: 500 }),
  },
]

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
    expect(screen.getByRole('link', { name: 'Send helm' })).toHaveAttribute(
      'href',
      '#/send',
    )
  })

  it('does not show the empty state while the first read is pending', () => {
    const list = vi.fn(() => new Promise<ActivityRecord[]>(() => undefined))
    renderActivity(makeListApp(list, { activityVersion: 1 }))
    expect(screen.queryByText('No activity yet')).not.toBeInTheDocument()
  })

  it('shows previously loaded activity immediately when reopened', async () => {
    const app = makeActivityApp([activityRecord()])
    const first = renderActivity(app)
    await screen.findByText('To cccccc…cccccc')
    first.unmount()

    const services = app.services
    if (services === null) throw new Error('missing services')
    const pending = new Promise<ActivityRecord[]>(() => undefined)
    vi.spyOn(services.repos.activity, 'list').mockReturnValue(pending)
    renderActivity(app)

    expect(screen.getByText('To cccccc…cccccc')).toBeInTheDocument()
    expect(screen.queryByText('No activity yet')).not.toBeInTheDocument()
  })

  it('leads with amount, recipient, relative date, and status', async () => {
    const createdAt = new Date(Date.now() - 60_000).toISOString()
    renderActivity(
      makeActivityApp([activityRecord({ createdAt, updatedAt: createdAt })]),
    )

    expect(await screen.findByText('To cccccc…cccccc')).toBeInTheDocument()
    expect(screen.getByText(/0\.0004/)).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByText(/ago|just now/i)).toHaveAttribute(
      'title',
      expect.stringContaining('2026'),
    )
  })

  it.each(activityStatusCases)(
    '$name',
    async ({ records, find, shows = [], hides = [], noButton }) => {
      renderActivity(makeActivityApp(records))
      expect(await screen.findByText(find)).toBeInTheDocument()
      for (const text of shows)
        expect(screen.getByText(text)).toBeInTheDocument()
      for (const text of hides)
        expect(screen.queryByText(text)).not.toBeInTheDocument()
      if (noButton)
        expect(
          screen.queryByRole('button', { name: noButton }),
        ).not.toBeInTheDocument()
    },
  )

  it('keeps the hash and node details inside the transaction dialog', async () => {
    const user = userEvent.setup()
    const record = activityRecord()
    renderActivity(makeActivityApp([record], { advancedMode: true }))
    await screen.findByText('To cccccc…cccccc')
    expect(screen.queryByText(record.transactionHash)).not.toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: /To cccccc…cccccc/ }))
    const d = dialogScope()
    expect(d.getByText(record.transactionHash)).toBeInTheDocument()
    expect(d.getByText(NODE_PROFILE.name)).toBeInTheDocument()
  })

  it('opens full transaction details when a row is clicked', async () => {
    const user = userEvent.setup()
    const record = activityRecord({ status: 'confirmed', confirmations: '3' })
    renderActivity(makeActivityApp([record]))

    await user.click(
      await screen.findByRole('link', { name: /To cccccc…cccccc/ }),
    )
    const d = dialogScope()
    expect(d.getByText(record.transactionHash)).toBeInTheDocument()
    expect(d.getByText(record.recipient)).toBeInTheDocument()
    expect(d.getByText('Confirmed')).toBeInTheDocument()
    expect(d.getByText('3')).toBeInTheDocument()
    expect(d.getByRole('button', { name: 'Copy hash' })).toBeInTheDocument()
    await closeTransactionDialog(user)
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
      await screen.findByText(
        /Confirmation checks and balance refresh are paused/i,
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/interrupted payments were/i)).toBeInTheDocument()
  })

  it('reloads when the activity revision changes and announces confirmation', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([activityRecord({ status: 'submitted' })])
      .mockResolvedValueOnce([
        activityRecord({ status: 'confirmed', confirmations: '1' }),
      ])
    const app = makeListApp(list, {
      profiles: [NODE_PROFILE],
      activityVersion: 1,
    })
    const view = renderActivity(app)
    await screen.findByText('Pending')
    rerenderActivity(view, { ...app, activityVersion: 2 })

    await waitFor(() =>
      expect(screen.getByText('Confirmed')).toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Payment confirmed.',
      ),
    )
  })

  it('shows a local read failure without crashing', async () => {
    const list = vi.fn(async () => {
      throw new Error('read failed')
    })
    renderActivity(makeListApp(list, { activityVersion: 1 }))

    expect(
      await screen.findByText(
        /^Activity could not be read from this browser\./,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Refresh at the top of the screen to try again/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('mempool activity', () => {
  it('shows an unconfirmed incoming transaction as pending', async () => {
    const mempool = mempoolReader(() => [
      mempoolEntry([{ amount: 500n, commitment: ACCOUNT.address }]),
    ])
    renderActivity(makeActivityApp([], ACCOUNT_CONTEXT, mempool))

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
    const mempool = mempoolReader(() => [
      mempoolEntry(
        [
          { amount: 400n, commitment: recipient },
          { amount: 100n, commitment: ACCOUNT.address },
        ],
        { fee: 3n, inputs: [accountInput()] },
      ),
    ])
    const ownedCache: CachedBalance = cachedBalance('0', {
      ownedV1Outpoints: [{ tx_hash: '11'.repeat(32), index: 0 }],
    })
    renderActivity(
      makeActivityApp([], { ...ACCOUNT_CONTEXT, advancedMode: true }, mempool, [
        ownedCache,
      ]),
    )

    expect(
      await screen.findByText(`To ${shortAddress(recipient)}`),
    ).toBeInTheDocument()
    expect(screen.getByText('In mempool')).toBeInTheDocument()
    expect(screen.getByText(/0\.0004/)).toBeInTheDocument()
    expect(
      screen.getByText('0 received · 1 sent · 1 pending'),
    ).toBeInTheDocument()
  })

  it('keeps local activity visible when the mempool cannot be read', async () => {
    const mempool = mempoolReader(() => {
      throw new Error('node unavailable')
    })
    renderActivity(
      makeActivityApp([activityRecord()], ACCOUNT_CONTEXT, mempool),
    )

    expect(await screen.findByText(/To cccccc/)).toBeInTheDocument()
    expect(
      screen.getByText(/Some pending transactions could not be checked/i),
    ).toBeInTheDocument()
  })

  it('probes /info before reading the mempool and shows matching pending items', async () => {
    const { paths } = stubPathFetch((path) => {
      if (path === '/api/helm/info') return infoResponse()
      expect(path).toBe('/api/helm/mempool')
      return rawMempoolResponse()
    })
    renderActivity(makeActivityApp([], ACCOUNT_CONTEXT, boundMempoolReader()))

    expect(
      await screen.findByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
    expect(screen.getByText('In mempool')).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info', '/api/helm/mempool'])
  })

  it('drops wrong-network pending items when the live /info probe mismatches', async () => {
    const { paths } = stubPathFetch((path) => {
      if (path === '/api/helm/info')
        return infoResponse({ network_id: 'ff'.repeat(32) })
      throw new Error(`unexpected request ${path}`)
    })
    renderActivity(
      makeActivityApp(
        [activityRecord()],
        ACCOUNT_CONTEXT,
        boundMempoolReader(),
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
    const oldProfile = profileWith({
      id: 'node-old',
      baseUrl: 'http://127.0.0.1:4444',
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    })
    const newProfile = profileWith({
      id: 'node-new',
      baseUrl: 'http://127.0.0.1:5555',
    })
    let resolveOld: (entries: MempoolEntry[]) => void = () => undefined
    const oldPromise = new Promise<MempoolEntry[]>((resolve) => {
      resolveOld = resolve
    })
    const read = vi.fn((profile: { id: string }): Promise<MempoolEntry[]> =>
      profile.id === oldProfile.id
        ? oldPromise
        : Promise.resolve([
            mempoolEntry([{ amount: 5_000_000n, commitment: ACCOUNT.address }]),
          ]),
    )
    const mempool: MempoolReader = { read }
    const appOld = makeActivityApp(
      [],
      { ...ACCOUNT_CONTEXT, ...profileContext(oldProfile) },
      mempool,
    )
    const appNew = makeActivityApp(
      [],
      { ...ACCOUNT_CONTEXT, ...profileContext(newProfile) },
      mempool,
    )

    const view = renderActivity(appOld)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    rerenderActivity(view, appNew)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await screen.findByRole('img', { name: '+5.00 helm' })

    resolveOld([
      mempoolEntry([{ amount: 7_000_000n, commitment: ACCOUNT.address }]),
    ])
    await delay()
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
    expect(screen.getByRole('img', { name: '+5.00 helm' })).toBeInTheDocument()
    expect(screen.getByText('In balance')).toBeInTheDocument()
    expect(screen.getByText(/First seen/i)).toBeInTheDocument()
    expect(screen.queryByText(/^To /)).not.toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
  })

  it('keeps a received output after it is spent', async () => {
    const { settings } = memorySettings()
    const first = renderActivity(
      makeIncomingApp({ balances: [incomingBalance(5_000_000n)], settings }),
    )
    await screen.findByText('In balance')
    first.unmount()

    renderActivity(makeIncomingApp({ balances: [], settings }))
    expect(await screen.findByText('Spent')).toBeInTheDocument()
    expect(
      screen.getByText(`Received into ${ACCOUNT.name}`),
    ).toBeInTheDocument()
  })

  it('does not count change from this wallet as income', async () => {
    renderActivity(
      makeIncomingApp({
        records: [
          activityRecord({
            id: 'sent-change',
            transactionHash: '55'.repeat(32),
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
    const { settings, get, put } = legacySettings({
      [`${ACCOUNT.id}|${'55'.repeat(32)}:0`]: {
        accountId: ACCOUNT.id,
        accountAddress: ACCOUNT.address,
        txHash: '55'.repeat(32),
        outputIndex: 0,
        amount: '5000000',
        firstSeenAt: '2026-12-02T12:00:00.000Z',
      },
    })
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

    await user.click(screen.getByRole('link', { name: /Received into/ }))
    const d = dialogScope()
    expect(d.getByText('Legacy network')).toBeInTheDocument()
    expect(d.queryByText('In balance')).not.toBeInTheDocument()
    expect(d.queryByText('Spent')).not.toBeInTheDocument()
    expect(d.queryByText(/credited work|settlement/i)).not.toBeInTheDocument()
  })
})

describe('legacy activity labeling', () => {
  it('labels a legacy sent record and leaves its details without live settlement controls', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    renderActivity(makeActivityApp([activityRecord({ networkId: undefined })]))

    expect(await screen.findByText('Legacy network')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: /To cccccc…cccccc/ }))
    const d = dialogScope()
    expect(d.getByText('Legacy network')).toBeInTheDocument()
    expect(d.queryByText(/credited work|settlement/i)).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('transaction detail settlement', () => {
  it('requests canonical settlement once on open and shows exact credited work with confirmations', async () => {
    const user = userEvent.setup()
    const fetchMock = canonicalSettlement()
    renderActivity(makeActivityApp([revisedRecord()]))

    await openSentPayment(user)
    const d = dialogScope()
    expect(await d.findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(d.getByText('Confirmations')).toBeInTheDocument()
    expect(d.getByText('5')).toBeInTheDocument()
    expect(d.getByText('Credited work')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await delay(50)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('requests settlement once under StrictMode', async () => {
    const user = userEvent.setup()
    const fetchMock = canonicalSettlement()
    renderStrict(activityTree(makeActivityApp([revisedRecord()])))

    await openSentPayment(user)
    expect(await dialogScope().findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.info).toHaveBeenCalledTimes(1)
  })

  it('shows settlement checking while the request is pending', async () => {
    const user = userEvent.setup()
    const pending = pendingSettlementFetch()
    renderActivity(makeActivityApp([revisedRecord()]))

    await openSentPayment(user)
    const d = dialogScope()
    expect(await d.findByText(/checking/i)).toBeInTheDocument()
    pending.release(settlementResponse(REVISED_TX))
    expect(await d.findByText(CREDITED_WORK)).toBeInTheDocument()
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
    renderActivity(makeIncomingApp({ balances: [incomingBalance(5_000_000n)] }))

    await user.click(await screen.findByRole('link', { name: /Received into/ }))
    const d = dialogScope()
    expect(await d.findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(d.getByText('7')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('requests settlement once under StrictMode when mounted open', async () => {
    const fetchMock = canonicalSettlement()
    renderStrict(detailTree(boundApp(), revisedRecord()))

    expect(await dialogScope().findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.info).toHaveBeenCalledTimes(1)
  })

  it.each(invalidOriginCases)('$name', async ({ build }) => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { record, overrides } = build()
    renderActivity(makeActivityApp([record], overrides))

    await openSentPayment(userEvent.setup())
    expect(dialogScope().getByText('Unavailable')).toBeInTheDocument()
    await delay()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'probes /info before settlement and makes zero settlement requests on mismatch',
      probe: () => infoResponse({ network_id: 'ff'.repeat(32) }),
    },
    {
      name: 'leaves credited work unavailable without settlement when /info is unreachable',
      probe: () => {
        throw new TypeError('network down')
      },
    },
  ])('$name', async ({ probe }) => {
    const user = userEvent.setup()
    const { handler, paths } = stubPathFetch((path) => {
      if (path === '/api/helm/info') return probe()
      throw new Error(`unexpected request ${path}`)
    })
    renderActivity(makeActivityApp([revisedRecord()]))

    await openSentPayment(user)
    expect(await dialogScope().findByText('Unavailable')).toBeInTheDocument()
    expect(paths).toEqual(['/api/helm/info'])
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending /info settlement probe on close without requesting settlement', async () => {
    const user = userEvent.setup()
    const pending = pendingInfoFetch()
    renderActivity(makeActivityApp([revisedRecord()]))

    await openSentPayment(user)
    await waitFor(() => expect(pending.handler).toHaveBeenCalledTimes(1))
    await closeTransactionDialog(user)
    expect(pending.signal()?.aborted).toBe(true)
    pending.release(infoResponse())
    await delay()
    expect(pending.paths).toEqual(['/api/helm/info'])
    expect(
      screen.queryByRole('dialog', { name: 'Transaction details' }),
    ).not.toBeInTheDocument()
  })

  it('targets the originating bound profile rather than the selected profile', async () => {
    const user = userEvent.setup()
    const originating = profileWith({
      id: 'node-origin',
      name: 'Origin node',
      baseUrl: 'http://127.0.0.1:4444',
      dedicated: false,
    })
    const selected = profileWith({
      id: 'node-selected',
      name: 'Selected node',
      baseUrl: 'http://127.0.0.1:5555',
      dedicated: false,
    })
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

    await openSentPayment(user)
    expect(await dialogScope().findByText(CREDITED_WORK)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  describe('displayed canonical settlement lifecycle', () => {
    it.each(lifecycleSettlementCases)(
      '$name',
      async ({ initial, app: appUpdate, item, expectation }) => {
        const record = revisedRecord(initial)
        const fetchMock = canonicalSettlement()
        const app = boundApp()
        const onClose = vi.fn()
        const view = renderDetail(app, record, onClose)
        expect(await screen.findByText(CREDITED_WORK)).toBeInTheDocument()

        rerenderDetail(
          view,
          appUpdate ? { ...app, ...appUpdate } : app,
          item ?? record,
          onClose,
        )
        const dialog = transactionDialog()
        if (expectation === 'kept' || expectation === 'keptFive') {
          if (expectation === 'keptFive')
            expect(within(dialog).getByText('5')).toBeInTheDocument()
          expectSettlementKept(dialog, fetchMock)
        } else {
          const reason =
            expectation === 'clearedDown'
              ? /confirmation count went down/i
              : undefined
          expectSettlementCleared(dialog, fetchMock, reason)
        }
      },
    )
  })

  it.each(unavailableSettlementCases)(
    'leaves credited work unavailable for a $name settlement',
    async ({ respond }) => {
      const user = userEvent.setup()
      settlementFetch(REVISED_TX, respond)
      renderActivity(makeActivityApp([revisedRecord()]))

      await openSentPayment(user)
      const d = dialogScope()
      expect(d.getByText('Credited work')).toBeInTheDocument()
      expect(await d.findByText(/unavailable/i)).toBeInTheDocument()
      expect(d.queryByText(CREDITED_WORK)).not.toBeInTheDocument()
      expect(
        d.queryByText(/settlement exploded|transaction_not_found/),
      ).not.toBeInTheDocument()
    },
  )

  it('cancels and ignores a settlement reply after the dialog closes', async () => {
    const user = userEvent.setup()
    const pending = pendingSettlementFetch()
    renderActivity(makeActivityApp([revisedRecord()]))
    await openSentPayment(user)
    await expectSettlementIgnored(
      pending,
      () => closeTransactionDialog(user),
      () => {
        expect(
          screen.queryByRole('dialog', { name: 'Transaction details' }),
        ).not.toBeInTheDocument()
      },
    )
  })

  it('ignores a settlement reply after the originating profile scope changes', async () => {
    const user = userEvent.setup()
    const pending = pendingSettlementFetch()
    const app = makeActivityApp([revisedRecord()])
    const view = renderActivity(app)
    await openSentPayment(user)
    await expectSettlementIgnored(
      pending,
      () => {
        const changedProfile = profileWith({ baseUrl: 'http://127.0.0.1:4444' })
        rerenderActivity(view, {
          ...app,
          profiles: [changedProfile],
          selectedProfile: changedProfile,
        })
      },
      () => {
        const d = dialogScope()
        expect(d.queryByText(CREDITED_WORK)).not.toBeInTheDocument()
        expect(d.getByText('Unavailable')).toBeInTheDocument()
        expect(pending.settlement).toHaveBeenCalledTimes(1)
      },
    )
  })

  it('ignores an old settlement reply after a conflicting status update', async () => {
    const pending = pendingSettlementFetch()
    const app = boundApp()
    const onClose = vi.fn()
    const view = renderDetail(
      app,
      revisedRecord({ status: 'submitted' }),
      onClose,
    )
    await expectSettlementIgnored(
      pending,
      () => {
        rerenderDetail(
          view,
          app,
          revisedRecord({
            status: 'orphaned',
            confirmations: '0',
            updatedAt: UPDATED_AT,
          }),
          onClose,
        )
      },
      () => {
        const d = dialogScope()
        expect(d.queryByText(CREDITED_WORK)).not.toBeInTheDocument()
        expect(d.getByText('Unavailable')).toBeInTheDocument()
        expect(pending.settlement).toHaveBeenCalledTimes(1)
      },
    )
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
