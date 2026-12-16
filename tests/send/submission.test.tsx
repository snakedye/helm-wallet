import 'fake-indexeddb/auto'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppContextHarness } from '../../src/app/appContext'
import {
  SELECTED_PROFILE_KEY,
  saveSelectedProfileId,
} from '../../src/features/settings/profileStore'
import { makeAppContext } from '../app/appFixture'
import { SendView } from '../../src/features/send/SendView'
import { submissionErrorMessage } from '../../src/features/send/usePaymentSubmission'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
import { SubmissionWorkflowError } from '../../src/lib/workflows/submission'
import { WalletWorkflowError } from '../../src/lib/workflows/wallet'
import { parseTransaction } from '../../src/lib/helm/json'
import type { OutputEntry } from '../../src/lib/helm/types'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import { VaultService } from '../../src/lib/vault/service'
import type { VaultAccountSecretRecord } from '../../src/lib/vault/types'
import {
  NODE_PROFILE,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

const PASSWORD = 'correct horse battery'
const RECIPIENT = 'cc'.repeat(32)
const INFO = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 10,
  profile: 'helm-revised-pilot-v1',
  network_id: NODE_PROFILE.network.networkId,
  genesis_hash: NODE_PROFILE.network.genesisHash,
  initial_supply: '1000000',
  cumulative_work: '0',
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: '1000000',
  outside_pool: '0',
  historical_available_supply: '0',
  public_key: 'bb'.repeat(32),
  peers: [],
}

type TransactionMode = 'success' | 'unknown' | 'rejected'

let storage: TestStorage
let vault: VaultService
let secretRecord: VaultAccountSecretRecord
let app: ReturnType<typeof makeAppContext>['app']
let outputs: OutputEntry[]
let transactionMode: TransactionMode
let transactionDelay: Promise<void> | null
let transactionPosts: number
let transactionNodeUrls: Array<string | null>
let nodeInfo: typeof INFO

function outputJson(entry: OutputEntry) {
  return {
    id: entry.id,
    output: {
      version: entry.output.version,
      amount: Number(entry.output.amount),
      data: entry.output.data,
      commitment: entry.output.commitment,
    },
    spent_in_mempool: false,
    pending: false,
  }
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function stubNode(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/helm/addresses/') && url.includes('/utxos')) {
        return jsonResponse({
          items: outputs.map(outputJson),
          next_cursor: null,
        })
      }
      if (url === '/api/helm/info') {
        return jsonResponse(nodeInfo)
      }
      if (url === '/api/helm/transactions' && init?.method === 'POST') {
        transactionPosts += 1
        transactionNodeUrls.push(
          new Headers(init.headers ?? {}).get('X-Helm-Node-URL'),
        )
        if (transactionDelay !== null) {
          await transactionDelay
        }
        if (transactionMode === 'rejected') {
          return new Response(
            JSON.stringify({
              code: 'invalid_request',
              message: 'rejected by test node',
              details: null,
              request_id: '',
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          )
        }
        if (transactionMode === 'unknown') {
          return new Response('ambiguous failure', { status: 500 })
        }
        const transaction = parseTransaction(String(init.body))
        const hash = computeTransactionHash(transaction)
        return new Response(JSON.stringify(Array.from(hash)), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('not found', { status: 404 })
    }),
  )
}

function renderSend() {
  return render(
    <AppContextHarness value={app}>
      <SendView />
    </AppContextHarness>,
  )
}

async function preparePaymentView(): Promise<void> {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('To'), RECIPIENT)
  await user.type(screen.getByLabelText('Amount'), '0.0004')
  await waitFor(
    () =>
      expect(
        screen.getByRole('button', { name: 'Review' }),
      ).toBeEnabled(),
    { timeout: 5000 },
  )
  await user.click(screen.getByRole('button', { name: 'Review' }))
  await screen.findByRole('heading', { name: 'You send' })
}

