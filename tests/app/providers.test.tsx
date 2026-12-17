import { wireInfo } from '../fixtures/wallet'
import 'fake-indexeddb/auto'
import { StrictMode, useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useApp, type AppContextValue } from '../../src/app/appContext'
import { AppProviders } from '../../src/app/providers'
import { THEME_STORAGE_KEY } from '../../src/app/theme'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
  type ActivityRecord,
} from '../../src/lib/storage/db'
import { createVaultSync } from '../../src/lib/storage/sync'
import {
  SELECTED_PROFILE_KEY,
  deleteCustomProfile,
  saveCustomProfile,
} from '../../src/features/settings/profileStore'
import type { NodeProfile } from '../../src/lib/helm/types'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import { VaultService } from '../../src/lib/vault/service'
const DB_NAME = 'helm-provider-test'
const NODE_URL = 'http://helm-node:3333'
const CUSTOM_URL = 'http://127.0.0.1:4444'
const EDITED_URL = 'http://127.0.0.1:5555'
const REVISED_INFO = {
  ...wireInfo(1),
  network_id:
    '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
  genesis_hash:
    '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
}
const PILOT_BINDING = {
  networkId: REVISED_INFO.network_id,
  genesisHash: REVISED_INFO.genesis_hash,
}
const SEEDED_PROFILE: NodeProfile = {
  id: 'custom-seeded',
  name: 'Seeded node',
  baseUrl: CUSTOM_URL,
  networkLabel: 'local',
  dedicated: false,
}
const MISSING_INPUT = {
  id: 'custom-missing',
  name: 'Missing node',
  baseUrl: CUSTOM_URL,
  networkLabel: 'local',
}
const MISSING_PROFILE: NodeProfile = { ...MISSING_INPUT, dedicated: false }
const byId = (id: string) => screen.getByTestId(id)
const waitForProbe = (id: string, value: string | RegExp) =>
  waitFor(() => expect(byId(id)).toHaveTextContent(value))
const expectTexts = (entries: Array<[string, string | RegExp]>) => {
  for (const [id, value] of entries) expect(byId(id)).toHaveTextContent(value)
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const configResponse = () =>
  json({
    dedicatedNode: {
      name: 'Dedicated Node',
      baseUrl: NODE_URL,
      networkLabel: 'helm-testnet',
    },
  })
const errorText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback
const invoke = <T,>(
  task: Promise<T>,
  fallback: string,
  setError: (s: string) => void,
  done?: (v: T) => void,
) =>
  void task
    .then((v) => done?.(v))
    .catch((e: unknown) => setError(errorText(e, fallback)))
const Btn = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" onClick={onClick}>
    {label}
  </button>
)
const renderProbe = (Component: typeof Probe) =>
  render(
    <AppProviders databaseName={DB_NAME}>
      <Component />
    </AppProviders>,
  )
async function renderReady(id = 'status') {
  renderProbe(Probe)
  await waitForProbe(id, 'ready')
}
let user = userEvent.setup()
const click = (name: string) => user.click(screen.getByRole('button', { name }))
const clickProbe = (name: string, id: string, value: string | RegExp) =>
  click(name).then(() => waitForProbe(id, value))
