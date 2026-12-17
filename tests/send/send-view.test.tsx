import 'fake-indexeddb/auto'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HeaderRefresh } from '../../src/app/AppShell'
import type { AppContextValue } from '../../src/app/appContext'
import { AppContextHarness } from '../../src/app/appContext'
import { RefreshProvider } from '../../src/app/RefreshProvider'
import { SendView } from '../../src/features/send/SendView'
import { SubmissionResultView } from '../../src/features/send/SubmissionResultView'
import { useSendDraft } from '../../src/features/send/useSendDraft'
import type { ActivityRecord } from '../../src/lib/storage/db'
import type { OutputEntry } from '../../src/lib/helm/types'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'
import type { VaultService } from '../../src/lib/vault/service'
import { makeAppContext } from '../app/appFixture'
import {
  ACCOUNT,
  NODE_PROFILE,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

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
  peers: ['peer'],
}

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

function stubNode(
  outputs: OutputEntry[] = [makeUtxo(1_000_000n)],
  fees: {
    suggested_fee: number | null
    suggested_fee_rate: number
    min_fee_rate?: number
    median_fee_rate?: number
    max_fee_rate?: number
  } = {
    suggested_fee: 300,
    suggested_fee_rate: 1,
  },
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      void init
      const url = String(input)
      if (
        url.startsWith('/api/helm/addresses/') &&
        url.includes('/utxos')
      ) {
        return jsonResponse({
          items: outputs.map(outputJson),
          next_cursor: null,
        })
      }
      if (url.startsWith('/api/helm/fees')) {
        return jsonResponse({
          mempool_size: 1,
          mempool_vsize: 200,
          min_fee_rate: fees.min_fee_rate ?? 0,
          median_fee_rate: fees.median_fee_rate ?? 1,
          max_fee_rate: fees.max_fee_rate ?? 2,
          suggested_fee_rate: fees.suggested_fee_rate,
          suggested_fee: fees.suggested_fee,
        })
      }
      if (url === '/api/helm/info') {
        return jsonResponse(INFO)
      }
      return new Response('not found', { status: 404 })
    },
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

let storage: TestStorage

function makeSendApp(
  overrides: Partial<AppContextValue> = {},
): AppContextValue {
  const { app } = makeAppContext({
    services: {
      db: storage.db,
      repos: storage.repos,
      vault: {} as unknown as VaultService,
      sync: createInMemoryVaultSync(),
    },
    accounts: [ACCOUNT],
    selectedAccountId: ACCOUNT.id,
    selectedAccount: ACCOUNT,
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    online: true,
    nodeConnection: 'ready',
    ...overrides,
  })
  return app
}

function renderSend(app: AppContextValue) {
  return render(
    <AppContextHarness value={app}>
      <SendView />
    </AppContextHarness>,
  )
}

/** Renders Send with the real header refresh control above it. */
function renderSendWithHeader(app: AppContextValue) {
  return render(
    <AppContextHarness value={app}>
      <RefreshProvider>
        <HeaderRefresh
          view="send"
          online={app.online}
          connection={app.nodeConnection}
        />
        <SendView />
      </RefreshProvider>
    </AppContextHarness>,
  )
}

function DraftHarness({ app }: { app: AppContextValue }) {
  const draft = useSendDraft(app)
  return (
    <div>
      <label>
        Harness recipient
        <input
          value={draft.recipient}
          onChange={(event) => draft.setRecipient(event.target.value)}
        />
      </label>
      <label>
        Harness amount
        <input
          value={draft.amount}
          onChange={(event) => draft.setAmount(event.target.value)}
        />
      </label>
      <button type="button" onClick={() => void draft.prepare()}>
        Harness review
      </button>
      <p data-testid="draft-fee">
        {draft.feeBusy ? 'busy' : 'ready'}
      </p>
      <p data-testid="draft-state">
        {draft.prepared !== null
          ? 'prepared'
          : draft.reviewStale
            ? 'stale'
            : 'idle'}
      </p>
      <p data-testid="draft-error">{draft.error ?? ''}</p>
    </div>
  )
}

async function waitForSuggestedFee() {
  await waitFor(
    () =>
      expect(
        screen.getByRole('button', { name: 'Review' }),
      ).toBeEnabled(),
    { timeout: 5000 },
  )
}

