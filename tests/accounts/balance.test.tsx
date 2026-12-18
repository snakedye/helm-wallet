import 'fake-indexeddb/auto'

import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HelmClient } from '../../src/lib/helm/client'
import { makeUtxo, toUtxoPage } from '../workflows/fixtures'
import * as scenario from '../fixtures/accountsScenario'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useAccountBalance', () => {
  it('reports unknown instead of zero when no successful read exists', async () => {
    const opened = await scenario.storage()
    scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    scenario.expectBalance({ amount: 'null' })
  })

  it('reports fresh when cache epoch matches and stale otherwise', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache())
    const view = scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ freshness: 'fresh' }))
    scenario.expectBalance({ amount: '150' })
    await opened.repos.reconciliation.bump(
      scenario.ACCOUNT.id,
      scenario.NODE_PROFILE.id,
      'submission',
      () => 0,
    )
    view.unmount()
    scenario.renderProbe(opened, { overrides: { balanceVersion: 1 } })
    await waitFor(() => scenario.expectBalance({ freshness: 'stale' }))
    scenario.expectBalance({ amount: '150' })
  })

  it('withholds Spendable when migrated components are unknown', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(
      scenario.cache({
        amount: '180',
        spendableAmount: '0',
        componentsKnown: false,
        stale: true,
      }),
    )
    scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ freshness: 'stale' }))
    scenario.expectBalance({
      amount: '180',
      spendable: 'null',
      components: 'false',
    })
  })

  it.each([
    ['legacy unscoped cache rows', scenario.cache({ networkId: undefined })],
    [
      'mismatched network rows',
      scenario.cache({ networkId: 'ff'.repeat(32), amount: '999' }),
    ],
  ] as const)('hides %s', async (_label, row) => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(row)
    scenario.renderProbe(opened, { overrides: { nodeConnection: 'ready' } })
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    scenario.expectBalance({ amount: 'null', spendable: 'null' })
  })

  it('hides a cache row left behind after the same profile ID is rebound to another network', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(
      scenario.cache({ networkId: scenario.NETWORK_ID, amount: '500' }),
    )
    scenario.renderProbe(opened, {
      overrides: { nodeConnection: 'ready' },
      profile: scenario.REBOUND_PROFILE,
    })
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    scenario.expectBalance({ amount: 'null', spendable: 'null' })
  })

  it('shows matching network cache only for a bound profile', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache({ amount: '500' }))
    scenario.renderProbe(opened, {
      overrides: { nodeConnection: 'ready' },
      profile: scenario.UNBOUND_PROFILE,
    })
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    scenario.expectBalance({ amount: 'null', canPrepare: 'no' })
  })

  it('exposes unresolved payment caveats for the active network only', async () => {
    const opened = await scenario.storage()
    await opened.repos.activity.put(
      scenario.pendingActivity({
        id: 'activity-matching',
        networkId: scenario.NETWORK_ID,
      }),
    )
    await opened.repos.activity.put(
      scenario.pendingActivity({ id: 'activity-legacy' }),
    )
    await opened.repos.activity.put(
      scenario.pendingActivity({
        id: 'activity-other-network',
        networkId: 'ff'.repeat(32),
      }),
    )
    scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ pending: '1' }))
  })

  it('reports unknown while reconciliation is not ready', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache())
    scenario.renderProbe(opened, { overrides: { reconciliationReady: false } })
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    scenario.expectBalance({ amount: 'null', canPrepare: 'no' })
  })

  it.each([
    'checking',
    'syncing',
    'unbound',
    'mismatch',
    'unreachable',
    'incompatible',
  ] as const)(
    'keeps matching values visible as stale and blocks preparation while %s',
    async (state) => {
      const opened = await scenario.storage()
      await opened.repos.cache.put(scenario.cache({ amount: '150' }))
      scenario.renderProbe(opened, { overrides: { nodeConnection: state } })
      await waitFor(() => scenario.expectBalance({ freshness: 'stale' }))
      scenario.expectBalance({ amount: '150', canPrepare: 'no' })
    },
  )

  it('allows preparation only for a ready nonsyncing connection with a fresh matching balance', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache({ amount: '150' }))
    scenario.renderProbe(opened, { overrides: { nodeConnection: 'ready' } })
    await waitFor(() => scenario.expectBalance({ freshness: 'fresh' }))
    scenario.expectBalance({ canPrepare: 'yes' })
    cleanup()
    scenario.renderProbe(opened, {
      overrides: { nodeConnection: 'ready', nodeSyncing: true },
    })
    await waitFor(() => scenario.expectBalance({ freshness: 'stale' }))
    scenario.expectBalance({ canPrepare: 'no' })
  })

  it('propagates a non-ready refresh state to the app connection check', async () => {
    const opened = await scenario.storage()
    vi.spyOn(HelmClient.prototype, 'getInfo').mockResolvedValue({
      ...scenario.INFO,
      network_id: 'ff'.repeat(32),
    })
    const checkConnection = vi.fn(async () => undefined)
    scenario.renderProbe(opened, { overrides: { checkConnection } })
    scenario.clickRefresh()
    await waitFor(() =>
      expect(checkConnection).toHaveBeenCalledWith(scenario.NODE_PROFILE),
    )
  })

  it('keeps matching stale cache visible and blocks preparation when refresh reports syncing', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache({ amount: '150' }))
    vi.spyOn(HelmClient.prototype, 'getInfo').mockResolvedValue({
      ...scenario.INFO,
      syncing: true,
    })
    const checkConnection = vi.fn(async () => undefined)
    scenario.renderProbe(opened, {
      overrides: { nodeConnection: 'ready', checkConnection },
    })
    await waitFor(() => scenario.expectBalance({ freshness: 'fresh' }))
    scenario.clickRefresh()
    await waitFor(() => scenario.expectBalance({ freshness: 'stale' }))
    scenario.expectBalance({ amount: '150', canPrepare: 'no' })
    expect(checkConnection).toHaveBeenCalledWith(scenario.NODE_PROFILE)
  })

  it('posts a cross-tab balance message after a refresh', async () => {
    const opened = await scenario.storage()
    vi.spyOn(HelmClient.prototype, 'getInfo').mockResolvedValue(scenario.INFO)
    vi.spyOn(HelmClient.prototype, 'getAddressUtxos').mockResolvedValue({
      items: [],
      next_cursor: null,
    })
    const view = scenario.renderProbe(opened)
    const post = vi.spyOn(view.sync, 'post')
    scenario.clickRefresh()
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'balance',
          accountId: scenario.ACCOUNT.id,
          nodeProfileId: scenario.NODE_PROFILE.id,
        }),
      ),
    )
  })

  it('discards a late refresh response after the profile network changes', async () => {
    const opened = await scenario.storage()
    const info = scenario.deferredInfo()
    vi.spyOn(HelmClient.prototype, 'getInfo').mockReturnValue(info.promise)
    const getAddressUtxos = vi
      .spyOn(HelmClient.prototype, 'getAddressUtxos')
      .mockResolvedValue(toUtxoPage([makeUtxo(999n)]))
    const view = scenario.renderProbe(opened, {
      overrides: { nodeConnection: 'ready' },
    })
    await waitFor(() => scenario.expectBalance({ freshness: 'unknown' }))
    await opened.repos.cache.put(
      scenario.cache({
        networkId: scenario.REBOUND_PROFILE.network.networkId,
        amount: '42',
      }),
    )
    scenario.clickRefresh()
    await waitFor(() => scenario.expectBalance({ refreshing: 'yes' }))
    scenario.rerenderProbe(view, opened, {
      profile: scenario.REBOUND_PROFILE,
      overrides: { nodeConnection: 'ready' },
    })
    await waitFor(() => scenario.expectBalance({ amount: '42' }))
    await act(async () => {
      info.resolve(scenario.INFO)
      await Promise.resolve()
    })
    await waitFor(() => scenario.expectBalance({ refreshing: 'no' }))
    expect(getAddressUtxos).not.toHaveBeenCalled()
    scenario.expectBalance({ amount: '42' })
    await expect(
      opened.repos.cache.get(
        scenario.ACCOUNT.id,
        scenario.NODE_PROFILE.id,
        scenario.REBOUND_PROFILE.network.networkId,
      ),
    ).resolves.toMatchObject({ amount: '42' })
  })

  it('clears the refresh spinner when an effect read supersedes it', async () => {
    const opened = await scenario.storage()
    const info = scenario.deferredInfo()
    vi.spyOn(HelmClient.prototype, 'getInfo').mockReturnValue(info.promise)
    vi.spyOn(HelmClient.prototype, 'getAddressUtxos').mockResolvedValue({
      items: [],
      next_cursor: null,
    })
    const view = scenario.renderProbe(opened)
    scenario.clickRefresh()
    await waitFor(() => scenario.expectBalance({ refreshing: 'yes' }))
    scenario.rerenderProbe(view, opened, {
      overrides: { accounts: [scenario.ACCOUNT], balanceVersion: 1 },
    })
    await act(async () => {
      info.resolve(scenario.INFO)
      await info.promise.catch(() => undefined)
    })
    await waitFor(() => scenario.expectBalance({ refreshing: 'no' }))
  })

  it('keeps pending caveats across a remount', async () => {
    const opened = await scenario.storage()
    await opened.repos.activity.put(
      scenario.pendingActivity({
        id: 'activity-1',
        networkId: scenario.NETWORK_ID,
      }),
    )
    const first = scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ pending: '1' }))
    first.unmount()
    scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ pending: '1' }))
  })

  it('never shows the previous account balance after an account switch', async () => {
    const opened = await scenario.storage()
    await opened.repos.cache.put(scenario.cache({ amount: '150' }))
    await opened.repos.cache.put(
      scenario.cache({ accountId: scenario.SECOND_ACCOUNT.id, amount: '200' }),
    )
    const view = scenario.renderProbe(opened)
    await waitFor(() => scenario.expectBalance({ amount: '150' }))
    scenario.rerenderProbe(view, opened, { account: scenario.SECOND_ACCOUNT })
    scenario.expectBalance({ amount: 'null' })
    await waitFor(() => scenario.expectBalance({ amount: '200' }))
    expect(screen.queryByText('150')).not.toBeInTheDocument()
  })
})
