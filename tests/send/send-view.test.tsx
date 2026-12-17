import 'fake-indexeddb/auto'
import { cachedBalance, wireInfo } from '../fixtures/wallet'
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
import {
  AppContextHarness,
  type AppContextValue,
} from '../../src/app/appContext'
import { RefreshProvider } from '../../src/app/RefreshProvider'
import { SendView } from '../../src/features/send/SendView'
import { SubmissionResultView } from '../../src/features/send/SubmissionResultView'
import { useSendDraft } from '../../src/features/send/useSendDraft'
import { makeAppContext } from '../app/appFixture'
import {
  ACCOUNT,
  NODE_PROFILE,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'
const RECIPIENT = 'cc'.repeat(32)
const NEXT_PROFILE = {
  ...NODE_PROFILE,
  id: 'node-next',
  name: 'Next node',
  baseUrl: 'http://127.0.0.1:4444',
  dedicated: false,
}
let storage: TestStorage, user: ReturnType<typeof userEvent.setup>
beforeEach(async () => {
  storage = await openTestStorage('helm-send-view-test')
  user = userEvent.setup()
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await storage.close()
})
const outputJson = (entry: ReturnType<typeof makeUtxo>) => ({
  id: entry.id,
  output: {
    version: entry.output.version,
    amount: Number(entry.output.amount),
    data: entry.output.data,
    commitment: entry.output.commitment,
  },
  spent_in_mempool: false,
  pending: false,
})
const jsonResponse = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
type FeeStub = {
  suggested_fee: number | null
  suggested_fee_rate: number
  min_fee_rate?: number
  median_fee_rate?: number
  max_fee_rate?: number
}
function stubNode(
  outputs: ReturnType<typeof makeUtxo>[] = [makeUtxo(1_000_000n)],
  fees: FeeStub = { suggested_fee: 300, suggested_fee_rate: 1 },
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/helm/addresses/') && url.includes('/utxos'))
      return jsonResponse({ items: outputs.map(outputJson), next_cursor: null })
    if (url.startsWith('/api/helm/fees'))
      return jsonResponse({
        mempool_size: 1,
        mempool_vsize: 200,
        min_fee_rate: fees.min_fee_rate ?? 0,
        median_fee_rate: fees.median_fee_rate ?? 1,
        max_fee_rate: fees.max_fee_rate ?? 2,
        suggested_fee_rate: fees.suggested_fee_rate,
        suggested_fee: fees.suggested_fee,
      })
    return url === '/api/helm/info'
      ? jsonResponse({ ...wireInfo(10), peers: ['peer'] })
      : new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const baseApp = makeAppContext().app
function makeSendApp(
  overrides: Partial<AppContextValue> = {},
): AppContextValue {
  return makeAppContext({
    ...baseApp,
    services: { ...baseApp.services!, db: storage.db, repos: storage.repos },
    accounts: [ACCOUNT],
    selectedAccountId: ACCOUNT.id,
    selectedAccount: ACCOUNT,
    profiles: [NODE_PROFILE],
    selectedProfileId: NODE_PROFILE.id,
    selectedProfile: NODE_PROFILE,
    online: true,
    nodeConnection: 'ready',
    ...overrides,
  }).app
}
function renderSend(overrides: Partial<AppContextValue> = {}) {
  const app = makeSendApp(overrides),
    result = render(
      <AppContextHarness value={app}>
        <SendView />
      </AppContextHarness>,
    )
  return {
    ...result,
    app,
    rerenderApp: (next: AppContextValue) =>
      result.rerender(
        <AppContextHarness value={next}>
          <SendView />
        </AppContextHarness>,
      ),
  }
}
function DraftHarness({ app }: { app: AppContextValue }) {
  const draft = useSendDraft(app),
    state =
      draft.prepared !== null
        ? 'prepared'
        : draft.reviewStale
          ? 'stale'
          : 'idle'
  return (
    <div>
      {(['recipient', 'amount'] as const).map((field) => (
        <label key={field}>
          Harness {field}
          <input
            value={draft[field]}
            onChange={(e) =>
              draft[field === 'recipient' ? 'setRecipient' : 'setAmount'](
                e.target.value,
              )
            }
          />
        </label>
      ))}
      <button type="button" onClick={() => void draft.prepare()}>
        Harness review
      </button>
      {(
        [
          ['fee', draft.feeBusy ? 'busy' : 'ready'],
          ['state', state],
          ['error', draft.error ?? ''],
        ] as const
      ).map(([id, text]) => (
        <p key={id} data-testid={`draft-${id}`}>
          {text}
        </p>
      ))}
    </div>
  )
}
async function fillSendForm(recipient = RECIPIENT, amount = '0.4') {
  for (const [label, value] of [
    ['To', recipient],
    ['Amount', amount],
  ])
    await user.type(screen.getByLabelText(label), value)
  await waitFor(
    () => expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled(),
    { timeout: 5000 },
  )
}
async function clickReview() {
  await user.click(screen.getByRole('button', { name: 'Review' }))
  await screen.findByRole('heading', { name: 'You send' }, { timeout: 4000 })
}
async function openSavedDialog(label?: string, address = RECIPIENT) {
  if (label) await storage.repos.recipients.create({ label, address })
  renderSend()
  await user.click(screen.getByRole('button', { name: /^Saved/ }))
  return screen.findByRole('dialog', { name: 'Saved recipients' })
}
async function setupSend(
  overrides: Partial<AppContextValue> = {},
  balance?: string | [string, Parameters<typeof cachedBalance>[1]],
  fees?: FeeStub,
  outputs?: ReturnType<typeof makeUtxo>[],
  fill?: boolean | string,
  review?: boolean,
) {
  if (balance)
    await storage.repos.cache.put(
      cachedBalance(
        Array.isArray(balance) ? balance[0] : balance,
        Array.isArray(balance) ? balance[1] : undefined,
      ),
    )
  const fetchMock = stubNode(outputs, fees)
  const view = renderSend(overrides)
  if (fill)
    await fillSendForm(RECIPIENT, typeof fill === 'string' ? fill : '0.4')
  if (review) await clickReview()
  return { view, fetchMock }
}
async function expectAmountErrors(
  cases: Array<[string, string | RegExp]>,
  options: { balance?: boolean; invalid?: boolean } = {},
) {
  if (options.balance) await setupSend({}, '1000000')
  else renderSend()
  if (options.balance)
    await waitFor(() => expect(screen.getByText('1.00')).toBeInTheDocument())
  const amount = screen.getByLabelText('Amount')
  for (const [value, error] of cases) {
    await user.clear(amount)
    await user.type(amount, value)
    await user.tab()
    expect(await screen.findByText(error)).toBeInTheDocument()
  }
  if (options.invalid) expect(amount).toHaveAttribute('aria-invalid', 'true')
}
function renderSubmissionResult(
  overrides: Partial<Parameters<typeof SubmissionResultView>[0]> = {},
) {
  const record: NonNullable<
    Parameters<typeof SubmissionResultView>[0]['result']
  >['record'] = {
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
  return render(
    <AppContextHarness value={makeSendApp()}>
      <SubmissionResultView
        result={{
          record,
          outcome: 'submitted',
          transactionHash: record.transactionHash,
        }}
        recipientLabel={null}
        onReset={vi.fn()}
        {...overrides}
      />
    </AppContextHarness>,
  )
}
describe('send form', () => {
  it('uses plain labels and exposes Paste, Scan, Max, Fee, and Review', () => {
    renderSend()
    for (const label of ['To', 'Amount'])
      expect(screen.getByLabelText(label)).toBeInTheDocument()
    for (const name of ['Paste', 'Scan', 'Max', 'Review'])
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Fee rate' })).toBeInTheDocument()
    expect(screen.queryByText(/units|whole units/i)).not.toBeInTheDocument()
  })
  it('shows the fee slider on the first paint and keeps the address help hidden', () => {
    renderSend()
    expect(screen.getByRole('slider', { name: 'Fee rate' })).toBeInTheDocument()
    expect(screen.getByText('Fee')).toBeInTheDocument()
    for (const query of [
      () => screen.queryByRole('button', { name: /Add a fee/i }),
      () => screen.queryByText(/64-character address/i),
    ])
      expect(query()).not.toBeInTheDocument()
  })
  it('fills the address from the Saved dialog', async () => {
    const dialog = await openSavedDialog('Alice')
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
    const dialog = await openSavedDialog()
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
  it.each([
    [
      'returns focus to the Saved trigger when the dialog closes',
      /^Saved/,
      'Saved recipients',
    ],
    [
      'returns focus to Scan when the scanner closes',
      'Scan',
      'Scan an address',
    ],
  ])('%s', async (_name, triggerName, dialogName) => {
    renderSend()
    const trigger = screen.getByRole('button', { name: triggerName })
    await user.click(trigger)
    await screen.findByRole('dialog', { name: dialogName })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
  })
  it('truncates a maximum-length saved name but keeps the full title', async () => {
    const longLabel = 'A'.repeat(80)
    const dialog = await openSavedDialog(longLabel)
    const label = within(dialog).getByText(longLabel)
    expect(label).toHaveClass('truncate')
    expect(label).toHaveAttribute('title', longLabel)
  })
  it('renames and removes a saved recipient', async () => {
    const dialog = await openSavedDialog('Alice')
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
      expect(within(dialog).queryByText('Alice Smith')).not.toBeInTheDocument(),
    )
  })
  it('puts To and Amount before any account or node information', () => {
    renderSend()
    const to = screen.getByLabelText('To'),
      amount = screen.getByLabelText('Amount')
    expect(
      to.compareDocumentPosition(amount) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    for (const text of [
      ACCOUNT.address,
      NODE_PROFILE.name,
      NODE_PROFILE.networkLabel,
    ])
      expect(screen.queryByText(text)).not.toBeInTheDocument()
  })
  it.each([
    [
      'accepts up to six decimals and rejects a seventh inline',
      [['1.2345678', 'Use up to 6 decimals.']],
      { invalid: true },
    ],
    [
      'rejects zero and negative amounts with a specific fix',
      [
        ['0', 'Enter an amount greater than 0.'],
        ['-1.5', 'Enter an amount greater than 0.'],
      ],
      {},
    ],
    [
      'rejects an amount over the balance inline',
      [['2', /This is more than your balance/]],
      { balance: true },
    ],
  ] as Array<
    [
      string,
      Array<[string, string | RegExp]>,
      { balance?: boolean; invalid?: boolean },
    ]
  >)('%s', (_name, cases, options) => expectAmountErrors(cases, options))
  it.each([
    [
      'fills Max with the exact balance using integer micro-helm',
      '1235789',
      undefined,
      '1.235789',
      false,
      '1.235789',
    ],
    [
      'fills Max with the balance minus the suggested fee',
      '1000000',
      undefined,
      '1.00',
      true,
      '0.9997',
    ],
    [
      'fills Max from Spendable, not the total Balance',
      '2000000',
      { spendableAmount: '1000000', mempoolSpentAmount: '1000000' },
      '1.00',
      false,
      '1.00',
    ],
  ])('%s', async (_name, amount, options, display, fill, expected) => {
    await setupSend({}, options ? [amount, options] : amount)
    await waitFor(() => expect(screen.getByText(display)).toBeInTheDocument())
    if (fill) await fillSendForm()
    await user.click(screen.getByRole('button', { name: 'Max' }))
    expect(screen.getByLabelText('Amount')).toHaveValue(expected)
  })
  it('validates the recipient on blur and focuses it on review', async () => {
    const { fetchMock } = await setupSend()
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
    await setupSend({}, undefined, undefined, undefined, true, true)
    for (const text of ['0.40', '0.0003', '0.4003', 'To'])
      expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    for (const text of [
      'Network',
      NODE_PROFILE.networkLabel,
      /can.t be undone/i,
      'Signed on this device',
    ])
      expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    expect(screen.queryByText(NODE_PROFILE.name)).not.toBeInTheDocument()
  })
  it('raises the fee with the slider and includes it in the review', async () => {
    await setupSend({}, undefined, undefined, undefined, true)
    const slider = screen.getByRole('slider', { name: 'Fee rate' }),
      max = slider.getAttribute('max')
    expect(max).not.toBeNull()
    fireEvent.change(slider, { target: { value: max! } })
    const feeLabel = within(screen.getByTestId('send-fee-amount'))
      .getByRole('img')
      .getAttribute('aria-label')
    expect(feeLabel).not.toBe('0.0003 helm')
    await clickReview()
    expect(feeLabel).not.toBeNull()
    expect(
      screen.getAllByRole('img', { name: feeLabel! }).length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('0.4003')).not.toBeInTheDocument()
  })
  it.each([
    [
      'defaults to the suggested fee once the recipient and amount are valid',
      '1000000',
      undefined,
      true,
    ],
    [
      'refreshes a migrated cache before selecting the suggested fee',
      '1000000',
      { spendableAmount: '0', componentsKnown: false, stale: true },
      false,
    ],
  ])('%s', async (_name, amount, options, suggested) => {
    await setupSend(
      {},
      options ? [amount, options] : amount,
      undefined,
      undefined,
      true,
    )
    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.0003 helm')
    if (suggested) {
      expect(screen.getByText(/Suggested · 1 per vB/)).toBeInTheDocument()
      expect(screen.getByRole('slider', { name: 'Fee rate' })).toBeEnabled()
    }
  })
  it('selects no fee when the node suggests none', async () => {
    await setupSend(
      {},
      '1000000',
      { suggested_fee: null, suggested_fee_rate: 0 },
      undefined,
      true,
    )
    expect(
      within(screen.getByTestId('send-fee-amount')).getByRole('img'),
    ).toHaveAccessibleName('0.00 helm')
    expect(screen.getByRole('slider', { name: 'Fee rate' })).toHaveAttribute(
      'aria-valuetext',
      'No fee',
    )
    expect(screen.getAllByText('No fee').length).toBeGreaterThan(0)
    await clickReview()
    expect(screen.getAllByText('0.00').length).toBeGreaterThan(0)
  })
  it('adds a Max stop so a zero-fee node can still raise the fee', async () => {
    await setupSend(
      {},
      '1000000',
      {
        suggested_fee: 0,
        suggested_fee_rate: 0,
        min_fee_rate: 0,
        median_fee_rate: 0,
        max_fee_rate: 0,
      },
      undefined,
      true,
    )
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
  it.each<[string, Partial<AppContextValue>, RegExp]>([
    [
      'blocks sending, explains unbound, and links to Settings',
      { nodeConnection: 'unbound' },
      /confirm this profile.s network/i,
    ],
    [
      'blocks sending, explains mismatch, and links to Settings',
      { nodeConnection: 'mismatch' },
      /different network than this profile expects/i,
    ],
    [
      'blocks sending, explains syncing, and links to Settings',
      { nodeConnection: 'syncing', nodeSyncing: true },
      /node is syncing/i,
    ],
    [
      'blocks sending, explains checking, and links to Settings',
      { nodeConnection: 'checking' },
      /checking the connection/i,
    ],
    [
      'blocks sending, explains unreachable, and links to Settings',
      { nodeConnection: 'unreachable' },
      /can.t reach the wallet service/i,
    ],
    [
      'blocks sending, explains incompatible, and links to Settings',
      { nodeConnection: 'incompatible' },
      /unexpected response/i,
    ],
    [
      'disables Review offline and states the reason',
      { online: false },
      /offline\. Sending is paused/i,
    ],
    [
      'disables Review when the wallet service is unreachable',
      { nodeConnection: 'unreachable' },
      /can't reach the wallet service/i,
    ],
  ])('%s', async (_name, overrides, reason) => {
    await setupSend(overrides)
    expect(await screen.findByText(reason)).toBeInTheDocument()
    if (overrides.online !== false)
      expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
        'href',
        '#/settings',
      )
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
    expect(screen.queryByText(/quarantine|reindex/i)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /retry/i }),
    ).not.toBeInTheDocument()
  })
  it('blocks review while the node is syncing', async () => {
    await setupSend({ nodeConnection: 'ready', nodeSyncing: true })
    expect(await screen.findByText(/node is syncing/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings',
    )
    expect(screen.queryByText(/node requires a reindex/i)).toBeNull()
    await user.type(screen.getByLabelText('To'), RECIPIENT)
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled(),
    )
  })
  it('starts a connection check when Send loads with an idle connection', async () => {
    const checkConnection = vi.fn(async () => undefined)
    await setupSend({
      nodeConnection: 'idle',
      nodeSyncing: false,
      checkConnection,
    })
    await waitFor(() => expect(checkConnection).toHaveBeenCalledTimes(1))
    expect(checkConnection).toHaveBeenCalledWith(NODE_PROFILE)
    expect(screen.getByText(/checking the connection/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '#/settings',
    )
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
  })
  it('checks a newly selected profile when Send returns to idle after a profile change', async () => {
    const firstCheck = vi.fn(async () => undefined)
    const secondCheck = vi.fn(async () => undefined)
    const { view } = await setupSend({
      nodeConnection: 'ready',
      checkConnection: firstCheck,
    })
    expect(firstCheck).not.toHaveBeenCalled()
    view.rerenderApp({
      ...view.app,
      profiles: [NEXT_PROFILE],
      selectedProfileId: NEXT_PROFILE.id,
      selectedProfile: NEXT_PROFILE,
      nodeConnection: 'idle',
      checkConnection: secondCheck,
    })
    await waitFor(() => expect(secondCheck).toHaveBeenCalledTimes(1))
    expect(secondCheck).toHaveBeenCalledWith(NEXT_PROFILE)
    expect(firstCheck).not.toHaveBeenCalled()
  })
  it('keeps the typed draft across a temporary connection block', async () => {
    const { view } = await setupSend({}, undefined, undefined, undefined, true)
    view.rerenderApp({ ...view.app, nodeConnection: 'mismatch' })
    expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT)
    expect(screen.getByLabelText('Amount')).toHaveValue('0.4')
    expect(
      await screen.findByText(/different network than this profile expects/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled()
    view.rerenderApp(view.app)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled(),
    )
    expect(screen.getByLabelText('To')).toHaveValue(RECIPIENT)
    expect(screen.getByLabelText('Amount')).toHaveValue('0.4')
  })
  it('keeps a prepared review across a connection block and blocks Send', async () => {
    const { view } = await setupSend(
      {},
      undefined,
      undefined,
      undefined,
      true,
      true,
    )
    view.rerenderApp({ ...view.app, nodeConnection: 'unbound' })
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
    view.rerenderApp(view.app)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(),
    )
    expect(
      screen.getByRole('heading', { name: 'You send' }),
    ).toBeInTheDocument()
  })
  it('rejects the highest fee when amount plus fee exceeds the balance', async () => {
    await setupSend({}, '1000000', undefined, undefined, '0.9996')
    const slider = screen.getByRole('slider', { name: 'Fee rate' })
    fireEvent.change(slider, { target: { value: slider.getAttribute('max')! } })
    await user.click(screen.getByRole('button', { name: 'Review' }))
    expect(
      await screen.findByText(/Amount plus fee is more than your balance/i),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })
  it.each([
    [
      'shows a saved name with the short address in review',
      'Alice',
      RECIPIENT,
      true,
    ],
    [
      'restores a saved data-tagged recipient payload',
      'Bob',
      `${'01'.repeat(32)}${'dd'.repeat(32)}`,
      false,
    ],
  ])('%s', async (_name, label, address, review) => {
    await storage.repos.recipients.create({ label, address })
    await setupSend()
    await user.type(screen.getByLabelText('To'), label)
    await user.tab()
    await waitFor(() =>
      expect(screen.getByLabelText('To')).toHaveValue(address),
    )
    if (!review) return
    await user.type(screen.getByLabelText('Amount'), '0.4')
    await waitFor(
      () =>
        expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled(),
      { timeout: 5000 },
    )
    await clickReview()
    for (const text of [label, 'cccccc…cccccc'])
      expect(screen.getByText(text)).toBeInTheDocument()
  })
  it('refuses programmatic preparation when a blocked reason is present', async () => {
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
    stubNode()
    const app = makeSendApp()
    render(
      <AppContextHarness value={app}>
        <DraftHarness app={app} />
      </AppContextHarness>,
    )
    const recipient = screen.getByLabelText('Harness recipient'),
      amount = screen.getByLabelText('Harness amount')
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
  it('refreshes a stale balance from the header before review', async () => {
    await storage.repos.cache.put(
      cachedBalance('0', {
        fetchedAt: '2026-12-01T00:00:00.000Z',
        stale: true,
      }),
    )
    stubNode()
    const app = makeSendApp()
    render(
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
    expect(
      await screen.findByText(/Refresh the balance at the top of the screen/i),
    ).toBeInTheDocument()
    await user.click(
      await screen.findByRole('button', { name: 'Refresh balance' }),
    )
    await waitFor(() => expect(screen.getByText('1.00')).toBeInTheDocument())
  })
  it('explains insufficient funds without creating a review', async () => {
    await setupSend({}, undefined, undefined, [makeUtxo(100n)], '400')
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
  it('shows Payment sent, Pending, and two actions', async () => {
    renderSubmissionResult()
    expect(
      screen.getByRole('heading', { name: 'Payment sent' }),
    ).toBeInTheDocument()
    for (const text of ['Pending', '5.00'])
      expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View activity' })).toHaveAttribute(
      'href',
      '#/activity',
    )
    expect(screen.getByRole('button', { name: 'Send another' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('Payment sent')
  })
  it('offers to save an unsaved recipient after a successful send', async () => {
    const save = vi.fn(async () => undefined)
    renderSubmissionResult({ onSaveRecipient: save })
    expect(screen.getByRole('button', { name: 'Save recipient' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Save recipient' }))
    expect(screen.getByText('Save this recipient?')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Save this recipient?'), 'Alice')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith('Alice')
    expect(await screen.findByText(/Saved as/)).toBeInTheDocument()
  })
})
