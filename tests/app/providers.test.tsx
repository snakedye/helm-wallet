import 'fake-indexeddb/auto'

import { StrictMode, useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useApp } from '../../src/app/appContext'
import type { AppContextValue } from '../../src/app/appContext'
import { AppProviders } from '../../src/app/providers'
import { THEME_STORAGE_KEY } from '../../src/app/theme'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import type { ActivityRecord } from '../../src/lib/storage/db'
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

function Probe() {
  const app = useApp()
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
      <span data-testid="accounts">{app.accounts.length}</span>
      <span data-testid="selection">{app.selectedAccountId ?? 'none'}</span>
      <span data-testid="config-error">
        {app.runtimeConfigError ?? 'none'}
      </span>
      <span data-testid="theme">{app.theme}</span>
      <span data-testid="balance-version">{app.balanceVersion}</span>
      <span data-testid="reconciliation">{String(app.reconciliationReady)}</span>
      <span data-testid="reconciliation-error">
        {app.reconciliationError ?? 'none'}
      </span>
      <button type="button" onClick={() => app.setTheme('dark')}>
        Dark
      </button>
    </div>
  )
}

function stubConfig(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          dedicatedNode: {
            name: 'Dedicated Node',
            baseUrl: 'http://helm-node:3333',
            networkLabel: 'helm-testnet',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ),
  )
}

function ProfileProbe() {
  const app = useApp()
  const [stale, setStale] = useState('')
  return (
    <div>
      <span data-testid="status">{app.status}</span>
      <span data-testid="selected-profile-id">
        {app.selectedProfileId ?? 'none'}
      </span>
      <span data-testid="stale">{stale}</span>
      <button
        type="button"
        onClick={() => {
          void (async () => {
            const services = app.services
            if (services === null) {
              return
            }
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
              baseUrl: 'http://127.0.0.1:4444',
              networkLabel: 'local',
            })
            const record = await services.repos.cache.get(
              'account-1',
              'dedicated',
            )
            setStale(String(record?.stale))
          })()
        }}
      >
        Switch
      </button>
    </div>
  )
}

const REVISED_INFO = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 1,
  profile: 'helm-revised-pilot-v1',
  network_id:
    '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
  genesis_hash:
    'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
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
const PILOT_BINDING = {
  networkId: REVISED_INFO.network_id,
  genesisHash: REVISED_INFO.genesis_hash,
}

function PollingProbe() {
  const app = useApp()
  const [error, setError] = useState('')
  const [polled, setPolled] = useState('')
  return (
    <div>
      <span data-testid="poll-status">{app.status}</span>
      <span data-testid="poll-locked">
        {String(app.vaultStatus?.locked ?? true)}
      </span>
      <span data-testid="poll-profiles">
        {app.profiles.map((profile) => `${profile.id}:${profile.baseUrl}`).join('|')}
      </span>
      <span data-testid="poll-error">{app.activityError ?? 'none'}</span>
      <span data-testid="poll-error-local">{error}</span>
      <span data-testid="poll-done">{polled}</span>
      <button
        type="button"
        onClick={() => {
          void (async () => {
            try {
              await app.services?.vault.unlock('correct horse battery')
              await app.refreshVaultStatus()
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'unlock failed')
            }
          })()
        }}
      >
        Unlock
      </button>
      <button
        type="button"
        onClick={() => {
          void (async () => {
            await app.pollActivityNow()
            setPolled('done')
          })()
        }}
      >
        Poll now
      </button>
    </div>
  )
}

