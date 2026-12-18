import { cachedBalance, nodeInfo } from '../fixtures/wallet'
import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmTransportError,
} from '../../src/lib/helm/errors'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  OutputEntry,
  UtxoPage,
  WalletOutputEntry,
} from '../../src/lib/helm/types'
import type {
  BalanceEpoch,
  BalanceInvalidationReason,
  CachedBalance,
} from '../../src/lib/storage/db'
import {
  isPreparationEnabled,
  preparePayment,
  readAccountBalance,
  refetchAndVerifyPlan,
  refreshAccount,
  WalletWorkflowError,
  type PreparePaymentInput,
  type RefreshAccountOptions,
  type WalletHelmClient,
} from '../../src/lib/workflows/wallet'
import { UtxoSweepCache } from '../../src/lib/workflows/sweep-cache'
import {
  ACCOUNT,
  NODE_PROFILE,
  iso,
  makeUtxo,
  storage,
  toUtxoPage,
  type TestStorage,
} from './fixtures'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const RECIPIENT = 'cc'.repeat(32)
const INFO: RevisedNodeInfo = nodeInfo()
const NETWORK_ID = NODE_PROFILE.network.networkId
const CURSOR = `${'11'.repeat(32)}:0`
const ADDRESSES = [{ address: ACCOUNT.address, data: '00'.repeat(32) }]
const SINGLE = makeUtxo(150n, ACCOUNT.address, '11', 0)
const SYNCING = { ...INFO, syncing: true }
const MISMATCH = { ...INFO, network_id: 'ff'.repeat(32) }
const UNBOUND = { ...NODE_PROFILE, network: undefined }
type OutputsFn = (
  address: string,
  options?: { signal?: AbortSignal },
) => Promise<OutputEntry[]>

const client = ({
  outputs,
  ...rest
}: Partial<WalletHelmClient> & {
  outputs?: OutputsFn
} = {}): WalletHelmClient => ({
  getInfo: vi.fn(async () => INFO),
  getAddressUtxos: vi.fn(async (address, _query, options) =>
    toUtxoPage(
      await (outputs ?? (async () => [makeUtxo(150n)]))(address, options),
    ),
  ),
  ...rest,
})
const throwing = (error: Error) =>
  vi.fn(async () => {
    throw error
  })
const infoClient = (
  info: RevisedNodeInfo,
  getAddressUtxos: WalletHelmClient['getAddressUtxos'] = vi.fn(),
): WalletHelmClient => ({ getInfo: vi.fn(async () => info), getAddressUtxos })
const utxosFn = (utxos: OutputEntry[] = [SINGLE]) =>
  vi.fn<OutputsFn>(async () => utxos)

const refresh = (
  opened: TestStorage,
  client: WalletHelmClient,
  overrides: Partial<RefreshAccountOptions> = {},
) =>
  refreshAccount(ACCOUNT, NODE_PROFILE, {
    client,
    cache: opened.repos.cache,
    now: () => NOW,
    ...overrides,
  })
const prepare = (
  opened: TestStorage,
  client: WalletHelmClient,
  overrides: Partial<PreparePaymentInput> = {},
) =>
  preparePayment({
    account: ACCOUNT,
    nodeProfile: NODE_PROFILE,
    recipient: RECIPIENT,
    amount: 100n,
    client,
    cache: opened.repos.cache,
    now: () => NOW,
    ...overrides,
  })
const cacheOf = (opened: TestStorage, networkId?: string) =>
  opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, networkId)
const cachedAt = (
  amount: string,
  utxos: OutputEntry[] = [],
  overrides: Partial<CachedBalance> = {},
) =>
  cachedBalance(amount, {
    networkId: NETWORK_ID,
    utxos,
    ownedV1Outpoints: utxos.map((utxo) => utxo.id),
    fetchedAt: iso(NOW),
    ...overrides,
  })
const putCached = (
  opened: TestStorage,
  amount: string,
  utxos: OutputEntry[] = [],
  overrides: Partial<CachedBalance> = {},
) => opened.repos.cache.put(cachedAt(amount, utxos, overrides))
const rejectsWith = async (promise: Promise<unknown>, expected: object) =>
  expect(promise).rejects.toMatchObject(expected)
const prep = (
  cache: CachedBalance | undefined,
  epoch = 0,
  network = NETWORK_ID,
) => isPreparationEnabled(cache, epoch, network)

const sequence = <T>(values: T[]) =>
  values.reduce(
    (fn, value) =>
      value instanceof Error
        ? fn.mockRejectedValueOnce(value)
        : fn.mockResolvedValueOnce(value),
    vi.fn(),
  )
