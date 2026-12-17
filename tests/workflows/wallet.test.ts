import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { OutputEntry, UtxoPage, WalletOutputEntry } from '../../src/lib/helm/types'
import type { CachedBalance } from '../../src/lib/storage/db'
import {
  isPreparationEnabled,
  preparePayment,
  readAccountBalance,
  refetchAndVerifyPlan,
  refreshAccount,
  WalletWorkflowError,
  type WalletHelmClient,
} from '../../src/lib/workflows/wallet'
import { UtxoSweepCache } from '../../src/lib/workflows/sweep-cache'
import {
  ACCOUNT,
  NODE_PROFILE,
  iso,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from './fixtures'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const RECIPIENT = 'cc'.repeat(32)

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 1n,
  profile: 'helm-revised-pilot-v1',
  network_id: NODE_PROFILE.network.networkId,
  genesis_hash: NODE_PROFILE.network.genesisHash,
  initial_supply: 1_000_000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1_000_000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: 'bb'.repeat(32),
  peers: [],
}
const NETWORK_ID = NODE_PROFILE.network.networkId

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-wallet-workflow')
  storages.push(opened)
  return opened
}

type OutputsFn = (
  address: string,
  options?: { signal?: AbortSignal },
) => Promise<OutputEntry[]>

function toPage(entries: OutputEntry[]): UtxoPage {
  return {
    items: entries.map((entry) => ({
      id: entry.id,
      output: entry.output,
      spent_in_mempool: false,
      pending: false,
    })),
    next_cursor: null,
  }
}

function client(
  overrides: Partial<WalletHelmClient> & { outputs?: OutputsFn } = {},
): WalletHelmClient {
  const { outputs, ...rest } = overrides
  return {
    getInfo: vi.fn(async () => INFO),
    getAddressUtxos: vi.fn(async (address, _query, options) =>
      toPage(
        await (outputs ?? (async () => [makeUtxo(150n)]))(
          address,
          options,
        ),
      ),
    ),
    ...rest,
  }
}

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const opened of storages.splice(0)) {
    await opened.close()
  }
})

describe('refreshAccount freshness', () => {
  it('advances fetchedAt even when the UTXO set is identical', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const fake = client({ outputs: vi.fn(async () => utxos) })

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })
    const later = NOW + 60_000
    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => later,
    })

    // Skipping the write froze this timestamp and made a healthy wallet read as
    // stale, so the timestamp must always move on a successful refresh.
    const stored = await opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id)
    expect(stored?.fetchedAt).toBe(new Date(later).toISOString())
  })

  it('keeps every balance component truthful when a sweep is reused', async () => {
    const opened = await storage()
    const base = makeUtxo(100n, ACCOUNT.address, '11', 0)
    // One Spendable v1 output, one v1 output spent in the mempool, one v2 output.
    const page = {
      items: [
        { ...base, spent_in_mempool: false, pending: false },
        {
          ...makeUtxo(40n, ACCOUNT.address, '22', 1),
          spent_in_mempool: true,
          pending: false,
        },
        {
          ...makeUtxo(500n, ACCOUNT.address, '33', 2),
          output: { ...makeUtxo(500n, ACCOUNT.address, '33', 2).output, version: 2 },
          spent_in_mempool: false,
          pending: false,
        },
      ],
      next_cursor: null,
    } as unknown as UtxoPage
    const getAddressUtxos = vi.fn(async () => page)
    const fake = client({ getAddressUtxos })
    const sweep = new UtxoSweepCache({ ttlMs: 10_000 })

    // Two reads moments apart: the second is served by the shared sweep.
    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
      sweepCache: sweep,
    })
    const reads = getAddressUtxos.mock.calls.length
    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 1_000,
      sweepCache: sweep,
    })
    // The second read was served from the sweep, not the node.
    expect(getAddressUtxos.mock.calls.length).toBe(reads)

    const stored = await opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id)
    // A sweep hit must not fabricate a zero for components it did not measure.
    expect(stored?.mempoolSpentAmount).toBe('40')
    expect(stored?.unsupportedAmount).toBe('500')
    expect(stored?.spendableAmount).toBe('100')
  })
})