beforeEach(async () => {
  storage = await openTestStorage('helm-send-submit-test')
  vault = await VaultService.open({ db: storage.db })
  secretRecord = await newAccountRecord('Sender', {
    id: 'account-sender',
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  await vault.create({ password: PASSWORD, account: secretRecord })
  await vault.unlock(PASSWORD)

  const account = {
    id: secretRecord.id,
    name: secretRecord.name,
    publicKeyHex: secretRecord.publicKeyHex,
    address: secretRecord.address,
    createdAt: secretRecord.createdAt,
  }
  outputs = [makeUtxo(1_000n, account.address)]
  transactionMode = 'success'
  transactionDelay = null
  transactionPosts = 0
  transactionNodeUrls = []
  nodeInfo = INFO
  stubNode()
  Object.defineProperty(navigator, 'locks', {
    value: {
      request: async (
        _name: string,
        _options: unknown,
        callback: () => Promise<unknown>,
      ) => callback(),
    },
    configurable: true,
  })

  app = makeAppContext({
    services: {
      db: storage.db,
      repos: storage.repos,
      vault,
      sync: createInMemoryVaultSync(),
    },
    accounts: [account],
    selectedAccountId: account.id,
    selectedAccount: account,
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    online: true,
    nodeConnection: 'ready',
  }).app
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await vault.close()
  await storage.close()
})

describe('payment submission', () => {
  it('signs once, broadcasts once, and records a submitted payment', async () => {
    const user = userEvent.setup()
    renderSend()
    await preparePaymentView()

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', { name: 'Payment sent' })

    expect(transactionPosts).toBe(1)
    const records = await storage.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]?.status).toBe('submitted')
    expect(records[0]?.transactionHash).toMatch(/^[0-9a-f]{64}$/)
    expect(app.notifyActivityChanged).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/Accepted by the wallet service, not confirmed yet/i)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View activity' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Send another' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/HTTP\s*\d/)).not.toBeInTheDocument()
  })

  it('blocks a double click from creating a second broadcast', async () => {
    renderSend()
    await preparePaymentView()

    let release!: () => void
    transactionDelay = new Promise((resolve) => {
      release = resolve
    })
    const button = screen.getByRole('button', { name: 'Send' })
    fireEvent.click(button)
    fireEvent.click(button)
    release()

    await screen.findByRole('heading', { name: 'Payment sent' })
    expect(transactionPosts).toBe(1)
    const records = await storage.repos.activity.list()
    expect(records).toHaveLength(1)
  })

  it('records an ambiguous failure as submission_unknown without retry', async () => {
    const user = userEvent.setup()
    transactionMode = 'unknown'
    renderSend()
    await preparePaymentView()

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', {
      name: 'Outcome unknown',
    })

    const records = await storage.repos.activity.list()
    expect(records[0]?.status).toBe('submission_unknown')
    expect(
      screen.queryByRole('button', { name: /retry|rebroadcast/i }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByText(/could not confirm whether the payment was accepted/i),
    ).toBeInTheDocument()
    expect(screen.getByText(/may have been accepted/i)).toBeInTheDocument()
    expect(screen.getByText(/Don.t retry this payment/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View activity' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Send another' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/HTTP\s*\d/)).not.toBeInTheDocument()
  })

  it('records a definitive rejection with safe next steps', async () => {
    const user = userEvent.setup()
    transactionMode = 'rejected'
    renderSend()
    await preparePaymentView()

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', { name: 'Payment not sent' })

    const records = await storage.repos.activity.list()
    expect(records[0]?.status).toBe('rejected')
    expect(records[0]?.failureCode).toBe('invalid_request')
    expect(screen.getByText(/rejected by test node/i)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Send another' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Edit payment' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'View activity' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/HTTP\s*\d/)).not.toBeInTheDocument()
  })

  it('returns to review when the UTXO set changes before signing', async () => {
    const user = userEvent.setup()
    renderSend()
    await preparePaymentView()

    outputs = [makeUtxo(900n, secretRecord.address, '22')]
    await user.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() =>
      expect(screen.getByText(/UTXOs changed|available UTXOs/i)).toBeInTheDocument(),
    )
    expect(transactionPosts).toBe(0)
    expect(await storage.repos.activity.list()).toHaveLength(0)
    expect(
      screen.getByRole('heading', { name: 'You send' }),
    ).toBeInTheDocument()
  })

  it('records a local rejection and posts nothing when the selected profile changes before broadcast', async () => {
    const user = userEvent.setup()
    renderSend()
    await preparePaymentView()

    const originalCreate =
      storage.repos.activity.createWithBalanceInvalidation.bind(
        storage.repos.activity,
      )
    let markWritten!: () => void
    const written = new Promise<void>((resolve) => {
      markWritten = resolve
    })
    let releaseWrite!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    vi.spyOn(
      storage.repos.activity,
      'createWithBalanceInvalidation',
    ).mockImplementation(async (record, context) => {
      await originalCreate(record, context)
      markWritten()
      await gate
    })

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await written
    await saveSelectedProfileId(storage.repos.settings, 'node-2')
    releaseWrite()

    await screen.findByRole('heading', { name: 'Payment not sent' })
    expect(
      screen.getByText('The connection changed before sending.'),
    ).toBeInTheDocument()
    expect(transactionPosts).toBe(0)
    expect(transactionNodeUrls).toEqual([])
    const records = await storage.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: NODE_PROFILE.network.networkId,
    })
  })

  it('records a local rejection when the visible selection changes live before settings commit', async () => {
    const user = userEvent.setup()
    const view = renderSend()
    await preparePaymentView()

    const originalCreate =
      storage.repos.activity.createWithBalanceInvalidation.bind(
        storage.repos.activity,
      )
    let markWritten!: () => void
    const written = new Promise<void>((resolve) => {
      markWritten = resolve
    })
    let releaseWrite!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    vi.spyOn(
      storage.repos.activity,
      'createWithBalanceInvalidation',
    ).mockImplementation(async (record, context) => {
      await originalCreate(record, context)
      markWritten()
      await gate
    })

    await user.click(screen.getByRole('button', { name: 'Send' }))
    await written
    const liveProfile = {
      ...NODE_PROFILE,
      id: 'node-live',
      name: 'Live node',
      baseUrl: 'http://127.0.0.1:5555',
      dedicated: false,
    }
    app = {
      ...app,
      profiles: [NODE_PROFILE, liveProfile],
      selectedProfileId: liveProfile.id,
      selectedProfile: liveProfile,
      profileVersion: 1,
    }
    view.rerender(
      <AppContextHarness value={app}>
        <SendView />
      </AppContextHarness>,
    )
    releaseWrite()

    await screen.findByRole('heading', { name: 'Payment not sent' })
    expect(
      screen.getByText('The connection changed before sending.'),
    ).toBeInTheDocument()
    expect(transactionPosts).toBe(0)
    expect(transactionNodeUrls).toEqual([])
    await expect(
      storage.repos.settings.get(SELECTED_PROFILE_KEY),
    ).resolves.toBeUndefined()
    const records = await storage.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      status: 'rejected',
      failureCode: 'profile_changed_before_broadcast',
      failureMessage: 'The connection changed before sending.',
      networkId: NODE_PROFILE.network.networkId,
    })
  })

  it('broadcasts once to the reviewed URL when the visible profile changes after dispatch begins', async () => {
    const user = userEvent.setup()
    const view = renderSend()
    await preparePaymentView()

    let release!: () => void
    transactionDelay = new Promise<void>((resolve) => {
      release = resolve
    })
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(transactionPosts).toBe(1))
    await saveSelectedProfileId(storage.repos.settings, 'node-2')
    const otherProfile = {
      ...NODE_PROFILE,
      id: 'node-2',
      name: 'Other node',
      baseUrl: 'http://127.0.0.1:4444',
      dedicated: false,
    }
    app = {
      ...app,
      profiles: [NODE_PROFILE, otherProfile],
      selectedProfileId: otherProfile.id,
      selectedProfile: otherProfile,
      profileVersion: 1,
    }
    view.rerender(
      <AppContextHarness value={app}>
        <SendView />
      </AppContextHarness>,
    )
    release()

    await screen.findByRole('heading', { name: 'Payment sent' })
    expect(transactionPosts).toBe(1)
    expect(transactionNodeUrls).toEqual([NODE_PROFILE.baseUrl])
    const records = await storage.repos.activity.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      status: 'submitted',
      networkId: NODE_PROFILE.network.networkId,
    })
  })

  it('blocks before posting and shows a safe message when the node starts syncing during preflight', async () => {
    const user = userEvent.setup()
    renderSend()
    await preparePaymentView()

    nodeInfo = { ...INFO, syncing: true }
    await user.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/syncing/i),
    )
    expect(transactionPosts).toBe(0)
    expect(await storage.repos.activity.list()).toHaveLength(0)
    expect(
      screen.getByRole('heading', { name: 'You send' }),
    ).toBeInTheDocument()
  })
})

describe('submissionErrorMessage', () => {
  it('maps typed preflight failures and hides raw error text', () => {
    expect(
      submissionErrorMessage(
        new WalletWorkflowError('node mismatch detail', 'NODE_MISMATCH'),
      ),
    ).toMatch(/different network/i)
    expect(
      submissionErrorMessage(
        new WalletWorkflowError('node sync detail', 'NODE_SYNCING'),
      ),
    ).toMatch(/syncing/i)
    expect(
      submissionErrorMessage(
        new SubmissionWorkflowError('raw payload secret', 'INVALID_PLAN'),
      ),
    ).toMatch(/payment plan is invalid/i)
    expect(
      submissionErrorMessage(new Error('HTTP 500 payload signature deadbeef')),
    ).toBe('The payment could not be submitted.')
  })
})