async function prepareReview(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('To'), RECIPIENT)
  await user.type(screen.getByLabelText('Amount'), '0.4')
  await waitForSuggestedFee()
  await user.click(screen.getByRole('button', { name: 'Review' }))
  await screen.findByRole(
    'heading',
    { name: 'You send' },
    { timeout: 4000 },
  )
}

beforeEach(async () => {
  storage = await openTestStorage('helm-send-view-test')
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await storage.close()
})

describe('send form', () => {
  it('uses plain labels and exposes Paste, Scan, Max, Fee, and Review', () => {
    renderSend(makeSendApp())

    expect(screen.getByLabelText('To')).toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Paste' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Scan' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Max' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Fee rate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument()
    expect(screen.queryByText(/units|whole units/i)).not.toBeInTheDocument()
  })

  it('shows the fee slider on the first paint and keeps the address help hidden', () => {
    renderSend(makeSendApp())

    expect(screen.getByRole('slider', { name: 'Fee rate' })).toBeInTheDocument()
    expect(screen.getByText('Fee')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Add a fee/i }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(/64-character address/i),
    ).not.toBeInTheDocument()
  })

  it('fills the address from the Saved dialog', async () => {
    const user = userEvent.setup()
    await storage.repos.recipients.create({
      label: 'Alice',
      address: RECIPIENT,
    })
    renderSend(makeSendApp())

    await user.click(screen.getByRole('button', { name: /^Saved/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Saved recipients',
    })
    expect(within(dialog).getByText('Alice')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /^Alice/ }))

    await waitFor(() =>
      expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Saved recipients' }),
    ).not.toBeInTheDocument()
  })

  it('explains an empty Saved dialog and offers an address entry', async () => {
    const user = userEvent.setup()
    renderSend(makeSendApp())

    const trigger = screen.getByRole('button', { name: /^Saved/ })
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', {
      name: 'Saved recipients',
    })
    expect(
      await within(dialog).findByText(/No saved names yet/i),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Enter an address' }),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Saved recipients' }),
    ).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('To')).toHaveFocus())
  })

  it('returns focus to the Saved trigger when the dialog closes', async () => {
    const user = userEvent.setup()
    renderSend(makeSendApp())

    const trigger = screen.getByRole('button', { name: /^Saved/ })
    await user.click(trigger)
    await screen.findByRole('dialog', { name: 'Saved recipients' })
    await user.keyboard('{Escape}')

    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('returns focus to Scan when the scanner closes', async () => {
    const user = userEvent.setup()
    renderSend(makeSendApp())

    const trigger = screen.getByRole('button', { name: 'Scan' })
    await user.click(trigger)
    await screen.findByRole('dialog', { name: 'Scan an address' })
    await user.keyboard('{Escape}')

    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('truncates a maximum-length saved name but keeps the full title', async () => {
    const user = userEvent.setup()
    const longLabel = 'A'.repeat(80)
    await storage.repos.recipients.create({
      label: longLabel,
      address: RECIPIENT,
    })
    renderSend(makeSendApp())

    await user.click(screen.getByRole('button', { name: /^Saved/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Saved recipients',
    })
    const label = within(dialog).getByText(longLabel)
    expect(label).toHaveClass('truncate')
    expect(label).toHaveAttribute('title', longLabel)
  })

  it('renames and removes a saved recipient', async () => {
    const user = userEvent.setup()
    await storage.repos.recipients.create({
      label: 'Alice',
      address: RECIPIENT,
    })
    renderSend(makeSendApp())

    await user.click(screen.getByRole('button', { name: /^Saved/ }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Saved recipients',
    })

    await user.click(
      within(dialog).getByRole('button', { name: 'Rename Alice' }),
    )
    const name = within(dialog).getByLabelText(/Name for/)
    await user.clear(name)
    await user.type(name, 'Alice Smith')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('Alice Smith')).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Remove Alice Smith' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(
        within(dialog).queryByText('Alice Smith'),
      ).not.toBeInTheDocument(),
    )
  })

  it('puts To and Amount before any account or node information', () => {
    renderSend(makeSendApp())

    const to = screen.getByLabelText('To')
    const amount = screen.getByLabelText('Amount')
    expect(
      to.compareDocumentPosition(amount) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.queryByText(ACCOUNT.address)).not.toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.networkLabel)).not.toBeInTheDocument()
  })

  it('accepts up to six decimals and rejects a seventh inline', async () => {
    const user = userEvent.setup()
    renderSend(makeSendApp())

    const amount = screen.getByLabelText('Amount')
    await user.type(amount, '1.2345678')
    await user.tab()

    expect(
      await screen.findByText('Use up to 6 decimals.'),
    ).toBeInTheDocument()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
  })

  it('rejects zero and negative amounts with a specific fix', async () => {
    const user = userEvent.setup()
    renderSend(makeSendApp())
    const amount = screen.getByLabelText('Amount')

    await user.type(amount, '0')
    await user.tab()
    expect(
      await screen.findByText('Enter an amount greater than 0.'),
    ).toBeInTheDocument()

    await user.clear(amount)
    await user.type(amount, '-1.5')
    await user.tab()
    expect(
      await screen.findByText('Enter an amount greater than 0.'),
    ).toBeInTheDocument()
  })

  it('fills Max with the exact balance using integer micro-helm', async () => {
    const user = userEvent.setup()
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1235789',
      spendableAmount: '1235789',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await waitFor(() =>
      expect(screen.getByText('1.235789')).toBeInTheDocument(),
    )
    await user.click(screen.getByRole('button', { name: 'Max' }))
    expect(screen.getByLabelText('Amount')).toHaveValue('1.235789')
  })

  it('rejects an amount over the balance inline', async () => {
    const user = userEvent.setup()
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    const amount = screen.getByLabelText('Amount')
    await waitFor(() => expect(screen.getByText('1.00')).toBeInTheDocument())
    await user.type(amount, '2')
    await user.tab()

    expect(
      await screen.findByText(/This is more than your balance/),
    ).toBeInTheDocument()
  })

  it('validates the recipient on blur and focuses it on review', async () => {
    const user = userEvent.setup()
    const fetchMock = stubNode()
    renderSend(makeSendApp())

    const to = screen.getByLabelText('To')
    await user.type(to, 'not-hex')
    await user.tab()
    expect(
      await screen.findByText(
        'Enter a 64-character address, a 128-character data-tagged address, or pick a saved name.',
      ),
    ).toBeInTheDocument()

    await user.type(screen.getByLabelText('Amount'), '0.4')
    await user.click(screen.getByRole('button', { name: 'Review' }))
    await waitFor(() => expect(to).toHaveFocus())
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('selects the suggested fee and shows Fee, Total, and the network label in review', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    const app = makeSendApp()
    renderSend(app)

    await prepareReview(user)

    expect(screen.getAllByText('0.40').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.0003').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.4003').length).toBeGreaterThan(0)
    expect(screen.getAllByText('To').length).toBeGreaterThan(0)
    expect(screen.getByText('Network')).toBeInTheDocument()
    expect(screen.getByText(NODE_PROFILE.networkLabel)).toBeInTheDocument()
    expect(screen.getByText(/can.t be undone/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    expect(screen.getByText('Signed on this device')).toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()
  })

  it('raises the fee with the slider and includes it in the review', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    const slider = screen.getByRole('slider', { name: 'Fee rate' })
    const max = slider.getAttribute('max')
    expect(max).not.toBeNull()
    fireEvent.change(slider, { target: { value: max! } })

    const feeLabel = within(screen.getByTestId('send-fee-amount'))
      .getByRole('img')
      .getAttribute('aria-label')
    expect(feeLabel).not.toBe('0.0003 helm')

    await user.click(screen.getByRole('button', { name: 'Review' }))
    await screen.findByRole(
    'heading',
    { name: 'You send' },
    { timeout: 4000 },
  )

    expect(feeLabel).not.toBeNull()
    expect(
      screen.getAllByRole('img', { name: feeLabel! }).length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('0.4003')).not.toBeInTheDocument()
  })

  it('fills Max with the balance minus the suggested fee', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await waitFor(() => expect(screen.getByText('1.00')).toBeInTheDocument())
    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()
    await user.click(screen.getByRole('button', { name: 'Max' }))

    expect(screen.getByLabelText('Amount')).toHaveValue('0.9997')
  })

  it('fills Max from Spendable, not the total Balance', async () => {
    const user = userEvent.setup()
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '2000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '1000000',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await waitFor(() => expect(screen.getByText('1.00')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Max' }))

    expect(screen.getByLabelText('Amount')).toHaveValue('1.00')
  })

  it('defaults to the suggested fee once the recipient and amount are valid', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.0003 helm')
    expect(screen.getByText(/Suggested · 1 per vB/)).toBeInTheDocument()
    expect(
      screen.getByRole('slider', { name: 'Fee rate' }),
    ).toBeEnabled()
  })

  it('refreshes a migrated cache before selecting the suggested fee', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: false,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: true,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.0003 helm')
  })

  it('selects no fee when the node suggests none', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)], {
      suggested_fee: null,
      suggested_fee_rate: 0,
    })
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.00 helm')
    expect(
      screen.getByRole('slider', { name: 'Fee rate' }),
    ).toHaveAttribute('aria-valuetext', 'No fee')
    expect(screen.getAllByText('No fee').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Review' }))
    await screen.findByRole(
    'heading',
    { name: 'You send' },
    { timeout: 4000 },
  )
    expect(screen.getAllByText('0.00').length).toBeGreaterThan(0)
  })

  it('adds a Max stop so a zero-fee node can still raise the fee', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)], {
      suggested_fee: 0,
      suggested_fee_rate: 0,
      min_fee_rate: 0,
      median_fee_rate: 0,
      max_fee_rate: 0,
    })
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    const slider = screen.getByRole('slider', { name: 'Fee rate' })
    expect(slider).toBeEnabled()
    expect(slider).toHaveAttribute('max', '1')
    expect(slider).toHaveAttribute('aria-valuetext', 'No fee')

    fireEvent.change(slider, { target: { value: '1' } })
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^Max/)
    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).not.toHaveAccessibleName('0.00 helm')

    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider).toHaveAttribute('aria-valuetext', 'No fee')
    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.00 helm')
  })

  it.each([
    [
      'unbound',
      { nodeConnection: 'unbound' as const },
      /confirm this profile.s network/i,
    ],
    [
      'mismatch',
      { nodeConnection: 'mismatch' as const },
      /different network than this profile expects/i,
    ],
    [
      'syncing',
      { nodeConnection: 'syncing' as const, nodeSyncing: true },
      /node is syncing/i,
    ],
    [
      'checking',
      { nodeConnection: 'checking' as const },
      /checking the connection/i,
    ],
    [
      'unreachable',
      { nodeConnection: 'unreachable' as const },
      /can.t reach the wallet service/i,
    ],
    [
      'incompatible',
      { nodeConnection: 'incompatible' as const },
      /unexpected response/i,
    ],
  ])(
    'blocks sending, explains %s, and links to Settings',
    async (_state, overrides, reason) => {
      stubNode([makeUtxo(1_000_000n)])
      renderSend(makeSendApp(overrides))

      expect(await screen.findByText(reason)).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'Settings' }),
      ).toHaveAttribute('href', '#/settings')
      expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
      expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /retry/i }),
      ).not.toBeInTheDocument()
    },
  )

  it('blocks review while the node is syncing', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    renderSend(
      makeSendApp({ nodeConnection: 'ready', nodeSyncing: true }),
    )

    expect(
      await screen.findByText(/node is syncing/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings',
    )
    expect(screen.queryByText(/node requires a reindex/i)).toBeNull()
    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
    })
  })

  it('starts a connection check when Send loads with an idle connection', async () => {
    const checkConnection = vi.fn(async () => undefined)
    stubNode([makeUtxo(1_000_000n)])
    renderSend(
      makeSendApp({
        nodeConnection: 'idle',
        nodeSyncing: false,
        checkConnection,
      }),
    )

    await waitFor(() =>
      expect(checkConnection).toHaveBeenCalledTimes(1),
    )
    expect(checkConnection).toHaveBeenCalledWith(NODE_PROFILE)
    expect(
      screen.getByText(/checking the connection/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings',
    )
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
  })

  it('checks a newly selected profile when Send returns to idle after a profile change', async () => {
    const firstCheck = vi.fn(async () => undefined)
    const secondCheck = vi.fn(async () => undefined)
    stubNode([makeUtxo(1_000_000n)])
    const app = makeSendApp({
      nodeConnection: 'ready',
      checkConnection: firstCheck,
    })
    const view = renderSend(app)
    expect(firstCheck).not.toHaveBeenCalled()

    const nextProfile = {
      ...NODE_PROFILE,
      id: 'node-next',
      name: 'Next node',
      baseUrl: 'http://127.0.0.1:4444',
      dedicated: false,
    }
    view.rerender(
      <AppContextHarness
        value={{
          ...app,
          profiles: [nextProfile],
          selectedProfileId: nextProfile.id,
          selectedProfile: nextProfile,
          nodeConnection: 'idle',
          checkConnection: secondCheck,
        }}
      >
        <SendView />
      </AppContextHarness>,
    )

    await waitFor(() => expect(secondCheck).toHaveBeenCalledTimes(1))
    expect(secondCheck).toHaveBeenCalledWith(nextProfile)
    expect(firstCheck).not.toHaveBeenCalled()
  })

  it('keeps the typed draft across a temporary connection block', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    const app = makeSendApp()
    const view = renderSend(app)

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()

    view.rerender(
      <AppContextHarness value={{ ...app, nodeConnection: 'mismatch' }}>
        <SendView />
      </AppContextHarness>,
    )
    expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT)
    expect(screen.getByLabelText('Amount')).toHaveValue('0.4')
    expect(
      await screen.findByText(/different network than this profile expects/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()

    view.rerender(
      <AppContextHarness value={app}>
        <SendView />
      </AppContextHarness>,
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled(),
    )
    expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT)
    expect(screen.getByLabelText('Amount')).toHaveValue('0.4')
  })

  it('keeps a prepared review across a connection block and blocks Send', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    const app = makeSendApp()
    const view = renderSend(app)
    await prepareReview(user)

    view.rerender(
      <AppContextHarness
        value={{ ...app, nodeConnection: 'unbound' }}
      >
        <SendView />
      </AppContextHarness>,
    )
    expect(
      screen.getByRole('heading', { name: 'You send' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(/confirm this profile.s network/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings',
    )
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    view.rerender(
      <AppContextHarness value={app}>
        <SendView />
      </AppContextHarness>,
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(),
    )
    expect(
      screen.getByRole('heading', { name: 'You send' }),
    ).toBeInTheDocument()
  })

  it('rejects the highest fee when amount plus fee exceeds the balance', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '1000000',
      spendableAmount: '1000000',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-03T12:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    renderSend(makeSendApp())

    const amount = screen.getByLabelText('Amount')
    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(amount, '0.9996')
    await waitForSuggestedFee()

    const slider = screen.getByRole('slider', { name: 'Fee rate' })
    fireEvent.change(slider, {
      target: { value: slider.getAttribute('max')! },
    })
    await user.click(screen.getByRole('button', { name: 'Review' }))

    expect(
      await screen.findByText(/Amount plus fee is more than your balance/i),
    ).toBeInTheDocument()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows a saved name with the short address in review', async () => {
    const user = userEvent.setup()
    await storage.repos.recipients.create({ label: 'Alice', address: RECIPIENT })
    stubNode([makeUtxo(1_000_000n)])
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), 'Alice')
    await user.tab()
    expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT)

    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitForSuggestedFee()
    await user.click(screen.getByRole('button', { name: 'Review' }))
    await screen.findByRole(
    'heading',
    { name: 'You send' },
    { timeout: 4000 },
  )

    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('cccccc…cccccc')).toBeInTheDocument()
  })

  it('restores a saved data-tagged recipient payload', async () => {
    const user = userEvent.setup()
    const data = '01'.repeat(32)
    const commitment = 'dd'.repeat(32)
    await storage.repos.recipients.create({
      label: 'Bob',
      address: `${data}${commitment}`,
    })
    stubNode([makeUtxo(1_000_000n)])
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), 'Bob')
    await user.tab()

    await waitFor(() =>
      expect(screen.getByLabelText('To')).toHaveValue(`${data}${commitment}`),
    )
  })

  it('refuses programmatic preparation when a blocked reason is present', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const app = makeSendApp({ reconciliationReady: false })
    render(
      <AppContextHarness value={app}>
        <DraftHarness app={app} />
      </AppContextHarness>,
    )

    await user.click(screen.getByRole('button', { name: 'Harness review' }))

    expect(await screen.findByTestId('draft-error')).toHaveTextContent(
      'Checking for interrupted payments before sending is available.',
    )
    expect(screen.getByTestId('draft-state')).toHaveTextContent('idle')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('invalidates a stored review when the amount changes', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(1_000_000n)])
    const app = makeSendApp()
    render(
      <AppContextHarness value={app}>
        <DraftHarness app={app} />
      </AppContextHarness>,
    )

    const recipient = screen.getByLabelText('Harness recipient')
    const amount = screen.getByLabelText('Harness amount')
    await user.type(recipient, RECIPIENT)
    await user.type(amount, '0.4')
    await waitFor(() =>
      expect(screen.getByTestId('draft-fee')).toHaveTextContent('ready'),
    )
    await user.click(screen.getByRole('button', { name: 'Harness review' }))
    await waitFor(() =>
      expect(screen.getByTestId('draft-state')).toHaveTextContent('prepared'),
    )

    await user.clear(amount)
    await user.type(amount, '0.5')
    expect(screen.getByTestId('draft-state')).toHaveTextContent('stale')
  })

  it('disables Review offline and states the reason', () => {
    renderSend(makeSendApp({ online: false }))

    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
    expect(
      screen.getByText(/offline\. Sending is paused/i),
    ).toBeInTheDocument()
  })

  it('disables Review when the wallet service is unreachable', () => {
    renderSend(makeSendApp({ nodeConnection: 'unreachable' }))

    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
    expect(
      screen.getByText(/Can't reach the wallet service/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('refreshes a stale balance from the header before review', async () => {
    const user = userEvent.setup()
    await storage.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NODE_PROFILE.network.networkId,
      amount: '0',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: '2026-12-01T00:00:00.000Z',
      stale: true,
      epoch: 0,
    })
    stubNode([makeUtxo(1_000_000n)])
    renderSendWithHeader(makeSendApp())

    expect(
      await screen.findByText(/Refresh the balance at the top of the screen/i),
    ).toBeInTheDocument()
    await user.click(
      await screen.findByRole('button', { name: 'Refresh balance' }),
    )
    await waitFor(() =>
      expect(screen.getByText('1.00')).toBeInTheDocument(),
    )
  })

  it('explains insufficient funds without creating a review', async () => {
    const user = userEvent.setup()
    stubNode([makeUtxo(100n)])
    renderSend(makeSendApp())

    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '400')
    await waitForSuggestedFee()
    await user.click(screen.getByRole('button', { name: 'Review' }))

    await waitFor(() =>
      expect(screen.getByText(/insufficient/i)).toBeInTheDocument(),
    )
    expect(
      screen.queryByRole('heading', { name: 'You send' }),
    ).not.toBeInTheDocument()
  })
})