describe('refreshAccount', () => {
  it('caches the amount, UTXOs, and timestamp after a ready refresh', async () => {
    const opened = await storage()
    const utxos = [
      makeUtxo(150n, ACCOUNT.address, '11', 0),
      makeUtxo(75n, ACCOUNT.address, '22', 3),
    ]
    const fake = client({ outputs: vi.fn(async () => utxos) })

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'ready',
      reachable: true,
      compatible: true,
      ready: true,
    })
    expect(fake.getInfo).toHaveBeenCalledTimes(1)
    expect(fake.getAddressUtxos).toHaveBeenCalledTimes(1)
    expect(fake.getAddressUtxos).toHaveBeenCalledWith(
      ACCOUNT.address,
      expect.anything(),
      expect.anything(),
    )

    const expected: CachedBalance = {
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '225',
      spendableAmount: '225',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos,
      ownedV1Outpoints: utxos.map((utxo) => utxo.id),
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    }
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toEqual(expected)
    expect(result.cache).toEqual(expected)
    expect(isPreparationEnabled(expected, 0, NETWORK_ID)).toBe(true)
    expect(isPreparationEnabled(expected, 1, NETWORK_ID)).toBe(false)
    expect(isPreparationEnabled(expected, 0, 'ff'.repeat(32))).toBe(false)
  })

  it('ignores pending listing outputs instead of counting them as balance', async () => {
    const opened = await storage()
    const ready = makeUtxo(150n, ACCOUNT.address, '11', 0)
    const pending = makeUtxo(500n, ACCOUNT.address, '22', 1)
    const page = {
      items: [
        { ...ready, spent_in_mempool: false, pending: false },
        { ...pending, spent_in_mempool: false, pending: true },
      ],
      next_cursor: null,
    } as unknown as UtxoPage
    const fake = client({
      getAddressUtxos: vi.fn(async () => page),
    })

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toMatchObject({
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
    })
    expect(result.cache?.utxos).toEqual([ready])
    expect(result.cache?.ownedV1Outpoints).toEqual([ready.id])
  })

  it('records a real empty UTXO set as zero with a matching epoch', async () => {
    const opened = await storage()
    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client({ outputs: vi.fn(async () => []) }),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toMatchObject({
      amount: '0',
      stale: false,
      epoch: 0,
    })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({ amount: '0', stale: false, epoch: 0 })
  })

  it('does not synthesize a zero cache when the first refresh fails', async () => {
    const opened = await storage()
    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client({
        getInfo: vi.fn(async () => {
          throw new HelmTransportError('offline')
        }),
      }),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toBeUndefined()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toBeUndefined()
  })

  it('discards a refresh whose epoch advances during the read without writing cache', async () => {
    const opened = await storage()
    const get = vi
      .spyOn(opened.repos.reconciliation, 'get')
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 3,
        updatedAt: iso(NOW),
        reason: 'submission',
      })
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 4,
        updatedAt: iso(NOW),
        reason: 'outcome',
      })
    const put = vi.spyOn(opened.repos.cache, 'put')

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })

    expect(get).toHaveBeenCalledTimes(2)
    expect(result.invalidatedDuringRead).toBe(true)
    expect(result.ready).toBe(false)
    expect(result.cache).toBeUndefined()
    expect(put).not.toHaveBeenCalled()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toBeUndefined()
  })

  it('preserves an existing matching cache when a late refresh is superseded', async () => {
    const opened = await storage()
    const prior: CachedBalance = {
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '77',
      spendableAmount: '77',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [makeUtxo(77n)],
      ownedV1Outpoints: [makeUtxo(77n).id],
      fetchedAt: '2026-11-30T00:00:00.000Z',
      stale: false,
      epoch: 3,
    }
    await opened.repos.cache.put(prior)
    vi.spyOn(opened.repos.reconciliation, 'get')
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 3,
        updatedAt: iso(NOW),
        reason: 'submission',
      })
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 4,
        updatedAt: iso(NOW),
        reason: 'outcome',
      })
    const put = vi.spyOn(opened.repos.cache, 'put')

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })

    expect(result.invalidatedDuringRead).toBe(true)
    expect(result.ready).toBe(false)
    expect(result.cache).toEqual(prior)
    expect(put).not.toHaveBeenCalled()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toEqual(prior)
  })

  it('marks the cache stale and reports an unreachable node on transport failure', async () => {
    const opened = await storage()
    const priorUtxos = [makeUtxo(90n)]
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '90',
      spendableAmount: '90',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: priorUtxos,
      ownedV1Outpoints: priorUtxos.map((utxo) => utxo.id),
      fetchedAt: '2026-11-30T00:00:00.000Z',
      stale: false,
      epoch: 0,
    })
    const fake = client({
      getInfo: vi.fn(async () => {
        throw new HelmTransportError('The Helm node could not be reached')
      }),
    })

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'unreachable',
      reachable: false,
      compatible: false,
      ready: false,
    })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toEqual({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '90',
      spendableAmount: '90',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: priorUtxos,
      ownedV1Outpoints: priorUtxos.map((utxo) => utxo.id),
      fetchedAt: '2026-11-30T00:00:00.000Z',
      stale: true,
      epoch: 0,
    })
    expect(isPreparationEnabled(result.cache, 0, NETWORK_ID)).toBe(false)
  })

  it.each([
    ['incompatible payload', new HelmIncompatibleResponseError('bad info')],
    ['HTTP error', new HelmHttpError(503, 'node unavailable')],
  ])(
    'reports a reachable but incompatible node for an info %s',
    async (_label, error) => {
      const opened = await storage()
      const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
        client: client({
          getInfo: vi.fn(async () => {
            throw error
          }),
        }),
        cache: opened.repos.cache,
        now: () => NOW,
      })

      expect(result).toMatchObject({
        state: 'incompatible',
        reachable: true,
        compatible: false,
        ready: false,
      })
      expect(result.cache).toBeUndefined()
      expect(result.error?.code).toBe('NODE_INCOMPATIBLE')
    },
  )

  it.each([
    [
      'transport',
      new HelmTransportError('outputs unavailable'),
      'unreachable',
      false,
    ],
    [
      'incompatible',
      new HelmIncompatibleResponseError('bad output'),
      'incompatible',
      true,
    ],
  ])(
    'marks cached state stale when the output search fails with %s',
    async (_label, error, state, reachable) => {
      const opened = await storage()
      const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
        client: client({
          outputs: vi.fn(async () => {
            throw error
          }),
        }),
        cache: opened.repos.cache,
        now: () => NOW,
      })

      expect(result).toMatchObject({ state, reachable, ready: false })
      expect(result.cache).toBeUndefined()
      expect(result.error).toBeInstanceOf(WalletWorkflowError)
    },
  )

  it('never calls the browser fetch implementation directly', async () => {
    const opened = await storage()
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('preparePayment', () => {
  it('rejects an invalid recipient before any node request', async () => {
    const opened = await storage()
    const outputs = vi.fn(async () => [makeUtxo(150n)])
    const fake = client({ outputs })

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: 'zz',
        amount: 100n,
        client: fake,
        cache: opened.repos.cache,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYMENT' })
    expect(outputs).not.toHaveBeenCalled()
  })

  it('reports cache write failures separately from node health', async () => {
    const opened = await storage()
    const put = vi.spyOn(opened.repos.cache, 'put').mockRejectedValueOnce(
      new Error('quota exceeded'),
    )
    const fake = client()

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.state).toBe('ready')
    expect(result.error).toMatchObject({ code: 'STORAGE_FAILURE' })
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('plans from fresh UTXOs and exposes every review field', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n)]
    const fake = client({ outputs: vi.fn(async () => utxos) })

    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(prepared.review).toMatchObject({
      accountId: ACCOUNT.id,
      senderAddress: ACCOUNT.address,
      recipient: RECIPIENT,
      amount: '100',
      fee: '0',
      nodeProfileId: NODE_PROFILE.id,
      nodeName: NODE_PROFILE.name,
      networkLabel: NODE_PROFILE.networkLabel,
      reviewedAt: iso(NOW),
    })
    expect(prepared.review.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(prepared.review.fingerprint).toBe(prepared.plan.fingerprint)
    expect(prepared.review.outputs).toEqual(prepared.plan.outputs)
    expect(prepared.review.outputs[0]?.amount).toBe(100n)
    expect(prepared.review.outputs[1]?.amount).toBe(50n)
    expect(prepared.review.selectedUtxos).toEqual(utxos)
    expect(prepared.epoch).toBe(0)

    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toEqual({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos,
      ownedV1Outpoints: utxos.map((utxo) => utxo.id),
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
  })

  it('deducts an optional fee from change and exposes it in review', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n)]
    const fake = client({ outputs: vi.fn(async () => utxos) })

    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      fee: 10n,
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(prepared.review.fee).toBe('10')
    expect(prepared.plan.fee).toBe(10n)
    expect(prepared.review.outputs[0]?.amount).toBe(100n)
    expect(prepared.review.outputs[1]?.amount).toBe(40n)
    expect(prepared.plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('refuses to prepare while the cached state is stale', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '0',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      ownedV1Outpoints: [],
      fetchedAt: iso(NOW),
      stale: true,
      epoch: 0,
    })
    const fake = client()

    const attempt = preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    await expect(attempt).rejects.toMatchObject({
      name: 'WalletWorkflowError',
      code: 'PREPARATION_DISABLED',
    })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
  })

  it('rejects preparation when the epoch advances during the UTXO read', async () => {
    const opened = await storage()
    vi.spyOn(opened.repos.reconciliation, 'get')
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 1,
        updatedAt: iso(NOW),
        reason: 'submission',
      })
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 2,
        updatedAt: iso(NOW),
        reason: 'outcome',
      })

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: client(),
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'BALANCE_INVALIDATED' })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toBeUndefined()
  })

  it('refuses to sign when the epoch advances during refetch', async () => {
    const opened = await storage()
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client(),
      cache: opened.repos.cache,
      now: () => NOW,
    })
    vi.spyOn(opened.repos.reconciliation, 'get')
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 1,
        updatedAt: iso(NOW),
        reason: 'submission',
      })
      .mockResolvedValueOnce({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        epoch: 2,
        updatedAt: iso(NOW),
        reason: 'outcome',
      })

    await expect(
      refetchAndVerifyPlan(prepared, {
        client: client(),
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'BALANCE_INVALIDATED' })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({
      networkId: NETWORK_ID,
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
  })

  it('preserves the prepared epoch when refetch has no reconciliation repository', async () => {
    const opened = await storage()
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => NOW,
    )
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })
    expect(prepared.epoch).toBe(1)

    await expect(
      refetchAndVerifyPlan(prepared, {
        client: client(),
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).resolves.toMatchObject({ epoch: 1 })
  })

  it('refuses preparation when the cached epoch no longer matches', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [makeUtxo(150n)],
      ownedV1Outpoints: [makeUtxo(150n).id],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => NOW,
    )
    const fake = client()

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
        cache: opened.repos.cache,
        reconciliation: opened.repos.reconciliation,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
  })

  it('accepts decimal string amounts and rejects invalid ones locally', async () => {
    const opened = await storage()
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: '100',
      client: client(),
      cache: opened.repos.cache,
      now: () => NOW,
    })
    expect(prepared.plan.amount).toBe(100n)

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: '-1',
        client: client(),
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYMENT' })
  })

  it('does not reclassify a cache write failure as node incompatibility', async () => {
    const opened = await storage()
    vi.spyOn(opened.repos.cache, 'put').mockRejectedValueOnce(
      new Error('quota exceeded'),
    )

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: client(),
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_FAILURE' })
  })

  it('rejects any changed profile field before refetching', async () => {
    const opened = await storage()
    const outputs = vi.fn<OutputsFn>(
      async () => [makeUtxo(150n, ACCOUNT.address, '11', 0)],
    )
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs }),
      cache: opened.repos.cache,
      now: () => NOW,
    })
    const callsBeforeRefetch = outputs.mock.calls.length

    for (const currentProfile of [
      { ...NODE_PROFILE, name: 'Renamed node' },
      { ...NODE_PROFILE, dedicated: false },
      {
        ...NODE_PROFILE,
        network: {
          ...NODE_PROFILE.network,
          networkId: 'bb'.repeat(32),
        },
      },
      {
        ...NODE_PROFILE,
        network: {
          ...NODE_PROFILE.network,
          genesisHash: 'cc'.repeat(32),
        },
      },
      {
        ...NODE_PROFILE,
        network: {
          ...NODE_PROFILE.network,
          networkId: 'invalid',
        },
      },
    ]) {
      await expect(
        refetchAndVerifyPlan(prepared, {
          client: client({ outputs }),
          currentProfile,
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
    }
    expect(outputs).toHaveBeenCalledTimes(callsBeforeRefetch)
  })

  it('invalidates a prepared payment when refetched UTXOs change the fingerprint', async () => {
    const opened = await storage()
    const original = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const replaced = [
      makeUtxo(90n, ACCOUNT.address, '11', 0),
      makeUtxo(150n, ACCOUNT.address, '22', 1),
    ]
    const outputs = vi
      .fn<OutputsFn>()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(replaced)

    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs }),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    await expect(
      refetchAndVerifyPlan(prepared, {
        client: client({ outputs }),
        cache: opened.repos.cache,
        now: () => NOW + 1_000,
      }),
    ).rejects.toMatchObject({
      name: 'WalletWorkflowError',
      code: 'PLAN_CHANGED',
    })

    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({
      utxos: replaced,
      stale: false,
      epoch: 0,
      fetchedAt: iso(NOW + 1_000),
    })
  })

  it('keeps a prepared payment valid when the refetched fingerprint matches', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const outputs = vi.fn<OutputsFn>(
      async () => utxos,
    )
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs }),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    const rechecked = await refetchAndVerifyPlan(prepared, {
      client: client({ outputs }),
      cache: opened.repos.cache,
      now: () => NOW + 2_000,
    })

    expect(rechecked.review.fingerprint).toBe(prepared.review.fingerprint)
    expect(rechecked.review.reviewedAt).toBe(iso(NOW + 2_000))
  })

  it('requires a bound profile before preparation', async () => {
    const opened = await storage()
    const getInfo = vi.fn(async () => INFO)
    const getAddressUtxos = vi.fn()
    const unbound = { ...NODE_PROFILE, network: undefined }

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: unbound,
        recipient: RECIPIENT,
        amount: 100n,
        client: { getInfo, getAddressUtxos },
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'NODE_UNBOUND' })
    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
  })

  it.each([
    [
      'mismatched network',
      { ...INFO, network_id: 'ff'.repeat(32) },
      'NODE_MISMATCH',
    ],
    ['syncing node', { ...INFO, syncing: true }, 'NODE_SYNCING'],
  ])(
    'rejects preparation on %s before reading UTXOs and keeps matching cache stale',
    async (_label, info, code) => {
      const opened = await storage()
      await opened.repos.cache.put({
        accountId: ACCOUNT.id,
        nodeProfileId: NODE_PROFILE.id,
        networkId: NETWORK_ID,
        amount: '150',
        spendableAmount: '150',
        mempoolSpentAmount: '0',
        unsupportedAmount: '0',
        componentsKnown: true,
        utxos: [makeUtxo(150n)],
        ownedV1Outpoints: [makeUtxo(150n).id],
        fetchedAt: iso(NOW),
        stale: false,
        epoch: 0,
      })
      const getAddressUtxos = vi.fn()
      const getInfo = vi.fn(async () => info)

      await expect(
        preparePayment({
          account: ACCOUNT,
          nodeProfile: NODE_PROFILE,
          recipient: RECIPIENT,
          amount: 100n,
          client: { getInfo, getAddressUtxos },
          cache: opened.repos.cache,
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code })
      expect(getInfo).toHaveBeenCalledTimes(1)
      expect(getAddressUtxos).not.toHaveBeenCalled()
      await expect(
        opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
      ).resolves.toMatchObject({ amount: '150', stale: true })
    },
  )

  it('refetches fresh bound info before UTXOs and never uses a shared sweep for verification', async () => {
    const opened = await storage()
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const originalOutputs = vi.fn<OutputsFn>(async () => utxos)
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs: originalOutputs }),
      cache: opened.repos.cache,
      now: () => NOW,
      sweepCache,
    })

    const calls: string[] = []
    const refetchOutputs = vi.fn<OutputsFn>(async () => {
      calls.push('utxos')
      return utxos
    })
    const refetchInfo = vi.fn(async () => {
      calls.push('info')
      return INFO
    })

    const rechecked = await refetchAndVerifyPlan(prepared, {
      client: client({ outputs: refetchOutputs, getInfo: refetchInfo }),
      cache: opened.repos.cache,
      now: () => NOW + 1_000,
    })

    expect(rechecked.review.fingerprint).toBe(prepared.review.fingerprint)
    expect(calls).toEqual(['info', 'utxos'])
    expect(refetchInfo).toHaveBeenCalledTimes(1)
    expect(refetchOutputs).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a prepared sweep when refetching after a warm fee read', async () => {
    const opened = await storage()
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const originalOutputs = vi.fn<OutputsFn>(async () => utxos)
    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs: originalOutputs }),
      cache: opened.repos.cache,
      now: () => NOW,
      sweepCache,
    })
    // A second preparation inside the TTL is served by the sweep.
    await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: client({ outputs: originalOutputs }),
      cache: opened.repos.cache,
      now: () => NOW + 100,
      sweepCache,
    })
    expect(originalOutputs).toHaveBeenCalledTimes(1)

    const refetchOutputs = vi.fn<OutputsFn>(async () => utxos)
    await refetchAndVerifyPlan(prepared, {
      client: client({ outputs: refetchOutputs }),
      cache: opened.repos.cache,
      now: () => NOW + 200,
    })

    expect(refetchOutputs).toHaveBeenCalledTimes(1)
  })
})