function Probe({ onApp }: { onApp?: (app: AppContextValue) => void }) {
  const app = useApp()
  onApp?.(app)
  const [state, setState] = useState({
    stale: '',
    selectionError: '',
    recordStatus: '',
    probeResult: '',
    boundResult: '',
    networkError: '',
  })
  const patch = (values: Partial<typeof state>) =>
    setState((s) => ({ ...s, ...values }))
  const setError = (value: string) => patch({ networkError: value })
  const setBound = (p: NodeProfile) =>
    patch({ boundResult: JSON.stringify(p.network ?? null) })
  const switchProfile = () =>
    void (async () => {
      const services = app.services
      if (services === null) return
      await services.repos.cache.put({
        accountId: 'account-1',
        nodeProfileId: 'dedicated',
        amount: '0',
        spendableAmount: '0',
        mempoolSpentAmount: '0',
        unsupportedAmount: '0',
        componentsKnown: true,
        utxos: [],
        fetchedAt: new Date().toISOString(),
        stale: false,
        epoch: 0,
      })
      await app.saveProfile({
        name: 'Custom',
        baseUrl: CUSTOM_URL,
        networkLabel: 'local',
      })
      patch({
        stale: String(
          (await services.repos.cache.get('account-1', 'dedicated'))?.stale,
        ),
      })
    })()
  const unlock = () =>
    void app.services?.vault
      .unlock('correct horse battery')
      .then(() => app.refreshVaultStatus())
      .catch(() => undefined)
  const selectSeeded = () =>
    void app
      .selectProfile('custom-seeded')
      .catch((caught: unknown) =>
        patch({ selectionError: errorText(caught, 'failed') }),
      )
  const readRecord = () =>
    void app.services?.repos.activity
      .get('activity-recovered')
      .then((record) => patch({ recordStatus: record?.status ?? 'missing' }))
  const checkSelected = () => {
    const target = app.selectedProfile
    if (target !== null) void app.checkConnection(target)
  }
  const confirmSelected = () => {
    const id = app.selectedProfileId
    if (id !== null)
      invoke(
        app.confirmProfileNetwork(id, PILOT_BINDING),
        'confirm failed',
        setError,
        setBound,
      )
  }
  const editMissing = () =>
    invoke(
      app.saveProfile({ ...MISSING_INPUT, expectedProfile: MISSING_PROFILE }),
      'save failed',
      setError,
    )
  const editSelected = () => {
    const snapshot = app.selectedProfile
    if (snapshot === null) return
    invoke(
      app.saveProfile({
        id: snapshot.id,
        name: snapshot.name,
        baseUrl: EDITED_URL,
        networkLabel: snapshot.networkLabel,
        expectedProfile: snapshot,
        ...(snapshot.network === undefined
          ? {}
          : { network: snapshot.network }),
      }),
      'edit failed',
      setError,
      setBound,
    )
  }
  const staleEdit = () => {
    const snapshot = app.selectedProfile
    if (snapshot === null) return
    const base = {
      id: snapshot.id,
      baseUrl: snapshot.baseUrl,
      networkLabel: snapshot.networkLabel,
      expectedProfile: snapshot,
    }
    invoke(
      app
        .saveProfile({ ...base, name: 'First rename' })
        .then(() => app.saveProfile({ ...base, name: 'Stale rename' })),
      'stale edit failed',
      setError,
    )
  }
  return (
    <div>
      <span data-testid="status">{app.status}</span>
      <span data-testid="vault">
        {app.vaultStatus === null
          ? 'none'
          : `${app.vaultStatus.exists}:${app.vaultStatus.locked}:${app.vaultStatus.accountCount}`}
      </span>
      <span data-testid="node">
        {app.runtimeConfig?.dedicatedNode?.name ?? 'none'}
      </span>
      <span data-testid="profiles">{app.profiles.length}</span>
      <span data-testid="selected-profile">
        {app.selectedProfile?.name ?? 'none'}
      </span>
      <span data-testid="selected-profile-id">
        {app.selectedProfileId ?? 'none'}
      </span>
      <span data-testid="accounts">{app.accounts.length}</span>
      <span data-testid="selection">{app.selectedAccountId ?? 'none'}</span>
      <span data-testid="config-error">{app.runtimeConfigError ?? 'none'}</span>
      <span data-testid="theme">{app.theme}</span>
      <span data-testid="balance-version">{app.balanceVersion}</span>
      <span data-testid="reconciliation">
        {String(app.reconciliationReady)}
      </span>
      <span data-testid="reconciliation-error">
        {app.reconciliationError ?? 'none'}
      </span>
      <span data-testid="stale">{state.stale}</span>
      <span data-testid="poll-locked">
        {String(app.vaultStatus?.locked ?? true)}
      </span>
      <span data-testid="poll-profiles">
        {app.profiles.map((p) => `${p.id}:${p.baseUrl}`).join('|')}
      </span>
      <span data-testid="selection-error">{state.selectionError}</span>
      <span data-testid="recovered">{app.recoveredActivityCount}</span>
      <span data-testid="record-status">{state.recordStatus}</span>
      <span data-testid="network-selected-binding">
        {JSON.stringify(app.selectedProfile?.network ?? null)}
      </span>
      <span data-testid="network-selected-url">
        {app.selectedProfile?.baseUrl ?? 'none'}
      </span>
      <span data-testid="network-profiles">
        {app.profiles.map((p) => p.name).join(',')}
      </span>
      <span data-testid="network-probe-result">{state.probeResult}</span>
      <span data-testid="network-bound-result">{state.boundResult}</span>
      <span data-testid="network-error">{state.networkError}</span>
      <span data-testid="network-connection">{app.nodeConnection}</span>
      <Btn label="Dark" onClick={() => app.setTheme('dark')} />
      <Btn label="Switch" onClick={switchProfile} />
      <Btn label="Unlock" onClick={unlock} />
      <Btn label="Poll now" onClick={() => void app.pollActivityNow()} />
      <Btn label="Select seeded" onClick={selectSeeded} />
      <Btn label="Read record" onClick={readRecord} />
      <Btn label="Check selected connection" onClick={checkSelected} />
      <Btn
        label="Probe info"
        onClick={() =>
          invoke(
            app.probeProfile({ baseUrl: `${CUSTOM_URL}/` }),
            'probe failed',
            setError,
            (p) =>
              patch({
                probeResult: `${p.baseUrl}|${p.binding.networkId}|${p.binding.genesisHash}`,
              }),
          )
        }
      />
      <Btn
        label="Add unbound custom"
        onClick={() =>
          invoke(
            app.saveProfile({
              name: 'Custom node',
              baseUrl: CUSTOM_URL,
              networkLabel: 'local',
            }),
            'save failed',
            setError,
          )
        }
      />
      <Btn
        label="Save bound custom"
        onClick={() =>
          invoke(
            app.saveProfile({
              name: 'Bound node',
              baseUrl: CUSTOM_URL,
              networkLabel: 'local',
              network: PILOT_BINDING,
            }),
            'save failed',
            setError,
          )
        }
      />
      <Btn label="Edit selected URL" onClick={editSelected} />
      <Btn label="Test stale edit" onClick={staleEdit} />
      <Btn label="Confirm selected network" onClick={confirmSelected} />
      <Btn label="Edit missing profile" onClick={editMissing} />
    </div>
  )
}
const stubConfig = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => configResponse()),
  )