describe('submission result', () => {
  const record: ActivityRecord = {
    id: 'activity-1',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: 'bb'.repeat(32),
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    recipient: RECIPIENT,
    amount: '5000000',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-12-03T12:00:00.000Z',
    updatedAt: '2026-12-03T12:00:00.000Z',
  }

  it('shows Payment sent, Pending, and two actions', async () => {
    render(
      <AppContextHarness value={makeSendApp()}>
        <SubmissionResultView
          result={{ record, outcome: 'submitted', transactionHash: record.transactionHash }}
          recipientLabel={null}
          onReset={vi.fn()}
        />
      </AppContextHarness>,
    )

    expect(
      screen.getByRole('heading', { name: 'Payment sent' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View activity' })).toHaveAttribute(
      'href',
      '#/activity',
    )
    expect(screen.getByRole('button', { name: 'Send another' })).toBeVisible()
    expect(screen.getByText('5.00')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Payment sent')
  })

  it('offers to save an unsaved recipient after a successful send', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => undefined)
    render(
      <AppContextHarness value={makeSendApp()}>
        <SubmissionResultView
          result={{ record, outcome: 'submitted', transactionHash: record.transactionHash }}
          recipientLabel={null}
          onReset={vi.fn()}
          onSaveRecipient={save}
        />
      </AppContextHarness>,
    )

    expect(screen.getByRole('button', { name: 'Save recipient' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Save recipient' }))
    expect(screen.getByText('Save this recipient?')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Save this recipient?'), 'Alice')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith('Alice')
    expect(await screen.findByText(/Saved as/)).toBeInTheDocument()
  })
})