const mockAdvancingEpochs = (opened: TestStorage, from = 1) => {
  const epoch = (
    value: number,
    reason: BalanceInvalidationReason,
  ): BalanceEpoch => ({
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    epoch: value,
    updatedAt: iso(NOW),
    reason,
  })
  return vi
    .spyOn(opened.repos.reconciliation, 'get')
    .mockResolvedValueOnce(epoch(from, 'submission'))
    .mockResolvedValueOnce(epoch(from + 1, 'outcome'))
}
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
  const output = {
    version: overrides.version ?? 1,
    amount,
    data: overrides.data ?? entry.output.data,
    commitment: overrides.commitment ?? entry.output.commitment,
  }
  return {
    id: entry.id,
    output,
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}
const page = (
  items: WalletOutputEntry[],
  next_cursor: string | null = null,
): UtxoPage => ({ items, next_cursor })
function pageClient(pages: UtxoPage[]) {
  const calls: Array<{ address: string; query: unknown }> = []
  const getAddressUtxos = vi.fn(async (address: string, query: unknown) => {
    calls.push({ address, query })
    const current = pages.shift()
    if (current === undefined) throw new Error('unexpected extra page')
    return current
  })
  return {
    client: { getInfo: vi.fn(async () => INFO), getAddressUtxos },
    calls,
  }
}
const legacyCache = (): CachedBalance => ({
  accountId: ACCOUNT.id,
  nodeProfileId: NODE_PROFILE.id,
  amount: '500',
  spendableAmount: '500',
  componentsKnown: true,
  utxos: [],
  mempoolSpentAmount: '0',
  unsupportedAmount: '0',
  fetchedAt: iso(NOW),
  stale: false,
  epoch: 0,
})
function test(
  name: string,
  run: (opened: TestStorage) => Promise<void> | void,
) {
  it(name, async () => {
    await run(await storage())
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('refreshAccount freshness', () => {
  test('advances fetchedAt even when the UTXO set is identical', async (opened) => {
    const fake = client({ outputs: utxosFn([SINGLE]) })
    await refresh(opened, fake)
    const later = NOW + 60_000
    await refresh(opened, fake, { now: () => later })
    // Skipping the write froze this timestamp and made a healthy wallet read as stale.
    expect((await cacheOf(opened))?.fetchedAt).toBe(
      new Date(later).toISOString(),
    )
  })

  test('keeps every balance component truthful when a sweep is reused', async (opened) => {
    // One Spendable v1 output, one v1 output spent in the mempool, one v2 output.
    const utxoPage = page([
      walletEntry(100n),
      walletEntry(40n, { index: 1, spent: true }),
      walletEntry(500n, { index: 2, version: 2 }),
    ])
    const getAddressUtxos = vi.fn(async () => utxoPage)
    const fake = client({ getAddressUtxos })
    const sweep = new UtxoSweepCache({ ttlMs: 10_000 })
    // Two reads moments apart: the second is served by the shared sweep.
    await refresh(opened, fake, { sweepCache: sweep })
    const reads = getAddressUtxos.mock.calls.length
    await refresh(opened, fake, { now: () => NOW + 1_000, sweepCache: sweep })
    expect(getAddressUtxos.mock.calls.length).toBe(reads)
    const stored = await cacheOf(opened)
    // A sweep hit must not fabricate a zero for components it did not measure.
    expect(stored).toMatchObject({
      mempoolSpentAmount: '40',
      unsupportedAmount: '500',
      spendableAmount: '100',
    })
  })
})

describe('refreshAccount', () => {
  test('caches the amount, UTXOs, and timestamp after a ready refresh', async (opened) => {
    const utxos = [SINGLE, makeUtxo(75n, ACCOUNT.address, '22', 3)]
    const fake = client({ outputs: utxosFn(utxos) })
    const expected: CachedBalance = cachedAt('225', utxos)
    const result = await refresh(opened, fake)
    expect(result).toMatchObject({
      state: 'ready',
      reachable: true,
      compatible: true,
      ready: true,
      cache: expected,
    })
    expect(fake.getInfo).toHaveBeenCalledTimes(1)
    expect(fake.getAddressUtxos).toHaveBeenCalledTimes(1)
    expect(fake.getAddressUtxos).toHaveBeenCalledWith(
      ACCOUNT.address,
      expect.anything(),
      expect.anything(),
    )
    await expect(cacheOf(opened)).resolves.toEqual(expected)
    expect([
      prep(expected),
      prep(expected, 1),
      prep(expected, 0, 'ff'.repeat(32)),
    ]).toEqual([true, false, false])
  })

  test('ignores pending listing outputs instead of counting them as balance', async (opened) => {
    const pending = makeUtxo(500n, ACCOUNT.address, '22', 1)
    const fake = client({
      getAddressUtxos: vi.fn(async () =>
        page([
          { ...SINGLE, spent_in_mempool: false, pending: false },
          { ...pending, spent_in_mempool: false, pending: true },
        ]),
      ),
    })
    const result = await refresh(opened, fake)
    expect(result.cache).toMatchObject({
      amount: '150',
      spendableAmount: '150',
      mempoolSpentAmount: '0',
      unsupportedAmount: '0',
    })
    expect([result.cache?.utxos, result.cache?.ownedV1Outpoints]).toEqual([
      [SINGLE],
      [SINGLE.id],
    ])
  })

  test('records a real empty UTXO set as zero with a matching epoch', async (opened) => {
    const result = await refresh(opened, client({ outputs: utxosFn([]) }))
    expect(result.cache).toMatchObject({ amount: '0', stale: false, epoch: 0 })
    await expect(cacheOf(opened)).resolves.toMatchObject({
      amount: '0',
      stale: false,
      epoch: 0,
    })
  })

  test('does not synthesize a zero cache when the first refresh fails', async (opened) => {
    const result = await refresh(
      opened,
      client({ getInfo: throwing(new HelmTransportError('offline')) }),
    )
    expect(result.cache).toBeUndefined()
    await expect(cacheOf(opened)).resolves.toBeUndefined()
  })

  it.each([
    [
      'discards a refresh whose epoch advances during the read without writing cache',
      undefined,
    ],
    [
      'preserves an existing matching cache when a late refresh is superseded',
      cachedAt('77', [makeUtxo(77n)], {
        fetchedAt: '2026-11-30T00:00:00.000Z',
        epoch: 3,
      }),
    ],
  ])('%s', async (_name, prior) => {
    const opened = await storage()
    if (prior) await opened.repos.cache.put(prior)
    const get = mockAdvancingEpochs(opened, 3)
    const put = vi.spyOn(opened.repos.cache, 'put')
    const result = await refresh(opened, client(), {
      reconciliation: opened.repos.reconciliation,
    })
    expect(result).toMatchObject({
      invalidatedDuringRead: true,
      ready: false,
      cache: prior,
    })
    expect(put).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledTimes(2)
    if (prior) await expect(cacheOf(opened, NETWORK_ID)).resolves.toEqual(prior)
    else await expect(cacheOf(opened, NETWORK_ID)).resolves.toBeUndefined()
  })

  test('marks the cache stale and reports an unreachable node on transport failure', async (opened) => {
    const priorUtxos = [makeUtxo(90n)]
    await putCached(opened, '90', priorUtxos, {
      fetchedAt: '2026-11-30T00:00:00.000Z',
    })
    const fake = client({
      getInfo: throwing(
        new HelmTransportError('The Helm node could not be reached'),
      ),
    })
    const result = await refresh(opened, fake)
    expect(result).toMatchObject({
      state: 'unreachable',
      reachable: false,
      compatible: false,
      ready: false,
    })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
    await expect(cacheOf(opened)).resolves.toEqual(
      cachedAt('90', priorUtxos, {
        fetchedAt: '2026-11-30T00:00:00.000Z',
        stale: true,
      }),
    )
    expect(prep(result.cache)).toBe(false)
  })

  it.each([
    ['incompatible payload', new HelmIncompatibleResponseError('bad info')],
    ['HTTP error', new HelmHttpError(503, 'node unavailable')],
  ])(
    'reports a reachable but incompatible node for an info %s',
    async (_label, error) => {
      const opened = await storage()
      const result = await refresh(opened, client({ getInfo: throwing(error) }))
      expect(result).toMatchObject({
        state: 'incompatible',
        reachable: true,
        compatible: false,
        ready: false,
        cache: undefined,
        error: { code: 'NODE_INCOMPATIBLE' },
      })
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
      const result = await refresh(opened, client({ outputs: throwing(error) }))
      expect(result).toMatchObject({
        state,
        reachable,
        ready: false,
        cache: undefined,
      })
      expect(result.error).toBeInstanceOf(WalletWorkflowError)
    },
  )

  test('never calls the browser fetch implementation directly', async (opened) => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await refresh(opened, client())
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('preparePayment', () => {
  test('rejects an invalid recipient before any node request', async (opened) => {
    const outputs = utxosFn()
    await rejectsWith(
      prepare(opened, client({ outputs }), { recipient: 'zz' }),
      { code: 'INVALID_PAYMENT' },
    )
    expect(outputs).not.toHaveBeenCalled()
  })

  test('reports cache write failures separately from node health', async (opened) => {
    const put = vi
      .spyOn(opened.repos.cache, 'put')
      .mockRejectedValueOnce(new Error('quota exceeded'))
    const result = await refresh(opened, client())
    expect(result).toMatchObject({
      state: 'ready',
      error: { code: 'STORAGE_FAILURE' },
    })
    expect(put).toHaveBeenCalledTimes(1)
  })

  test('plans from fresh UTXOs and exposes every review field', async (opened) => {
    const utxos = [makeUtxo(150n)]
    const prepared = await prepare(opened, client({ outputs: utxosFn(utxos) }))
    expect(prepared).toMatchObject({
      epoch: 0,
      review: {
        accountId: ACCOUNT.id,
        senderAddress: ACCOUNT.address,
        recipient: RECIPIENT,
        amount: '100',
        fee: '0',
        nodeProfileId: NODE_PROFILE.id,
        nodeName: NODE_PROFILE.name,
        networkLabel: NODE_PROFILE.networkLabel,
        reviewedAt: iso(NOW),
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        outputs: [{ amount: 100n }, { amount: 50n }],
        selectedUtxos: utxos,
      },
    })
    expect(prepared.review.fingerprint).toBe(prepared.plan.fingerprint)
    expect(prepared.review.outputs).toEqual(prepared.plan.outputs)
    await expect(cacheOf(opened)).resolves.toEqual(cachedAt('150', utxos))
  })

  test('deducts an optional fee from change and exposes it in review', async (opened) => {
    const utxos = [makeUtxo(150n)]
    const prepared = await prepare(
      opened,
      client({ outputs: utxosFn(utxos) }),
      { fee: 10n },
    )
    expect({
      reviewFee: prepared.review.fee,
      planFee: prepared.plan.fee,
    }).toEqual({ reviewFee: '10', planFee: 10n })
    expect(prepared.review.outputs.map((output) => output.amount)).toEqual([
      100n,
      40n,
    ])
    expect(prepared.plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  test('refuses to prepare while the cached state is stale', async (opened) => {
    await putCached(opened, '0', [], { stale: true })
    const fake = client()
    await rejectsWith(prepare(opened, fake), {
      name: 'WalletWorkflowError',
      code: 'PREPARATION_DISABLED',
    })
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
  })

  test('rejects preparation when the epoch advances during the UTXO read', async (opened) => {
    mockAdvancingEpochs(opened)
    await rejectsWith(
      prepare(opened, client(), {
        reconciliation: opened.repos.reconciliation,
      }),
      { code: 'BALANCE_INVALIDATED' },
    )
    await expect(cacheOf(opened)).resolves.toBeUndefined()
  })

  test('refuses to sign when the epoch advances during refetch', async (opened) => {
    const prepared = await prepare(opened, client())
    mockAdvancingEpochs(opened)
    const refetch = refetchAndVerifyPlan(prepared, {
      client: client(),
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
      now: () => NOW,
    })
    await rejectsWith(refetch, { code: 'BALANCE_INVALIDATED' })
    await expect(cacheOf(opened)).resolves.toMatchObject({
      networkId: NETWORK_ID,
      fetchedAt: iso(NOW),
      stale: false,
      epoch: 0,
    })
  })

  test('preserves the prepared epoch when refetch has no reconciliation repository', async (opened) => {
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => NOW,
    )
    const prepared = await prepare(opened, client(), {
      reconciliation: opened.repos.reconciliation,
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

  test('refuses preparation when the cached epoch no longer matches', async (opened) => {
    await putCached(opened, '150', [makeUtxo(150n)])
    await opened.repos.reconciliation.bump(
      ACCOUNT.id,
      NODE_PROFILE.id,
      'submission',
      () => NOW,
    )
    const fake = client()
    await rejectsWith(
      prepare(opened, fake, { reconciliation: opened.repos.reconciliation }),
      { code: 'PREPARATION_DISABLED' },
    )
    expect(fake.getAddressUtxos).not.toHaveBeenCalled()
  })

  test('accepts decimal string amounts and rejects invalid ones locally', async (opened) => {
    const prepared = await prepare(opened, client(), { amount: '100' })
    expect(prepared.plan.amount).toBe(100n)
    await rejectsWith(prepare(opened, client(), { amount: '-1' }), {
      code: 'INVALID_PAYMENT',
    })
  })

  test('does not reclassify a cache write failure as node incompatibility', async (opened) => {
    vi.spyOn(opened.repos.cache, 'put').mockRejectedValueOnce(
      new Error('quota exceeded'),
    )
    await rejectsWith(prepare(opened, client()), { code: 'STORAGE_FAILURE' })
  })

  test('rejects any changed profile field before refetching', async (opened) => {
    const outputs = utxosFn([SINGLE])
    const prepared = await prepare(opened, client({ outputs }))
    const callsBeforeRefetch = outputs.mock.calls.length
    const network = NODE_PROFILE.network
    for (const currentProfile of [
      { ...NODE_PROFILE, name: 'Renamed node' },
      { ...NODE_PROFILE, dedicated: false },
      { ...NODE_PROFILE, network: { ...network, networkId: 'bb'.repeat(32) } },
      {
        ...NODE_PROFILE,
        network: { ...network, genesisHash: 'cc'.repeat(32) },
      },
      { ...NODE_PROFILE, network: { ...network, networkId: 'invalid' } },
    ])
      await rejectsWith(
        refetchAndVerifyPlan(prepared, {
          client: client({ outputs }),
          currentProfile,
          now: () => NOW,
        }),
        { code: 'PROFILE_CHANGED' },
      )
    expect(outputs).toHaveBeenCalledTimes(callsBeforeRefetch)
  })

  test('invalidates a prepared payment when refetched UTXOs change the fingerprint', async (opened) => {
    const original = [SINGLE]
    const replaced = [
      makeUtxo(90n, ACCOUNT.address, '11', 0),
      makeUtxo(150n, ACCOUNT.address, '22', 1),
    ]
    const outputs = vi
      .fn<OutputsFn>()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(replaced)
    const prepared = await prepare(opened, client({ outputs }))
    await rejectsWith(
      refetchAndVerifyPlan(prepared, {
        client: client({ outputs }),
        cache: opened.repos.cache,
        now: () => NOW + 1_000,
      }),
      { name: 'WalletWorkflowError', code: 'PLAN_CHANGED' },
    )
    await expect(cacheOf(opened)).resolves.toMatchObject({
      utxos: replaced,
      stale: false,
      epoch: 0,
      fetchedAt: iso(NOW + 1_000),
    })
  })

  test('keeps a prepared payment valid when the refetched fingerprint matches', async (opened) => {
    const outputs = utxosFn()
    const prepared = await prepare(opened, client({ outputs }))
    const rechecked = await refetchAndVerifyPlan(prepared, {
      client: client({ outputs }),
      cache: opened.repos.cache,
      now: () => NOW + 2_000,
    })
    expect(rechecked.review.fingerprint).toBe(prepared.review.fingerprint)
    expect(rechecked.review.reviewedAt).toBe(iso(NOW + 2_000))
  })

  it.each([
    [
      'requires a bound profile before preparation',
      UNBOUND,
      'prepare',
      { code: 'NODE_UNBOUND' },
      undefined,
    ],
    [
      'requires a confirmed network binding before contacting the node',
      UNBOUND,
      'refresh',
      undefined,
      {
        state: 'unbound',
        reachable: false,
        compatible: false,
        ready: false,
        cache: undefined,
        error: { code: 'NODE_UNBOUND' },
      },
    ],
    [
      'rejects a malformed profile binding as INVALID_PAYMENT instead of unbound',
      {
        ...NODE_PROFILE,
        network: { ...NODE_PROFILE.network, networkId: 'invalid' },
      },
      'refresh',
      { code: 'INVALID_PAYMENT' },
      undefined,
    ],
  ])('%s', async (_name, profile, operation, rejection, resultExpected) => {
    const opened = await storage()
    const getInfo = vi.fn(async () => INFO)
    const getAddressUtxos = vi.fn()
    const fake = { getInfo, getAddressUtxos }
    const action =
      operation === 'prepare'
        ? prepare(opened, fake, { nodeProfile: profile })
        : refreshAccount(ACCOUNT, profile, {
            client: fake,
            cache: opened.repos.cache,
            now: () => NOW,
          })
    if (rejection) await rejectsWith(action, rejection)
    else if (resultExpected) expect(await action).toMatchObject(resultExpected)
    expect({
      info: getInfo.mock.calls.length,
      utxos: getAddressUtxos.mock.calls.length,
    }).toEqual({ info: 0, utxos: 0 })
  })

  it.each([
    ['mismatched network', MISMATCH, 'NODE_MISMATCH'],
    ['syncing node', SYNCING, 'NODE_SYNCING'],
  ])(
    'rejects preparation on %s before reading UTXOs and keeps matching cache stale',
    async (_label, info, code) => {
      const opened = await storage()
      await putCached(opened, '150', [makeUtxo(150n)])
      const getAddressUtxos = vi.fn()
      const getInfo = vi.fn(async () => info)
      await rejectsWith(prepare(opened, { getInfo, getAddressUtxos }), { code })
      expect({
        info: getInfo.mock.calls.length,
        utxos: getAddressUtxos.mock.calls.length,
      }).toEqual({ info: 1, utxos: 0 })
      await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
        amount: '150',
        stale: true,
      })
    },
  )

  test('refetches fresh bound info before UTXOs and never uses a shared sweep for verification', async (opened) => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const prepared = await prepare(
      opened,
      client({ outputs: utxosFn([SINGLE]) }),
      { sweepCache },
    )
    const calls: string[] = []
    const refetchOutputs = vi.fn<OutputsFn>(async () => {
      calls.push('utxos')
      return [SINGLE]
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
    expect({
      calls,
      info: refetchInfo.mock.calls.length,
      outputs: refetchOutputs.mock.calls.length,
    }).toEqual({ calls: ['info', 'utxos'], info: 1, outputs: 1 })
  })

  test('does not reuse a prepared sweep when refetching after a warm fee read', async (opened) => {
    const sweepCache = new UtxoSweepCache({ ttlMs: 10_000 })
    const originalOutputs = utxosFn()
    const prepared = await prepare(
      opened,
      client({ outputs: originalOutputs }),
      { sweepCache },
    )
    const refetchOutputs = utxosFn()
    // A second preparation inside the TTL is served by the sweep.
    await prepare(opened, client({ outputs: originalOutputs }), {
      now: () => NOW + 100,
      sweepCache,
    })
    await refetchAndVerifyPlan(prepared, {
      client: client({ outputs: refetchOutputs }),
      cache: opened.repos.cache,
      now: () => NOW + 200,
    })
    expect([
      originalOutputs.mock.calls.length,
      refetchOutputs.mock.calls.length,
    ]).toEqual([1, 1])
  })
})

describe('balance components and paging', () => {
  test('splits spendable, mempool-spent, and unsupported outputs', async () => {
    const { client: fake } = pageClient([
      page([
        walletEntry(100n, { index: 0 }),
        walletEntry(50n, { index: 1, spent: true }),
        walletEntry(30n, { index: 2, version: 2 }),
        walletEntry(20n, { index: 3, version: 3, spent: true }),
        // Duplicate and foreign outputs never add to the total.
        walletEntry(100n, { index: 0 }),
        walletEntry(999n, { index: 4, commitment: 'ee'.repeat(32) }),
      ]),
    ])
    await expect(readAccountBalance(fake, ADDRESSES)).resolves.toMatchObject({
      balance: 200n,
      spendable: 100n,
      mempoolSpent: 50n,
      unsupported: 50n,
    })
  })

  test('pages until next_cursor is null', async () => {
    const first = walletEntry(10n, { index: 0 })
    const second = walletEntry(20n, { index: 1 })
    const { client: fake, calls } = pageClient([
      page([first], `${'11'.repeat(32)}:0`),
      page([second]),
    ])
    const breakdown = await readAccountBalance(fake, ADDRESSES)
    expect({ balance: breakdown.balance, calls: calls.length }).toEqual({
      balance: 30n,
      calls: 2,
    })
    expect(calls[1]?.query).toMatchObject({ cursor: `${'11'.repeat(32)}:0` })
  })

  it.each([
    [
      'fails closed on a non-advancing cursor',
      () => [page([], CURSOR), page([], CURSOR)],
    ],
    [
      'fails closed after the page cap',
      () =>
        Array.from({ length: 100 }, (_, index) =>
          page(
            [walletEntry(1n, { index: index % 256 })],
            `${'11'.repeat(32)}:${index % 256}`,
          ),
        ),
    ],
  ])('%s', async (_name, makePages) => {
    const { client: fake } = pageClient(makePages())
    await rejectsWith(readAccountBalance(fake, ADDRESSES), {
      code: 'BALANCE_TOO_LARGE',
    })
  })

  test('fetches fresh revised info before paging UTXOs', async (opened) => {
    const calls: string[] = []
    const fake: WalletHelmClient = {
      getInfo: vi.fn(async () => {
        calls.push('info')
        return INFO
      }),
      getAddressUtxos: vi.fn(async () => {
        calls.push('utxos')
        return toUtxoPage([makeUtxo(150n)])
      }),
    }
    const result = await refresh(opened, fake)
    expect({ state: result.state, calls }).toEqual({
      state: 'ready',
      calls: ['info', 'utxos'],
    })
  })

  test('reports a syncing node without reading UTXOs and keeps matching cache stale', async (opened) => {
    await putCached(opened, '100')
    const getAddressUtxos = vi.fn()
    const result = await refresh(opened, infoClient(SYNCING, getAddressUtxos))
    expect(result).toMatchObject({
      state: 'syncing',
      reachable: true,
      compatible: true,
      ready: false,
      cache: { amount: '100', stale: true },
      error: { code: 'NODE_SYNCING' },
    })
    expect([getAddressUtxos.mock.calls.length, prep(result.cache)]).toEqual([
      0,
      false,
    ])
    await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
      amount: '100',
      stale: true,
    })
  })

  const recoveryUtxo = walletEntry(150n)
  const okPage = () => page([recoveryUtxo])
  it.each([
    [
      'recovers from syncing after fresh matching /info and a complete UTXO sweep',
      [INFO, SYNCING, INFO, INFO],
      [okPage(), okPage(), okPage()],
      'recover',
      'ready',
      3,
    ],
    [
      'stays blocked after syncing when recovery /info mismatches the binding',
      [INFO, SYNCING, MISMATCH, MISMATCH],
      [okPage()],
      'mismatch',
      'mismatch',
      1,
    ],
    [
      'stays blocked after syncing when the recovery UTXO sweep is interrupted',
      [INFO, SYNCING, INFO],
      [
        okPage(),
        page([recoveryUtxo], 'cursor-2'),
        new HelmTransportError('connection reset'),
      ],
      'interrupted',
      'unreachable',
      3,
    ],
  ])(
    '%s',
    async (_name, infos, utxoReplies, kind, expectedState, utxoCalls) => {
      const opened = await storage()
      const fake = {
        getInfo: sequence<RevisedNodeInfo>(infos),
        getAddressUtxos: sequence(utxoReplies),
      }
      const seeded = await refresh(opened, fake)
      const syncing = await refresh(opened, fake, { now: () => NOW + 1_000 })
      expect(isPreparationEnabled(syncing.cache, 0, NETWORK_ID)).toBe(false)
      if (kind === 'recover') {
        expect([seeded.state, seeded.ready, prep(seeded.cache)]).toEqual([
          'ready',
          true,
          true,
        ])
        expect(fake.getAddressUtxos).toHaveBeenCalledTimes(1)
        expect(syncing).toMatchObject({
          state: 'syncing',
          ready: false,
          cache: { amount: '150', stale: true },
        })
        expect(fake.getAddressUtxos).toHaveBeenCalledTimes(1)
        await rejectsWith(prepare(opened, fake, { now: () => NOW + 1_500 }), {
          code: 'PREPARATION_DISABLED',
        })
        expect(fake.getInfo).toHaveBeenCalledTimes(2)
        expect(fake.getAddressUtxos).toHaveBeenCalledTimes(1)
      }
      const finished = await refresh(opened, fake, { now: () => NOW + 2_000 })
      expect(finished).toMatchObject({
        state: expectedState,
        ready: kind === 'recover',
        cache: { amount: '150', stale: kind !== 'recover' },
      })
      expect(isPreparationEnabled(finished.cache, 0, NETWORK_ID)).toBe(
        kind === 'recover',
      )
      if (kind === 'recover') {
        const prepared = await prepare(opened, fake, { now: () => NOW + 2_500 })
        expect(prepared.review).toMatchObject({
          amount: '100',
          nodeProfileId: NODE_PROFILE.id,
          networkLabel: NODE_PROFILE.networkLabel,
          fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
        expect(fake.getInfo).toHaveBeenCalledTimes(4)
      } else {
        await rejectsWith(prepare(opened, fake, { now: () => NOW + 2_500 }), {
          code: 'PREPARATION_DISABLED',
        })
        if (kind === 'mismatch')
          await rejectsWith(
            preparePayment({
              account: ACCOUNT,
              nodeProfile: NODE_PROFILE,
              recipient: RECIPIENT,
              amount: 100n,
              client: fake,
              now: () => NOW + 3_000,
            }),
            { code: 'NODE_MISMATCH' },
          )
      }
      expect(fake.getAddressUtxos).toHaveBeenCalledTimes(utxoCalls)
    },
  )

  it.each([
    [
      'reports a network mismatch and keeps only matching cache rows stale',
      MISMATCH,
      {
        state: 'mismatch',
        reachable: true,
        compatible: true,
        ready: false,
        cache: { amount: '100', stale: true },
      },
      true,
    ],
    [
      'reports a genesis-only network mismatch',
      { ...INFO, genesis_hash: 'cc'.repeat(32) },
      { state: 'mismatch', ready: false },
      false,
    ],
  ])('%s', async (_name, info, expected, seedsRows) => {
    const opened = await storage()
    let nonMatchingRow: CachedBalance | undefined
    if (seedsRows) {
      await putCached(opened, '100')
      nonMatchingRow = cachedBalance('777', {
        accountId: 'account-other',
        networkId: 'ff'.repeat(32),
        ownedV1Outpoints: [],
        fetchedAt: iso(NOW),
      })
      await opened.repos.cache.put(nonMatchingRow)
    }
    const getAddressUtxos = vi.fn()
    const result = await refresh(opened, infoClient(info, getAddressUtxos))
    expect(result).toMatchObject({
      ...expected,
      error: { code: 'NODE_MISMATCH' },
    })
    expect(getAddressUtxos).not.toHaveBeenCalled()
    if (seedsRows) {
      await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
        amount: '100',
        stale: true,
      })
      // A row for another network binding must not be marked stale by the mismatch fallback.
      await expect(
        opened.repos.cache.get('account-other', NODE_PROFILE.id),
      ).resolves.toEqual(nonMatchingRow)
    }
  })

  test('ignores legacy unscoped cache rows on failed refresh and preparation checks', async (opened) => {
    const legacy = legacyCache()
    await opened.repos.cache.put(legacy)
    const result = await refresh(
      opened,
      client({ getInfo: throwing(new HelmTransportError('offline')) }),
    )
    expect(result.cache).toBeUndefined()
    expect([
      await cacheOf(opened),
      prep(legacy),
      prep(legacy, 0, NETWORK_ID),
    ]).toEqual([legacy, false, false])
  })

  test('replaces a legacy unscoped cache row with scoped network data on refresh', async (opened) => {
    await opened.repos.cache.put(legacyCache())
    const result = await refresh(opened, client())
    expect(result.cache).toMatchObject({ networkId: NETWORK_ID, amount: '150' })
    await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
      networkId: NETWORK_ID,
      amount: '150',
      stale: false,
    })
  })

  test('does not reuse a cache row after the same profile ID is rebound to another network', async (opened) => {
    const oldNetwork = 'ff'.repeat(32)
    await opened.repos.cache.put(cachedAt('500', [], { networkId: oldNetwork }))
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
    expect(result.cache).toMatchObject({ networkId: NETWORK_ID, amount: '150' })
    await expect(
      opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id, oldNetwork),
    ).resolves.toBeUndefined()
    await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
      networkId: NETWORK_ID,
      amount: '150',
    })
  })

  it.each([
    [
      'propagates BALANCE_TOO_LARGE instead of calling the node incompatible',
      'refresh',
    ],
    ['keeps BALANCE_TOO_LARGE during preparation', 'prepare'],
  ])('%s', async (_name, operation) => {
    const opened = await storage()
    const { client: fake } = pageClient([page([], CURSOR), page([], CURSOR)])
    if (operation === 'refresh') {
      const result = await refresh(opened, fake)
      expect(result).toMatchObject({
        ready: false,
        error: { code: 'BALANCE_TOO_LARGE' },
      })
    } else
      await rejectsWith(prepare(opened, fake, { amount: 1n }), {
        code: 'BALANCE_TOO_LARGE',
      })
  })

  test('stores network identity, owned V1 outpoints, and only spendable V1 UTXOs for mixed versions', async (opened) => {
    const spendable = walletEntry(100n, { index: 0 })
    const mempoolSpent = walletEntry(50n, { index: 1, spent: true })
    const { client: fake } = pageClient([
      page([
        spendable,
        mempoolSpent,
        walletEntry(30n, { index: 2, version: 3 }),
        walletEntry(70n, { index: 3, version: 255 }),
      ]),
    ])
    await refresh(opened, fake)
    await expect(cacheOf(opened, NETWORK_ID)).resolves.toMatchObject({
      networkId: NETWORK_ID,
      amount: '250',
      spendableAmount: '100',
      mempoolSpentAmount: '50',
      unsupportedAmount: '100',
      componentsKnown: true,
      utxos: [{ id: spendable.id, output: { version: 1, amount: 100n } }],
      ownedV1Outpoints: [spendable.id, mempoolSpent.id],
    })
  })

  it('blocks preparation for migrated caches with unknown components', () => {
    expect(
      prep(
        cachedBalance('100', {
          networkId: NETWORK_ID,
          spendableAmount: '0',
          componentsKnown: false,
          fetchedAt: iso(NOW),
        }),
      ),
    ).toBe(false)
  })
})
