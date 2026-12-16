import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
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

const INFO = {
  status: 'ok' as const,
  syncing: false,
  tip_hash: '00'.repeat(32),
  tip_height: 1n,
  available_supply: 0n,
  public_key: '00'.repeat(32),
  peers: [],
  cummulative_difficulty: '00'.repeat(32),
}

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
      amount: '225',
      spendableAmount: '225',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos,
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    }
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toEqual(expected)
    expect(result.cache).toEqual(expected)
    expect(isPreparationEnabled(expected, 0)).toBe(true)
    expect(isPreparationEnabled(expected, 1)).toBe(false)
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

  it('stamps the captured epoch and marks a read invalidated when it advances', async () => {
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

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })

    expect(get).toHaveBeenCalledTimes(2)
    expect(result.invalidatedDuringRead).toBe(true)
    expect(result.cache).toMatchObject({ stale: true, epoch: 3 })
  })

  it('returns a storage failure when the invalidated stale repair cannot persist', async () => {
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
    vi.spyOn(opened.repos.cache, 'put')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('quota exceeded'))

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      ready: false,
      invalidatedDuringRead: true,
      cache: { stale: true, epoch: 1 },
      error: { code: 'STORAGE_FAILURE' },
    })
  })

  it('marks the cache stale and reports an unreachable node on transport failure', async () => {
    const opened = await storage()
    const priorUtxos = [makeUtxo(90n)]
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      amount: '90',
      spendableAmount: '90',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: priorUtxos,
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
      amount: '90',
      spendableAmount: '90',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: priorUtxos,
      fetchedAt: '2026-11-30T00:00:00.000Z',
      stale: true,
      epoch: 0,
    })
    expect(isPreparationEnabled(result.cache, 0)).toBe(false)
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
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos,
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
      amount: '0',
      spendableAmount: '0',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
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
    ).resolves.toMatchObject({ stale: true, epoch: 1 })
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
    ).resolves.toMatchObject({ stale: true, epoch: 1 })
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
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [makeUtxo(150n)],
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

  it('maps a quarantined health response without reading UTXOs', async () => {
    const opened = await storage()
    const getAddressUtxos = vi.fn()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => ({
        ...INFO,
        status: 'quarantined' as const,
      })),
      getAddressUtxos,
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'quarantined',
      reachable: true,
      compatible: true,
      ready: false,
    })
    expect(result.error?.code).toBe('NODE_REQUIRES_REINDEX')
    expect(getAddressUtxos).not.toHaveBeenCalled()
  })

  it('marks an existing cache stale when health reports quarantine', async () => {
    const opened = await storage()
    await opened.repos.cache.put({
      accountId: ACCOUNT.id,
      nodeProfileId: NODE_PROFILE.id,
      amount: '100',
      spendableAmount: '100',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
      componentsKnown: true,
      utxos: [],
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => ({
        ...INFO,
        status: 'quarantined' as const,
      })),
      getAddressUtxos: vi.fn(),
    }

    await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({
      amount: '100',
      stale: true,
      componentsKnown: true,
    })
  })

  it('maps a reindex error from the UTXO read to quarantined', async () => {
    const opened = await storage()
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => INFO),
      getAddressUtxos: vi.fn(async () => {
        throw new HelmHttpError(503, 'reindex', {
          apiCode: 'node_requires_reindex',
        })
      }),
    }

    const result = await refreshAccount(ACCOUNT, NODE_PROFILE, {
      client: fake,
      cache: opened.repos.cache,
      now: () => NOW,
    })

    expect(result).toMatchObject({
      state: 'quarantined',
      reachable: true,
      compatible: true,
      ready: false,
    })
    expect(result.error?.code).toBe('NODE_REQUIRES_REINDEX')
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

  it('writes v4 components and only spendable V1 UTXOs', async () => {
    const opened = await storage()
    const spendable = walletEntry(100n, { index: 0 })
    const { client: fake } = pageClient([
      {
        items: [
          spendable,
          walletEntry(50n, { index: 1, spent: true }),
          walletEntry(30n, { index: 2, version: 2 }),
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
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id),
    ).resolves.toMatchObject({
      amount: '180',
      spendableAmount: '100',
      mempoolSpentAmount: '50',
      unsupportedAmount: '30',
      componentsKnown: true,
      utxos: [
        {
          id: spendable.id,
          output: { version: 1, amount: 100n },
        },
      ],
    })
  })

  it('blocks preparation for migrated caches with unknown components', () => {
    expect(
      isPreparationEnabled(
        {
          accountId: ACCOUNT.id,
          nodeProfileId: NODE_PROFILE.id,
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