function walletEntry(
  amount: bigint,
  overrides: Partial<WalletOutputEntry['output']> & {
    spent?: boolean
    index?: number
  } = {},
): WalletOutputEntry {
  const entry = makeUtxo(
    amount,
    overrides.commitment ?? ACCOUNT.address,
    '11',
    overrides.index ?? 0,
  )
  return {
    id: entry.id,
    output: {
      version: overrides.version ?? 1,
      amount,
      data: overrides.data ?? entry.output.data,
      commitment: overrides.commitment ?? entry.output.commitment,
    },
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}

function pageClient(pages: UtxoPage[]): {
  client: WalletHelmClient
  calls: Array<{ address: string; query: unknown }>
} {
  const calls: Array<{ address: string; query: unknown }> = []
  const getAddressUtxos = vi.fn(async (address: string, query: unknown) => {
    calls.push({ address, query })
    const page = pages.shift()
    if (page === undefined) {
      throw new Error('unexpected extra page')
    }
    return page
  })
  return {
    client: { getInfo: vi.fn(async () => INFO), getAddressUtxos },
    calls,
  }
}

describe('balance components and paging', () => {
  it('splits spendable, mempool-spent, and unsupported outputs', async () => {
    const { client: fake } = pageClient([
      {
        items: [
          walletEntry(100n, { index: 0 }),
          walletEntry(50n, { index: 1, spent: true }),
          walletEntry(30n, { index: 2, version: 2 }),
          walletEntry(20n, { index: 3, version: 3, spent: true }),
          // Duplicate and foreign outputs never add to the total.
          walletEntry(100n, { index: 0 }),
          walletEntry(999n, { index: 4, commitment: 'ee'.repeat(32) }),
        ],
        next_cursor: null,
      },
    ])

    await expect(readAccountBalance(fake, [
      { address: ACCOUNT.address, data: '00'.repeat(32) },
    ])).resolves.toMatchObject({
      balance: 200n,
      spendable: 100n,
      mempoolSpent: 50n,
      unsupported: 50n,
    })
  })

  it('pages until next_cursor is null', async () => {
    const first = walletEntry(10n, { index: 0 })
    const second = walletEntry(20n, { index: 1 })
    const { client: fake, calls } = pageClient([
      { items: [first], next_cursor: `${'11'.repeat(32)}:0` },
      { items: [second], next_cursor: null },
    ])

    const breakdown = await readAccountBalance(fake, [
      { address: ACCOUNT.address, data: '00'.repeat(32) },
    ])

    expect(breakdown.balance).toBe(30n)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.query).toMatchObject({
      cursor: `${'11'.repeat(32)}:0`,
    })
  })

  it('fails closed on a non-advancing cursor', async () => {
    const cursor = `${'11'.repeat(32)}:0`
    const { client: fake } = pageClient([
      { items: [], next_cursor: cursor },
      { items: [], next_cursor: cursor },
    ])

    await expect(
      readAccountBalance(fake, [
        { address: ACCOUNT.address, data: '00'.repeat(32) },
      ]),
    ).rejects.toMatchObject({ code: 'BALANCE_TOO_LARGE' })
  })

  it('fails closed after the page cap', async () => {
    const pages = Array.from({ length: 100 }, (_, index) => ({
      items: [walletEntry(1n, { index: index % 256 })],
      next_cursor: `${'11'.repeat(32)}:${index % 256}`,
    }))
    const { client: fake } = pageClient(pages)

    await expect(
      readAccountBalance(fake, [
        { address: ACCOUNT.address, data: '00'.repeat(32) },
      ]),
    ).rejects.toMatchObject({ code: 'BALANCE_TOO_LARGE' })
  })

  it('requires a confirmed network binding before contacting the node', async () => {
    const opened = await storage()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => INFO),
      getAddressUtxos: vi.fn(),
    }
    const unbound = { ...NODE_PROFILE, network: undefined }

    const result = await refreshAccount(ACCOUNT, unbound, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'unbound',
      reachable: false,
      compatible: false,
      ready: false,
      cache: undefined,
    })
    expect(result.error?.code).toBe('NODE_UNBOUND')
    expect(fake.getInfo).not.toHaveBeenCalled()
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
  })

  it('rejects a malformed profile binding as INVALID_PAYMENT instead of unbound', async () => {
    const opened = await storage()
    const getInfo = vi.fn(async () => INFO)
    const getAddressUtxos = vi.fn()
    const malformed = {
      ...NODE_PROFILE,
      network: {
        ...NODE_PROFILE.network,
        networkId: 'invalid',
      },
    }

    await expect(
      refreshAccount(ACCOUNT, malformed, {
        client: { getInfo, getAddressUtxos },
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYMENT' })
    expect(getInfo).not.toHaveBeenCalled()
    expect(getAddressUtxos).not.toHaveBeenCalled()
  })

  it('fetches fresh revised info before paging UTXOs', async () => {
    const opened = await storage()
    const calls: string[] = []
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => {
        calls.push('info')
        return INFO
      }),
      getAddressUtxos: vi.fn(async () => {
        calls.push('utxos')
        return toPage([makeUtxo(150n)])
      }),
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.state).toBe('ready')
    expect(calls).toEqual(['info', 'utxos'])
  })

  it('reports a syncing node without reading UTXOs and keeps matching cache stale', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      ownedV1Outpoints: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
    const getAddressUtxos = vi.fn()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => ({ ...INFO, syncing: true })),
      getAddressUtxos,
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'syncing',
      reachable: true,
      compatible: true,
      ready: false,
      cache: { amount: '100', stale: true },
    })
    expect(result.error?.code).toBe('NODE_SYNCING')
    expect(getAddressUtxos).not.toHaveBeenCalled()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toMatchObject({ amount: '100', stale: true })
    expect(isPreparationEnabled(result.cache, 0, NETWORK_ID)).toBe(false)
  })

  it('recovers from syncing after fresh matching /info and a complete UTXO sweep', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const getInfo = vi
      .fn()
      .mockResolvedValueOnce(INFO)
      .mockResolvedValueOnce({ ...INFO, syncing: true })
      .mockResolvedValueOnce(INFO)
      .mockResolvedValueOnce(INFO)
    const getAddressUtxos = vi.fn(async () => toPage(utxos))
    const fake = { getInfo, getAddressUtxos }

    const seeded = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })
    expect(seeded.state).toBe('ready')
    expect(seeded.ready).toBe(true)
    expect(isPreparationEnabled(seeded.cache, 0, NETWORK_ID)).toBe(true)
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)

    const syncing = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 1_000,
    })
    expect(syncing).toMatchObject({
      state: 'syncing',
      ready: false,
      cache: { amount: '150', stale: true },
    })
    expect(isPreparationEnabled(syncing.cache, 0, NETWORK_ID)).toBe(false)
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
        cache: opened.repos.cache,
        now: () => NOW + 1_500,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })
    expect(getInfo).toHaveBeenCalledTimes(2)
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)

    const recovered = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 2_000,
    })
    expect(recovered).toMatchObject({
      state: 'ready',
      ready: true,
      cache: { amount: '150', stale: false },
    })
    expect(isPreparationEnabled(recovered.cache, 0, NETWORK_ID)).toBe(true)

    const prepared = await preparePayment({
      account: ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: RECIPIENT,
      amount: 100n,
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 2_500,
    })
    expect(prepared.review).toMatchObject({
      amount: '100',
      nodeProfileId: NODE_PROFILE.id,
      networkLabel: NODE_PROFILE.networkLabel,
    })
    expect(prepared.review.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(getInfo).toHaveBeenCalledTimes(4)
    expect(getAddressUtxos).toHaveBeenCalledTimes(3)
  })

  it('stays blocked after syncing when recovery /info mismatches the binding', async () => {
    const opened = await storage()
    const utxos = [makeUtxo(150n, ACCOUNT.address, '11', 0)]
    const getInfo = vi
      .fn()
      .mockResolvedValueOnce(INFO)
      .mockResolvedValueOnce({ ...INFO, syncing: true })
      .mockResolvedValueOnce({ ...INFO, network_id: 'ff'.repeat(32) })
      .mockResolvedValueOnce({ ...INFO, network_id: 'ff'.repeat(32) })
    const getAddressUtxos = vi.fn(async () => toPage(utxos))
    const fake = { getInfo, getAddressUtxos }

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })
    const syncing = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 1_000,
    })
    expect(isPreparationEnabled(syncing.cache, 0, NETWORK_ID)).toBe(false)

    const mismatch = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 2_000,
    })
    expect(mismatch).toMatchObject({
      state: 'mismatch',
      ready: false,
      cache: { amount: '150', stale: true },
    })
    expect(isPreparationEnabled(mismatch.cache, 0, NETWORK_ID)).toBe(false)

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
        cache: opened.repos.cache,
        now: () => NOW + 2_500,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
        now: () => NOW + 3_000,
      }),
    ).rejects.toMatchObject({ code: 'NODE_MISMATCH' })
    expect(getAddressUtxos).toHaveBeenCalledTimes(1)
  })

  it('stays blocked after syncing when the recovery UTXO sweep is interrupted', async () => {
    const opened = await storage()
    const utxo = makeUtxo(150n, ACCOUNT.address, '11', 0)
    const pageEntry = {
      id: utxo.id,
      output: utxo.output,
      spent_in_mempool: false,
      pending: false,
    }
    const getAddressUtxos = vi
      .fn()
      .mockResolvedValueOnce({ items: [pageEntry], next_cursor: null })
      .mockResolvedValueOnce({ items: [pageEntry], next_cursor: 'cursor-2' })
      .mockRejectedValueOnce(new HelmTransportError('connection reset'))
    const getInfo = vi
      .fn()
      .mockResolvedValueOnce(INFO)
      .mockResolvedValueOnce({ ...INFO, syncing: true })
      .mockResolvedValueOnce(INFO)
    const fake = { getInfo, getAddressUtxos }

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })
    const syncing = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 1_000,
    })
    expect(isPreparationEnabled(syncing.cache, 0, NETWORK_ID)).toBe(false)

    const interrupted = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW + 2_000,
    })
    expect(interrupted).toMatchObject({
      state: 'unreachable',
      ready: false,
      cache: { amount: '150', stale: true },
    })
    expect(isPreparationEnabled(interrupted.cache, 0, NETWORK_ID)).toBe(false)
    expect(getAddressUtxos).toHaveBeenCalledTimes(3)

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 100n,
        client: fake,
        cache: opened.repos.cache,
        now: () => NOW + 2_500,
      }),
    ).rejects.toMatchObject({ code: 'PREPARATION_DISABLED' })
  })

  it('reports a network mismatch and keeps only matching cache rows stale', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: NETWORK_ID,
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      ownedV1Outpoints: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
    const nonMatchingRow: CachedBalance = {
      accountId: 'account-other',
      nodeProfileId: NODE_PROFILE.id,
      networkId: 'ff'.repeat(32),
      amount: '777',
      spendableAmount: '777',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      ownedV1Outpoints: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    }
    await opened.repos.cache.put(nonMatchingRow)
    const getAddressUtxos = vi.fn()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => ({
        ...INFO,
        network_id: 'ff'.repeat(32),
      })),
      getAddressUtxos,
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'mismatch',
      reachable: true,
      compatible: true,
      ready: false,
      cache: { amount: '100', stale: true },
    })
    expect(result.error?.code).toBe('NODE_MISMATCH')
    expect(getAddressUtxos).not.toHaveBeenCalled()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toMatchObject({ amount: '100', stale: true })
    // A row for another network binding must not be marked stale by the
    // mismatch fallback.
    await expect(
      opened.repos.cache.get('account-other', NODE_PROFILE.id),
    ).resolves.toEqual(nonMatchingRow)
  })

  it('reports a genesis-only network mismatch', async () => {
    const opened = await storage()
    const getAddressUtxos = vi.fn()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => ({
        ...INFO,
        genesis_hash: 'cc'.repeat(32),
      })),
      getAddressUtxos,
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'mismatch',
      ready: false,
    })
    expect(result.error?.code).toBe('NODE_MISMATCH')
    expect(getAddressUtxos).not.toHaveBeenCalled()
  })

  it('ignores legacy unscoped cache rows on failed refresh and preparation checks', async () => {
    const opened = await storage()
    const legacy: CachedBalance = {
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      amount: '500',
      spendableAmount: '500',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    }
    await opened.repos.cache.put(legacy)

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client({
        getInfo: vi.fn(async () => {
          throw new HelmTransportError('offline')
        }),
      }),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toBeUndefined()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toEqual(legacy)
    expect(isPreparationEnabled(legacy, 0)).toBe(false)
    expect(isPreparationEnabled(legacy, 0, NETWORK_ID)).toBe(false)
  })

  it('replaces a legacy unscoped cache row with scoped network data on refresh', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      amount: '500',
      spendableAmount: '500',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toMatchObject({
      networkId: NETWORK_ID,
      amount: '150',
    })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toMatchObject({
      networkId: NETWORK_ID,
      amount: '150',
      stale: false,
    })
  })

  it('does not reuse a cache row after the same profile ID is rebound to another network', async () => {
    const opened = await storage()
    const oldNetwork = 'ff'.repeat(32)
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      networkId: oldNetwork,
      amount: '500',
      spendableAmount: '500',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
    const rebound = {
      ...NODE_PROFILE,
      network: {
        networkId: NETWORK_ID,
        genesisHash: NODE_PROFILE.network.genesisHash,
      },
    }

    const result = await refreshAccount(ACCOUNT, rebound, {
      client: client(),
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.cache).toMatchObject({
      networkId: NETWORK_ID,
      amount: '150',
    })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, oldNetwork),
    ).resolves.toBeUndefined()
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toMatchObject({ networkId: NETWORK_ID, amount: '150' })
  })

  it('propagates BALANCE_TOO_LARGE instead of calling the node incompatible', async () => {
    const opened = await storage()
    const cursor = `${'11'.repeat(32)}:0`
    const { client: fake } = pageClient([
      { items: [], next_cursor: cursor },
      { items: [], next_cursor: cursor },
    ])

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result.error?.code).toBe('BALANCE_TOO_LARGE')
    expect(result.ready).toBe(false)
  })

  it('keeps BALANCE_TOO_LARGE during preparation', async () => {
    const opened = await storage()
    const cursor = `${'11'.repeat(32)}:0`
    const { client: fake } = pageClient([
      { items: [], next_cursor: cursor },
      { items: [], next_cursor: cursor },
    ])

    await expect(
      preparePayment({
        account: ACCOUNT,
        nodeProfile: NODE_PROFILE,
        recipient: RECIPIENT,
        amount: 1n,
        client: fake,
        cache: opened.repos.cache,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: 'BALANCE_TOO_LARGE' })
  })

  it('stores network identity, owned V1 outpoints, and only spendable V1 UTXOs for mixed versions', async () => {
    const opened = await storage()
    const spendable = walletEntry(100n, { index: 0 })
    const mempoolSpent = walletEntry(50n, { index: 1, spent: true })
    const { client: fake } = pageClient([
      {
        items: [
          spendable,
          mempoolSpent,
          walletEntry(30n, { index: 2, version: 3 }),
          walletEntry(70n, { index: 3, version: 255 }),
        ],
        next_cursor: null,
      },
    ])

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, NETWORK_ID),
    ).resolves.toMatchObject({
      networkId: NETWORK_ID,
      amount: '250',
      spendableAmount: '100',
      mempoolSpentAmount: '50',
      unsupportedAmount: '100',
      componentsKnown: true,
      utxos: [
        {
          id: spendable.id,
          output: { version: 1, amount: 100n },
        },
      ],
      ownedV1Outpoints: [spendable.id, mempoolSpent.id],
    })
  })

  it('blocks preparation for migrated caches with unknown components', () => {
    expect(
      isPreparationEnabled(
        {
          accountId: ACCOUNT.id,
          nodeProfileId: NODE_PROFILE.id,
          networkId: NETWORK_ID,
          amount: '100',
          spendableAmount: '0',
          mempoolSpentAmount: '0',
          unsupportedAmount: '0',
          componentsKnown: false,
          utxos: [],
          fetchedAt: iso(NOW),
          stale: false,
          epoch: 0,
        },
        0,
      ),
    ).toBe(false)
  })
})