function pollingRecord(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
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

async function seedVaultAndData(options: {
  records: ActivityRecord[]
  profiles?: NodeProfile[]
}): Promise<void> {
  const db = await openWalletDatabase({ name: DB_NAME })
  const vault = await VaultService.open({ db })
  const account = await newAccountRecord('Primary', {
    id: 'account-poll',
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  await vault.create({
    password: 'correct horse battery',
    account,
  })
  await vault.close()
  const repos = createRepositories(db)
  for (const profile of options.profiles ?? []) {
    await saveCustomProfile(repos.settings, profile)
  }
  for (const record of options.records) {
    await repos.activity.create(record)
  }
  db.close()
}

function stubStatusFetch(
  infoByUrl: Record<string, Partial<typeof REVISED_INFO>> = {},
): ReturnType<typeof vi.fn<typeof fetch>> {
  const configBody = JSON.stringify({
    dedicatedNode: {
      name: 'Dedicated Node',
      baseUrl: 'http://helm-node:3333',
      networkLabel: 'helm-testnet',
    },
  })
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/config') {
      return new Response(configBody, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url === '/api/helm/info') {
      const nodeUrl = new Headers(init?.headers).get('X-Helm-Node-URL') ?? ''
      const overrides = infoByUrl[nodeUrl] ?? {}
      return new Response(JSON.stringify({ ...REVISED_INFO, ...overrides }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.startsWith('/api/helm/transactions/') && url.endsWith('/status')) {
      const hash = url.split('/')[4] ?? ''
      return new Response(
        JSON.stringify({
          tx_hash: hash,
          status: 'confirmed',
          confirmations: 1,
          block_hash: '44'.repeat(32),
          height: 1,
          fee: 0,
          vsize: 100,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function statusCalls(
  fetchMock: ReturnType<typeof stubStatusFetch>,
): Array<{ hash: string; nodeUrl: string | null }> {
  return fetchMock.mock.calls
    .filter(
      ([input]) =>
        String(input).startsWith('/api/helm/transactions/') &&
        String(input).endsWith('/status'),
    )
    .map(([input, init]) => ({
      hash: String(input).split('/')[4] ?? '',
      nodeUrl: new Headers(init?.headers).get('X-Helm-Node-URL'),
    }))
}

function stubConfigAndInfo(
  infoOverrides:
    | Partial<typeof REVISED_INFO>
    | ((nodeUrl: string) => Partial<typeof REVISED_INFO>) = {},
  options: { rejectInfo?: boolean } = {},
): ReturnType<typeof vi.fn<typeof fetch>> {
  const configBody = JSON.stringify({
    dedicatedNode: {
      name: 'Dedicated Node',
      baseUrl: 'http://helm-node:3333',
      networkLabel: 'helm-testnet',
    },
  })
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/config') {
      return new Response(configBody, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url === '/api/helm/info') {
      if (options.rejectInfo === true) {
        throw new TypeError('fetch failed')
      }
      const nodeUrl = new Headers(init?.headers).get('X-Helm-Node-URL') ?? ''
      const overrides =
        typeof infoOverrides === 'function'
          ? infoOverrides(nodeUrl)
          : infoOverrides
      return new Response(JSON.stringify({ ...REVISED_INFO, ...overrides }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function NetworkProbe() {
  const app = useApp()
  const [probeResult, setProbeResult] = useState('')
  const [boundResult, setBoundResult] = useState('')
  const [networkError, setNetworkError] = useState('')
  return (
    <div>
      <span data-testid="network-status">{app.status}</span>
      <span data-testid="network-selected-profile">
        {app.selectedProfileId ?? 'none'}
      </span>
      <span data-testid="network-selected-binding">
        {JSON.stringify(app.selectedProfile?.network ?? null)}
      </span>
      <span data-testid="network-selected-url">
        {app.selectedProfile?.baseUrl ?? 'none'}
      </span>
      <span data-testid="network-profiles">
        {app.profiles.map((profile) => profile.name).join(',')}
      </span>
      <span data-testid="network-probe-result">{probeResult}</span>
      <span data-testid="network-bound-result">{boundResult}</span>
      <span data-testid="network-error">{networkError}</span>
      <span data-testid="network-connection">{app.nodeConnection}</span>
      <button
        type="button"
        onClick={() => {
          const target = app.selectedProfile
          if (target !== null) {
            void app.checkConnection(target)
          }
        }}
      >
        Check selected connection
      </button>
      <button
        type="button"
        onClick={() => {
          void app
            .probeProfile({ baseUrl: 'http://127.0.0.1:4444/' })
            .then((probe) =>
              setProbeResult(
                `${probe.baseUrl}|${probe.binding.networkId}|${probe.binding.genesisHash}`,
              ),
            )
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'probe failed',
              ),
            )
        }}
      >
        Probe info
      </button>
      <button
        type="button"
        onClick={() => {
          void app
            .saveProfile({
              name: 'Custom node',
              baseUrl: 'http://127.0.0.1:4444',
              networkLabel: 'local',
            })
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'save failed',
              ),
            )
        }}
      >
        Add unbound custom
      </button>
      <button
        type="button"
        onClick={() => {
          void app
            .saveProfile({
              name: 'Bound node',
              baseUrl: 'http://127.0.0.1:4444',
              networkLabel: 'local',
              network: PILOT_BINDING,
            })
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'save failed',
              ),
            )
        }}
      >
        Save bound custom
      </button>
      <button
        type="button"
        onClick={() => {
          const snapshot = app.selectedProfile
          if (snapshot === null) {
            return
          }
          void app
            .saveProfile({
              id: snapshot.id,
              name: snapshot.name,
              baseUrl: 'http://127.0.0.1:5555',
              networkLabel: snapshot.networkLabel,
              expectedProfile: snapshot,
              ...(snapshot.network === undefined
                ? {}
                : { network: snapshot.network }),
            })
            .then((profile) =>
              setBoundResult(JSON.stringify(profile.network ?? null)),
            )
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'edit failed',
              ),
            )
        }}
      >
        Edit selected URL
      </button>
      <button
        type="button"
        onClick={() => {
          const snapshot = app.selectedProfile
          if (snapshot === null) {
            return
          }
          void (async () => {
            try {
              await app.saveProfile({
                id: snapshot.id,
                name: 'First rename',
                baseUrl: snapshot.baseUrl,
                networkLabel: snapshot.networkLabel,
                expectedProfile: snapshot,
              })
              await app.saveProfile({
                id: snapshot.id,
                name: 'Stale rename',
                baseUrl: snapshot.baseUrl,
                networkLabel: snapshot.networkLabel,
                expectedProfile: snapshot,
              })
            } catch (error) {
              setNetworkError(
                error instanceof Error ? error.message : 'stale edit failed',
              )
            }
          })()
        }}
      >
        Test stale edit
      </button>
      <button
        type="button"
        onClick={() => {
          const id = app.selectedProfileId
          if (id === null) {
            return
          }
          void app
            .confirmProfileNetwork(id, PILOT_BINDING)
            .then((profile) =>
              setBoundResult(JSON.stringify(profile.network ?? null)),
            )
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'confirm failed',
              ),
            )
        }}
      >
        Confirm selected network
      </button>
      <button
        type="button"
        onClick={() => {
          const missing: NodeProfile = {
            id: 'custom-missing',
            name: 'Missing node',
            baseUrl: 'http://127.0.0.1:4444',
            networkLabel: 'local',
            dedicated: false,
          }
          void app
            .saveProfile({
              id: missing.id,
              name: missing.name,
              baseUrl: missing.baseUrl,
              networkLabel: missing.networkLabel,
              expectedProfile: missing,
            })
            .catch((error: unknown) =>
              setNetworkError(
                error instanceof Error ? error.message : 'save failed',
              ),
            )
        }}
      >
        Edit missing profile
      </button>
    </div>
  )
}

function SelectionProbe({
  onApp,
}: {
  onApp: (app: AppContextValue) => void
}) {
  const app = useApp()
  const [error, setError] = useState('')
  onApp(app)
  return (
    <div>
      <span data-testid="selection-status">{app.status}</span>
      <span data-testid="selection-value">
        {app.selectedProfileId ?? 'none'}
      </span>
      <span data-testid="selection-error">{error}</span>
      <button
        type="button"
        onClick={() => {
          void app.selectProfile('custom-seeded').catch((caught: unknown) => {
            setError(caught instanceof Error ? caught.message : 'failed')
          })
        }}
      >
        Select seeded
      </button>
    </div>
  )
}

function RecoveryProbe() {
  const app = useApp()
  const [recordStatus, setRecordStatus] = useState('')
  return (
    <div>
      <span data-testid="status">{app.status}</span>
      <span data-testid="recovered">{app.recoveredActivityCount}</span>
      <button
        type="button"
        onClick={() => {
          void (async () => {
            const record = await app.services?.repos.activity.get(
              'activity-recovered',
            )
            setRecordStatus(record?.status ?? 'missing')
          })()
        }}
      >
        Read record
      </button>
      <span data-testid="record-status">{recordStatus}</span>
    </div>
  )
}

beforeEach(async () => {
  localStorage.clear()
  await deleteWalletDatabase(DB_NAME)
  stubConfig()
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

    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('vault')).toHaveTextContent('false:true:0')
    expect(screen.getByTestId('node')).toHaveTextContent('Dedicated Node')
    expect(screen.getByTestId('profiles')).toHaveTextContent('1')
    expect(screen.getByTestId('selected-profile')).toHaveTextContent(
      'Dedicated Node',
    )
    expect(screen.getByTestId('accounts')).toHaveTextContent('0')
    expect(screen.getByTestId('selection')).toHaveTextContent('none')
    expect(screen.getByTestId('config-error')).toHaveTextContent('none')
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

    // The shell is usable while recovery is still outstanding.
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('reconciliation')).toHaveTextContent('false')
    expect(screen.getByTestId('reconciliation-error')).toHaveTextContent('none')

    release()
    await waitFor(() =>
      expect(screen.getByTestId('reconciliation')).toHaveTextContent('true'),
    )
  })

  it('coalesces focus, pageshow, and visibilitychange into one re-read', async () => {
    render(
      <AppProviders databaseName={DB_NAME}>
        <Probe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    const before = Number(screen.getByTestId('balance-version').textContent)

    // A single visible transition fires all three events in quick succession.
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('pageshow'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() =>
      expect(Number(screen.getByTestId('balance-version').textContent)).toBe(
        before + 1,
      ),
    )
    // Give any duplicate timers a chance to run before asserting the count.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(Number(screen.getByTestId('balance-version').textContent)).toBe(
      before + 1,
    )
  })

  it('persists a theme change for the next mount', async () => {
    const user = userEvent.setup()
    const first = render(
      <AppProviders databaseName={DB_NAME}>
        <Probe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('theme')).toHaveTextContent('system')

    await user.click(screen.getByRole('button', { name: 'Dark' }))
    expect(screen.getByTestId('theme')).toHaveTextContent('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    first.unmount()
    render(
      <AppProviders databaseName={DB_NAME}>
        <Probe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('theme')).toHaveTextContent('dark')
  })

  it('keeps the app usable when the runtime config request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )

    render(
      <AppProviders databaseName={DB_NAME}>
        <Probe />
      </AppProviders>,
    )

    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('config-error')).toHaveTextContent(
      'could not be loaded',
    )
    expect(screen.getByTestId('vault')).toHaveTextContent('false:true:0')
  })

  it('marks an abandoned submitting record unknown at startup', async () => {
    const user = userEvent.setup()
    const db = await openWalletDatabase({ name: DB_NAME })
    const vault = await VaultService.open({ db })
    const account = await newAccountRecord('Primary', {
      id: 'account-recovered',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    await vault.create({
      password: 'correct horse battery',
      account,
    })
    await vault.close()
    const repos = createRepositories(db)
    const record: ActivityRecord = {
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
    }
    await repos.activity.create(record)
    db.close()

    render(
      <AppProviders databaseName={DB_NAME}>
        <RecoveryProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    await waitFor(() =>
      expect(screen.getByTestId('recovered')).toHaveTextContent('1'),
    )

    await user.click(screen.getByRole('button', { name: 'Read record' }))
    await waitFor(() =>
      expect(screen.getByTestId('record-status')).toHaveTextContent(
        'submission_unknown',
      ),
    )
  })

  it('probes a fresh revised /info response and returns its network binding', async () => {
    const user = userEvent.setup()
    const fetchMock = stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
      'dedicated',
    )

    await user.click(screen.getByRole('button', { name: 'Probe info' }))
    await waitFor(() =>
      expect(screen.getByTestId('network-probe-result')).toHaveTextContent(
        `http://127.0.0.1:4444|${REVISED_INFO.network_id}|${REVISED_INFO.genesis_hash}`,
      ),
    )
    const infoCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/api/helm/info',
    )
    expect(infoCall).toBeDefined()
    expect(new Headers(infoCall?.[1]?.headers).get('X-Helm-Node-URL')).toBe(
      'http://127.0.0.1:4444',
    )
  })

  it('checks the selected profile binding and reports ready or mismatch', async () => {
    const user = userEvent.setup()
    let fetchMock = stubConfigAndInfo()
    const first = render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
      'dedicated',
    )
    await user.click(
      screen.getByRole('button', { name: 'Check selected connection' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-connection')).toHaveTextContent(
        'ready',
      ),
    )
    const readyCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/api/helm/info',
    )
    expect(
      new Headers(readyCall?.[1]?.headers).get('X-Helm-Node-URL'),
    ).toBe('http://helm-node:3333')
    first.unmount()

    fetchMock = stubConfigAndInfo({ network_id: 'cc'.repeat(32) })
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
      'dedicated',
    )
    await user.click(
      screen.getByRole('button', { name: 'Check selected connection' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-connection')).toHaveTextContent(
        'mismatch',
      ),
    )
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/helm/info',
      ),
    ).toBe(true)
  })

  it('adds an unbound custom profile and confirms its network with a fresh probe', async () => {
    const user = userEvent.setup()
    const fetchMock = stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
      'dedicated',
    )

    await user.click(
      screen.getByRole('button', { name: 'Add unbound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
        /custom-/u,
      ),
    )
    expect(screen.getByTestId('network-selected-binding')).toHaveTextContent(
      'null',
    )

    await user.click(
      screen.getByRole('button', { name: 'Confirm selected network' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-bound-result')).toHaveTextContent(
        REVISED_INFO.network_id,
      ),
    )
    expect(screen.getByTestId('network-error')).toHaveTextContent('')
    expect(screen.getByTestId('network-selected-binding')).toHaveTextContent(
      REVISED_INFO.network_id,
    )
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/helm/info',
      ),
    ).toBe(true)
  })

  it('rejects an unconfirmed binding when a fresh probe reports a different network', async () => {
    const user = userEvent.setup()
    const fetchMock = stubConfigAndInfo({ network_id: 'ff'.repeat(32) })
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(
      screen.getByRole('button', { name: 'Save bound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /different network/i,
      ),
    )
    expect(screen.getByTestId('network-profiles')).not.toHaveTextContent(
      'Bound node',
    )
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/helm/info',
      ),
    ).toBe(true)
  })

  it('allows a same-network URL edit with a fresh probe', async () => {
    const user = userEvent.setup()
    const fetchMock = stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(
      screen.getByRole('button', { name: 'Save bound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-url')).toHaveTextContent(
        'http://127.0.0.1:4444',
      ),
    )
    await user.click(
      screen.getByRole('button', { name: 'Edit selected URL' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-url')).toHaveTextContent(
        'http://127.0.0.1:5555',
      ),
    )
    expect(screen.getByTestId('network-error')).toHaveTextContent('')
    const infoUrls = fetchMock.mock.calls
      .filter(([input]) => String(input) === '/api/helm/info')
      .map((call) => new Headers(call[1]?.headers).get('X-Helm-Node-URL'))
    expect(infoUrls).toContain('http://127.0.0.1:5555')
  })

  it('rejects a different-network URL edit and preserves the saved binding', async () => {
    const user = userEvent.setup()
    stubConfigAndInfo((nodeUrl) =>
      nodeUrl.endsWith(':5555')
        ? { network_id: 'ff'.repeat(32) }
        : {},
    )
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(
      screen.getByRole('button', { name: 'Save bound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-url')).toHaveTextContent(
        'http://127.0.0.1:4444',
      ),
    )
    await user.click(
      screen.getByRole('button', { name: 'Edit selected URL' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /different network/i,
      ),
    )
    expect(screen.getByTestId('network-selected-url')).toHaveTextContent(
      'http://127.0.0.1:4444',
    )
  })

  it('reports a probe transport failure', async () => {
    const user = userEvent.setup()
    stubConfigAndInfo({}, { rejectInfo: true })
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(screen.getByRole('button', { name: 'Probe info' }))
    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /could not be reached/i,
      ),
    )
    expect(screen.getByTestId('network-probe-result')).toHaveTextContent('')
  })

  it('rejects stale custom profile snapshots across sequential edits', async () => {
    const user = userEvent.setup()
    stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    await user.click(
      screen.getByRole('button', { name: 'Add unbound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
        /custom-/u,
      ),
    )

    await user.click(screen.getByRole('button', { name: 'Test stale edit' }))
    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /changed in another tab/i,
      ),
    )
    expect(screen.getByTestId('network-profiles')).toHaveTextContent(
      /First rename/u,
    )
    expect(screen.getByTestId('network-profiles')).not.toHaveTextContent(
      /Stale rename/u,
    )
  })

  it('aborts an in-flight connection check when selection changes', async () => {
    const user = userEvent.setup()
    const configBody = JSON.stringify({
      dedicatedNode: {
        name: 'Dedicated Node',
        baseUrl: 'http://helm-node:3333',
        networkLabel: 'helm-testnet',
      },
    })
    let infoSignal: AbortSignal | null | undefined
    let resolveInfo: (response: Response) => void = () => undefined
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const url = String(input)
      if (url === '/api/config') {
        return Promise.resolve(
          new Response(configBody, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      if (url === '/api/helm/info') {
        infoSignal = init?.signal
        return new Promise<Response>((resolve) => {
          resolveInfo = resolve
        })
      }
      return Promise.resolve(new Response('not found', { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(
      screen.getByRole('button', { name: 'Check selected connection' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-connection')).toHaveTextContent(
        'checking',
      ),
    )
    await user.click(
      screen.getByRole('button', { name: 'Add unbound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
        /custom-/u,
      ),
    )
    expect(infoSignal?.aborted).toBe(true)
    resolveInfo(
      new Response(JSON.stringify(REVISED_INFO), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByTestId('network-connection')).toHaveTextContent('idle')
  })

  it('reloads custom profiles after a cross-tab sync message', async () => {
    stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    const otherDb = await openWalletDatabase({ name: DB_NAME })
    try {
      const repos = createRepositories(otherDb)
      await saveCustomProfile(repos.settings, {
        id: 'custom-external',
        name: 'External Node',
        baseUrl: 'http://127.0.0.1:7777',
        networkLabel: 'ext',
        dedicated: false,
      })
    } finally {
      otherDb.close()
    }
    const externalSync = createVaultSync()
    externalSync.post({ type: 'sync', at: Date.now() })
    externalSync.close()
    await waitFor(() =>
      expect(screen.getByTestId('network-profiles')).toHaveTextContent(
        'External Node',
      ),
    )
  })

  it('marks the old profile cache stale when a new profile is selected', async () => {
    const user = userEvent.setup()
    render(
      <AppProviders databaseName={DB_NAME}>
        <ProfileProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('selected-profile-id')).toHaveTextContent(
      'dedicated',
    )

    await user.click(screen.getByRole('button', { name: 'Switch' }))
    await waitFor(() =>
      expect(screen.getByTestId('stale')).toHaveTextContent('true'),
    )
    expect(screen.getByTestId('selected-profile-id')).not.toHaveTextContent(
      'dedicated',
    )
  })

  it('persists the selected profile before publishing cross-tab sync', async () => {
    const user = userEvent.setup()
    const db = await openWalletDatabase({ name: DB_NAME })
    try {
      await saveCustomProfile(createRepositories(db).settings, {
        id: 'custom-seeded',
        name: 'Seeded node',
        baseUrl: 'http://127.0.0.1:4444',
        networkLabel: 'local',
        dedicated: false,
      })
    } finally {
      db.close()
    }
    let currentApp: AppContextValue | null = null
    render(
      <AppProviders databaseName={DB_NAME}>
        <SelectionProbe onApp={(value) => (currentApp = value)} />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('selection-status')).toHaveTextContent('ready'),
    )
    const services = currentApp!.services!
    const originalPut = services.repos.settings.put.bind(
      services.repos.settings,
    )
    let holdSelectionPut = false
    let releaseSelectionPut: (() => void) | null = null
    const putSpy = vi
      .spyOn(services.repos.settings, 'put')
      .mockImplementation(async (key, value) => {
        if (holdSelectionPut && key === SELECTED_PROFILE_KEY) {
          await new Promise<void>((resolve) => {
            releaseSelectionPut = resolve
          })
        }
        await originalPut(key, value)
      })
    const syncPost = vi.fn()
    services.sync.post = syncPost
    holdSelectionPut = true

    await user.click(screen.getByRole('button', { name: 'Select seeded' }))
    await waitFor(() =>
      expect(putSpy).toHaveBeenCalledWith(SELECTED_PROFILE_KEY, 'custom-seeded'),
    )
    expect(syncPost).not.toHaveBeenCalled()
    expect(screen.getByTestId('selection-value')).toHaveTextContent('dedicated')

    await act(async () => {
      releaseSelectionPut?.()
    })
    await waitFor(() => expect(syncPost).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByTestId('selection-value')).toHaveTextContent(
        'custom-seeded',
      ),
    )
    putSpy.mockRestore()
  })

  it('does not publish sync or change selection when selection persistence fails', async () => {
    const user = userEvent.setup()
    const db = await openWalletDatabase({ name: DB_NAME })
    try {
      await saveCustomProfile(createRepositories(db).settings, {
        id: 'custom-seeded',
        name: 'Seeded node',
        baseUrl: 'http://127.0.0.1:4444',
        networkLabel: 'local',
        dedicated: false,
      })
    } finally {
      db.close()
    }
    let currentApp: AppContextValue | null = null
    render(
      <AppProviders databaseName={DB_NAME}>
        <SelectionProbe onApp={(value) => (currentApp = value)} />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('selection-status')).toHaveTextContent('ready'),
    )
    const services = currentApp!.services!
    const originalPut = services.repos.settings.put.bind(
      services.repos.settings,
    )
    const putSpy = vi
      .spyOn(services.repos.settings, 'put')
      .mockImplementation(async (key, value) => {
        if (key === SELECTED_PROFILE_KEY) {
          throw new Error('selection write failed')
        }
        await originalPut(key, value)
      })
    const syncPost = vi.fn()
    services.sync.post = syncPost

    await user.click(screen.getByRole('button', { name: 'Select seeded' }))

    await waitFor(() =>
      expect(screen.getByTestId('selection-error')).toHaveTextContent(
        'selection write failed',
      ),
    )
    expect(syncPost).not.toHaveBeenCalled()
    expect(screen.getByTestId('selection-value')).toHaveTextContent('dedicated')
    putSpy.mockRestore()
  })

  it('rejects confirming an already-bound custom profile without probing', async () => {
    const user = userEvent.setup()
    const db = await openWalletDatabase({ name: DB_NAME })
    try {
      const repos = createRepositories(db)
      await saveCustomProfile(repos.settings, {
        id: 'custom-bound',
        name: 'Bound node',
        baseUrl: 'http://127.0.0.1:4444',
        networkLabel: 'local',
        dedicated: false,
        network: PILOT_BINDING,
      })
      await repos.settings.put(SELECTED_PROFILE_KEY, 'custom-bound')
    } finally {
      db.close()
    }
    const fetchMock = stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
      'custom-bound',
    )

    await user.click(
      screen.getByRole('button', { name: 'Confirm selected network' }),
    )

    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /already has a confirmed network binding/i,
      ),
    )
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/helm/info',
      ),
    ).toBe(false)
  })

  it('rejects editing a profile that no longer exists before probing', async () => {
    const user = userEvent.setup()
    const fetchMock = stubConfigAndInfo()
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )

    await user.click(
      screen.getByRole('button', { name: 'Edit missing profile' }),
    )

    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /no longer exists/i,
      ),
    )
    expect(screen.getByTestId('network-profiles')).not.toHaveTextContent(
      'Missing node',
    )
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === '/api/helm/info',
      ),
    ).toBe(false)
  })

  it('rejects a network confirmation whose fresh probe differs from the reviewed binding', async () => {
    const user = userEvent.setup()
    stubConfigAndInfo({ network_id: 'ff'.repeat(32) })
    render(
      <AppProviders databaseName={DB_NAME}>
        <NetworkProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-status')).toHaveTextContent('ready'),
    )
    await user.click(
      screen.getByRole('button', { name: 'Add unbound custom' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-selected-profile')).toHaveTextContent(
        /custom-/u,
      ),
    )

    await user.click(
      screen.getByRole('button', { name: 'Confirm selected network' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('network-error')).toHaveTextContent(
        /different network/i,
      ),
    )
    expect(screen.getByTestId('network-selected-binding')).toHaveTextContent(
      'null',
    )
  })

  it('polls only revised records for matching saved bound profiles using their URLs', async () => {
    const user = userEvent.setup()
    const fetchMock = stubStatusFetch({
      'http://127.0.0.1:4444': { network_id: 'cc'.repeat(32) },
    })
    const customOther: NodeProfile = {
      id: 'custom-other',
      name: 'Other node',
      baseUrl: 'http://127.0.0.1:4444',
      networkLabel: 'other',
      dedicated: false,
      network: {
        networkId: 'cc'.repeat(32),
        genesisHash: REVISED_INFO.genesis_hash,
      },
    }
    await seedVaultAndData({
      profiles: [customOther],
      records: [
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
    })
    render(
      <AppProviders databaseName={DB_NAME}>
        <PollingProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('poll-status')).toHaveTextContent('ready'),
    )
    expect(screen.getByTestId('poll-profiles')).toHaveTextContent(
      'custom-other:http://127.0.0.1:4444',
    )
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await waitFor(() =>
      expect(screen.getByTestId('poll-locked')).toHaveTextContent('false'),
    )
    await user.click(screen.getByRole('button', { name: 'Poll now' }))
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(2))
    const calls = statusCalls(fetchMock)
    expect(calls.map((call) => call.hash).sort()).toEqual([
      '11'.repeat(32),
      '22'.repeat(32),
    ])
    expect(
      calls.find((call) => call.hash === '11'.repeat(32))?.nodeUrl,
    ).toBe('http://helm-node:3333')
    expect(
      calls.find((call) => call.hash === '22'.repeat(32))?.nodeUrl,
    ).toBe('http://127.0.0.1:4444')
  })

  it('re-evaluates polling after cross-tab profile sync and skips deleted profiles', async () => {
    const user = userEvent.setup()
    const fetchMock = stubStatusFetch()
    const custom: NodeProfile = {
      id: 'custom-bound',
      name: 'Bound node',
      baseUrl: 'http://127.0.0.1:4444',
      networkLabel: 'pilot',
      dedicated: false,
      network: { ...PILOT_BINDING },
    }
    await seedVaultAndData({
      profiles: [custom],
      records: [
        pollingRecord({
          id: 'custom-record',
          nodeProfileId: custom.id,
          transactionHash: '66'.repeat(32),
        }),
      ],
    })
    render(
      <AppProviders databaseName={DB_NAME}>
        <PollingProbe />
      </AppProviders>,
    )
    await waitFor(() =>
      expect(screen.getByTestId('poll-status')).toHaveTextContent('ready'),
    )
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await waitFor(() =>
      expect(screen.getByTestId('poll-locked')).toHaveTextContent('false'),
    )
    await user.click(screen.getByRole('button', { name: 'Poll now' }))
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(1))

    const otherDb = await openWalletDatabase({ name: DB_NAME })
    try {
      const repos = createRepositories(otherDb)
      await saveCustomProfile(
        repos.settings,
        { ...custom, baseUrl: 'http://127.0.0.1:5555' },
        custom,
      )
    } finally {
      otherDb.close()
    }
    const sync = createVaultSync()
    sync.post({ type: 'sync', at: Date.now() })
    sync.close()
    await waitFor(() =>
      expect(screen.getByTestId('poll-profiles')).toHaveTextContent(
        'custom-bound:http://127.0.0.1:5555',
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Poll now' }))
    await waitFor(() => expect(statusCalls(fetchMock)).toHaveLength(2))
    expect(statusCalls(fetchMock).map((call) => call.nodeUrl)).toEqual([
      'http://127.0.0.1:4444',
      'http://127.0.0.1:5555',
    ])

    const deleteDb = await openWalletDatabase({ name: DB_NAME })
    try {
      await deleteCustomProfile(
        createRepositories(deleteDb).settings,
        'custom-bound',
      )
    } finally {
      deleteDb.close()
    }
    const deleteSync = createVaultSync()
    deleteSync.post({ type: 'sync', at: Date.now() })
    deleteSync.close()
    await waitFor(() =>
      expect(screen.getByTestId('poll-profiles')).not.toHaveTextContent(
        'custom-bound',
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Poll now' }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(statusCalls(fetchMock)).toHaveLength(2)
  })
})