type InfoOverride =
  Partial<typeof REVISED_INFO> | ((url: string) => Partial<typeof REVISED_INFO>)
type ApiOptions = {
  info?: InfoOverride
  rejectInfo?: boolean
  status?: boolean
}
function stubApi({
  info = {},
  rejectInfo = false,
  status = false,
}: ApiOptions = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/config') return configResponse()
    if (url === '/api/helm/info') {
      if (rejectInfo) throw new TypeError('fetch failed')
      const nodeUrl = new Headers(init?.headers).get('X-Helm-Node-URL') ?? ''
      return json({
        ...REVISED_INFO,
        ...(typeof info === 'function' ? info(nodeUrl) : info),
      })
    }
    if (
      status &&
      url.startsWith('/api/helm/transactions/') &&
      url.endsWith('/status')
    ) {
      return json({
        tx_hash: url.split('/')[4] ?? '',
        status: 'confirmed',
        confirmations: 1,
        block_hash: '44'.repeat(32),
        height: 1,
        fee: 0,
        vsize: 100,
      })
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
type FetchMock = ReturnType<typeof stubApi>
const infoNodeUrls = (f: FetchMock) =>
  f.mock.calls
    .filter(([input]) => String(input) === '/api/helm/info')
    .map((call) => new Headers(call[1]?.headers).get('X-Helm-Node-URL'))
const infoRequested = (f: FetchMock) => infoNodeUrls(f).length > 0
const statusCalls = (f: FetchMock) =>
  f.mock.calls
    .filter(
      ([input]) =>
        String(input).startsWith('/api/helm/transactions/') &&
        String(input).endsWith('/status'),
    )
    .map(([input, init]) => ({
      hash: String(input).split('/')[4] ?? '',
      nodeUrl: new Headers(init?.headers).get('X-Helm-Node-URL'),
    }))
async function openNetwork(
  info: InfoOverride = {},
  options: Omit<ApiOptions, 'info'> = {},
) {
  const fetchMock = stubApi({ ...options, info })
  await renderReady()
  return fetchMock
}

function pollingRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: 'poll-record',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: '11'.repeat(32),
    accountId: 'account-poll',
    nodeProfileId: 'dedicated',
    networkId: REVISED_INFO.network_id,
    recipient: 'cc'.repeat(32),
    amount: '100',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}
async function withRepositories<T>(
  action: (repos: ReturnType<typeof createRepositories>) => Promise<T>,
): Promise<T> {
  const db = await openWalletDatabase({ name: DB_NAME })
  try {
    return await action(createRepositories(db))
  } finally {
    db.close()
  }
}
const broadcastSync = () => {
  const sync = createVaultSync()
  sync.post({ type: 'sync', at: Date.now() })
  sync.close()
}
async function seedCustomProfile(
  profile: NodeProfile,
  selectedProfileId?: string,
) {
  await withRepositories(async (repos) => {
    await saveCustomProfile(repos.settings, profile)
    if (selectedProfileId !== undefined)
      await repos.settings.put(SELECTED_PROFILE_KEY, selectedProfileId)
  })
}
async function seedVault(accountId: string) {
  const db = await openWalletDatabase({ name: DB_NAME })
  const vault = await VaultService.open({ db })
  const account = await newAccountRecord('Primary', {
    id: accountId,
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  await vault.create({ password: 'correct horse battery', account })
  await vault.close()
  return { db, account, repos: createRepositories(db) }
}
async function seedVaultAndData(options: {
  records: ActivityRecord[]
  profiles?: NodeProfile[]
}) {
  const { db, repos } = await seedVault('account-poll')
  for (const profile of options.profiles ?? [])
    await saveCustomProfile(repos.settings, profile)
  for (const record of options.records) await repos.activity.create(record)
  db.close()
}
async function seedRecoveryRecord() {
  const { db, account, repos } = await seedVault('account-recovered')
  await repos.activity.create({
    id: 'activity-recovered',
    planFingerprint: 'aa'.repeat(32),
    transactionHash: 'bb'.repeat(32),
    accountId: account.id,
    nodeProfileId: 'dedicated',
    recipient: 'cc'.repeat(32),
    amount: '100',
    fee: '0',
    status: 'submitting',
    confirmations: '0',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  db.close()
}
async function setupSelectionSync(mode: 'hold' | 'fail') {
  await seedCustomProfile(SEEDED_PROFILE)
  let current: AppContextValue | null = null
  render(
    <AppProviders databaseName={DB_NAME}>
      <Probe onApp={(value) => (current = value)} />
    </AppProviders>,
  )
  await waitForProbe('status', 'ready')
  const services = current!.services!
  const original = services.repos.settings.put.bind(services.repos.settings)
  let release: (() => void) | null = null
  const putSpy = vi
    .spyOn(services.repos.settings, 'put')
    .mockImplementation(async (key, value) => {
      if (key === SELECTED_PROFILE_KEY && mode === 'fail')
        throw new Error('selection write failed')
      if (key === SELECTED_PROFILE_KEY)
        await new Promise<void>((resolve) => {
          release = resolve
        })
      await original(key, value)
    })
  const syncPost = vi.fn()
  services.sync.post = syncPost
  return { putSpy, syncPost, release: () => release?.() }
}
async function openPolling(profiles: NodeProfile[], records: ActivityRecord[]) {
  await seedVaultAndData({ profiles, records })
  await renderReady()
}
const unlockAndPoll = async () => {
  await clickProbe('Unlock', 'poll-locked', 'false')
  await click('Poll now')
}

beforeEach(async () => {
  localStorage.clear()
  await deleteWalletDatabase(DB_NAME)
  stubConfig()
  user = userEvent.setup()
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (
        _name: string,
        _options: unknown,
        cb: () => Promise<unknown>,
      ) => cb(),
    },
  })
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await deleteWalletDatabase(DB_NAME)
})

describe('AppProviders', () => {
  it('boots the encrypted store, runtime config, and empty session once', async () => {
    render(
      <StrictMode>
        <AppProviders databaseName={DB_NAME}>
          <Probe />
        </AppProviders>
      </StrictMode>,
    )
    await waitForProbe('status', 'ready')
    expectTexts([
      ['vault', 'false:true:0'],
      ['node', 'Dedicated Node'],
      ['profiles', '1'],
      ['selected-profile', 'Dedicated Node'],
      ['accounts', '0'],
      ['selection', 'none'],
      ['config-error', 'none'],
    ])
  })
  it('reaches ready before recovery finishes and blocks sending meanwhile', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    render(
      <AppProviders databaseName={DB_NAME} recoveryGate={gate}>
        <Probe />
      </AppProviders>,
    )
    await waitForProbe('status', 'ready')
    expectTexts([
      ['reconciliation', 'false'],
      ['reconciliation-error', 'none'],
    ])
    release()
    await waitForProbe('reconciliation', 'true')
  })
  it('coalesces focus, pageshow, and visibilitychange into one re-read', async () => {
    await renderReady()
    const before = Number(byId('balance-version').textContent)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('pageshow'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() =>
      expect(Number(byId('balance-version').textContent)).toBe(before + 1),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(Number(byId('balance-version').textContent)).toBe(before + 1)
  })
  it('persists a theme change for the next mount', async () => {
    const first = renderProbe(Probe)
    await waitForProbe('status', 'ready')
    expect(byId('theme')).toHaveTextContent('system')
    await click('Dark')
    expectTexts([['theme', 'dark']])
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    first.unmount()
    await renderReady()
    expect(byId('theme')).toHaveTextContent('dark')
  })
  it('keeps the app usable when the runtime config request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )
    await renderReady()
    expectTexts([
      ['config-error', 'could not be loaded'],
      ['vault', 'false:true:0'],
    ])
  })
  it('marks an abandoned submitting record unknown at startup', async () => {
    await seedRecoveryRecord()
    await renderReady()
    await waitForProbe('recovered', '1')
    await clickProbe('Read record', 'record-status', 'submission_unknown')
  })
  it('probes a fresh revised /info response and returns its network binding', async () => {
    const fetchMock = await openNetwork()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await clickProbe(
      'Probe info',
      'network-probe-result',
      `${CUSTOM_URL}|${REVISED_INFO.network_id}|${REVISED_INFO.genesis_hash}`,
    )
    expect(infoNodeUrls(fetchMock)).toContain(CUSTOM_URL)
  })
  it('checks the selected profile binding and reports ready or mismatch', async () => {
    let fetchMock = await openNetwork()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await clickProbe('Check selected connection', 'network-connection', 'ready')
    expect(infoNodeUrls(fetchMock)).toContain(NODE_URL)
    cleanup()
    fetchMock = await openNetwork({ network_id: 'cc'.repeat(32) })
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await clickProbe(
      'Check selected connection',
      'network-connection',
      'mismatch',
    )
    expect(infoRequested(fetchMock)).toBe(true)
  })
  it('adds an unbound custom profile and confirms its network with a fresh probe', async () => {
    const fetchMock = await openNetwork()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await clickProbe('Add unbound custom', 'selected-profile-id', /custom-/u)
    expect(byId('network-selected-binding')).toHaveTextContent('null')
    await click('Confirm selected network')
    await waitForProbe('network-bound-result', REVISED_INFO.network_id)
    expectTexts([
      ['network-error', ''],
      ['network-selected-binding', REVISED_INFO.network_id],
    ])
    expect(infoRequested(fetchMock)).toBe(true)
  })
  it('rejects an unconfirmed binding when a fresh probe reports a different network', async () => {
    const fetchMock = await openNetwork({ network_id: 'ff'.repeat(32) })
    await clickProbe('Save bound custom', 'network-error', /different network/i)
    expect(byId('network-profiles')).not.toHaveTextContent('Bound node')
    expect(infoRequested(fetchMock)).toBe(true)
  })
  const urlEditCases: Array<
    [
      string,
      ((url: string) => Partial<typeof REVISED_INFO>) | undefined,
      string,
      string | RegExp,
    ]
  > = [
    [
      'allows a same-network URL edit with a fresh probe',
      undefined,
      EDITED_URL,
      '',
    ],
    [
      'rejects a different-network URL edit and preserves the saved binding',
      (url) => (url.endsWith(':5555') ? { network_id: 'ff'.repeat(32) } : {}),
      CUSTOM_URL,
      /different network/i,
    ],
  ]
  it.each(urlEditCases)(
    '%s',
    async (_name, override, expectedUrl, expectedError) => {
      const fetchMock = await openNetwork(override)
      await clickProbe('Save bound custom', 'network-selected-url', CUSTOM_URL)
      await clickProbe(
        'Edit selected URL',
        expectedError === '' ? 'network-selected-url' : 'network-error',
        expectedError === '' ? EDITED_URL : expectedError,
      )
      expectTexts([
        ['network-error', expectedError],
        ['network-selected-url', expectedUrl],
      ])
      if (expectedError === '')
        expect(infoNodeUrls(fetchMock)).toContain(EDITED_URL)
    },
  )
  it('reports a probe transport failure', async () => {
    await openNetwork({}, { rejectInfo: true })
    await clickProbe('Probe info', 'network-error', /could not be reached/i)
    expect(byId('network-probe-result')).toHaveTextContent('')
  })
  it('rejects stale custom profile snapshots across sequential edits', async () => {
    await openNetwork()
    await clickProbe('Add unbound custom', 'selected-profile-id', /custom-/u)
    await clickProbe(
      'Test stale edit',
      'network-error',
      /changed in another tab/i,
    )
    expect(byId('network-profiles')).toHaveTextContent(/First rename/u)
    expect(byId('network-profiles')).not.toHaveTextContent(/Stale rename/u)
  })
  it('aborts an in-flight connection check when selection changes', async () => {
    let infoSignal: AbortSignal | null | undefined
    let resolveInfo: (response: Response) => void = () => undefined
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const url = String(input)
      if (url === '/api/config') return Promise.resolve(configResponse())
      if (url === '/api/helm/info') {
        infoSignal = init?.signal
        return new Promise<Response>((resolve) => {
          resolveInfo = resolve
        })
      }
      return Promise.resolve(new Response('not found', { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)
    await renderReady()
    await click('Check selected connection')
    await waitForProbe('network-connection', 'checking')
    await clickProbe('Add unbound custom', 'selected-profile-id', /custom-/u)
    expect(infoSignal?.aborted).toBe(true)
    resolveInfo(json(REVISED_INFO))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(byId('network-connection')).toHaveTextContent('idle')
  })
  it('reloads custom profiles after a cross-tab sync message', async () => {
    await openNetwork()
    await seedCustomProfile({
      id: 'custom-external',
      name: 'External Node',
      baseUrl: 'http://127.0.0.1:7777',
      networkLabel: 'ext',
      dedicated: false,
    })
    broadcastSync()
    await waitForProbe('network-profiles', 'External Node')
  })
  it('marks the old profile cache stale when a new profile is selected', async () => {
    await renderReady()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await clickProbe('Switch', 'stale', 'true')
    expect(byId('selected-profile-id')).not.toHaveTextContent('dedicated')
  })
  it('persists the selected profile before publishing cross-tab sync', async () => {
    const { putSpy, syncPost, release } = await setupSelectionSync('hold')
    await click('Select seeded')
    await waitFor(() =>
      expect(putSpy).toHaveBeenCalledWith(
        SELECTED_PROFILE_KEY,
        'custom-seeded',
      ),
    )
    expect(syncPost).not.toHaveBeenCalled()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    await act(async () => {
      release()
    })
    await waitFor(() => expect(syncPost).toHaveBeenCalledTimes(1))
    await waitForProbe('selected-profile-id', 'custom-seeded')
    putSpy.mockRestore()
  })
  it('does not publish sync or change selection when selection persistence fails', async () => {
    const { putSpy, syncPost } = await setupSelectionSync('fail')
    await click('Select seeded')
    await waitForProbe('selection-error', 'selection write failed')
    expect(syncPost).not.toHaveBeenCalled()
    expect(byId('selected-profile-id')).toHaveTextContent('dedicated')
    putSpy.mockRestore()
  })
  const noProbeCases: Array<
    [string, NodeProfile | null, string, RegExp, string]
  > = [
    [
      'rejects confirming an already-bound custom profile without probing',
      {
        id: 'custom-bound',
        name: 'Bound node',
        baseUrl: CUSTOM_URL,
        networkLabel: 'local',
        dedicated: false,
        network: PILOT_BINDING,
      },
      'Confirm selected network',
      /already has a confirmed network binding/i,
      'custom-bound',
    ],
    [
      'rejects editing a profile that no longer exists before probing',
      null,
      'Edit missing profile',
      /no longer exists/i,
      'Missing node',
    ],
  ]
  it.each(noProbeCases)(
    '%s',
    async (_name, profile, button, error, absentName) => {
      if (profile !== null) await seedCustomProfile(profile, profile.id)
      const fetchMock = await openNetwork()
      if (profile !== null)
        expect(byId('selected-profile-id')).toHaveTextContent(profile.id)
      await clickProbe(button, 'network-error', error)
      if (profile === null)
        expect(byId('network-profiles')).not.toHaveTextContent(absentName)
      expect(infoRequested(fetchMock)).toBe(false)
    },
  )
  it('rejects a network confirmation whose fresh probe differs from the reviewed binding', async () => {
    await openNetwork({ network_id: 'ff'.repeat(32) })
    await clickProbe('Add unbound custom', 'selected-profile-id', /custom-/u)
    await clickProbe(
      'Confirm selected network',
      'network-error',
      /different network/i,
    )
    expect(byId('network-selected-binding')).toHaveTextContent('null')
  })
  it('polls only revised records for matching saved bound profiles using their URLs', async () => {
    const fetchMock = stubApi({
      status: true,
      info: (url) =>
        url === CUSTOM_URL ? { network_id: 'cc'.repeat(32) } : {},
    })
    const customOther: NodeProfile = {
      id: 'custom-other',
      name: 'Other node',
      baseUrl: CUSTOM_URL,
      networkLabel: 'other',
      dedicated: false,
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: REVISED_INFO.genesis_hash,
      },
    }
    await openPolling(
      [customOther],
      [
        pollingRecord({
          id: 'dedicated-record',
          transactionHash: '11'.repeat(32),
        }),
        pollingRecord({
          id: 'custom-record',
          nodeProfileId: customOther.id,
          networkId: 'cc'.repeat(32),
          transactionHash: '22'.repeat(32),
        }),
        pollingRecord({
          id: 'legacy-record',
          transactionHash: '33'.repeat(32),
          networkId: undefined,
        }),
        pollingRecord({
          id: 'mismatch-record',
          nodeProfileId: 'dedicated',
          networkId: 'cc'.repeat(32),
          transactionHash: '44'.repeat(32),
        }),
        pollingRecord({
          id: 'deleted-record',
          nodeProfileId: 'custom-deleted',
          networkId: REVISED_INFO.network_id,
          transactionHash: '55'.repeat(32),
        }),
      ],
    )
    expect(byId('poll-profiles')).toHaveTextContent(
      `custom-other:${CUSTOM_URL}`,
    )
    await unlockAndPoll()
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(2))
    const calls = statusCalls(fetchMock)
    expect(calls.map((call) => call.hash).sort()).toEqual([
      '11'.repeat(32),
      '22'.repeat(32),
    ])
    expect(calls.find((call) => call.hash === '11'.repeat(32))?.nodeUrl).toBe(
      NODE_URL,
    )
    expect(calls.find((call) => call.hash === '22'.repeat(32))?.nodeUrl).toBe(
      CUSTOM_URL,
    )
  })
  it('re-evaluates polling after cross-tab profile sync and skips deleted profiles', async () => {
    const fetchMock = stubApi({ status: true })
    const custom: NodeProfile = {
      id: 'custom-bound',
      name: 'Bound node',
      baseUrl: CUSTOM_URL,
      networkLabel: 'pilot',
      dedicated: false,
      network: { ...PILOT_BINDING },
    }
    await openPolling(
      [custom],
      [
        pollingRecord({
          id: 'custom-record',
          nodeProfileId: custom.id,
          transactionHash: '66'.repeat(32),
        }),
      ],
    )
    await unlockAndPoll()
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(1))
    await withRepositories((repos) =>
      saveCustomProfile(
        repos.settings,
        { ...custom, baseUrl: EDITED_URL },
        custom,
      ),
    )
    broadcastSync()
    await waitForProbe('poll-profiles', `custom-bound:${EDITED_URL}`)
    await click('Poll now')
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(2))
    expect(statusCalls(fetchMock).map((call) => call.nodeUrl)).toEqual([
      CUSTOM_URL,
      EDITED_URL,
    ])
    await withRepositories((repos) =>
      deleteCustomProfile(repos.settings, 'custom-bound'),
    )
    broadcastSync()
    await waitFor(() =>
      expect(byId('poll-profiles')).not.toHaveTextContent('custom-bound'),
    )
    await click('Poll now')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(statusCalls(fetchMock)).toHaveLength(2)
  })
})
