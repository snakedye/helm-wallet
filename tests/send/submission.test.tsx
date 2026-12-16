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
import { makeAppContext } from '../app/appFixture'
import { SendView } from '../../src/features/send/SendView'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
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
        return jsonResponse(INFO)
      }
      if (url === '/api/helm/transactions' && init?.method === 'POST') {
        transactionPosts += 1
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
})
