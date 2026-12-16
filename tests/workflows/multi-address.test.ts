import 'fake-indexeddb/auto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { AccountRecord } from '../../src/lib/storage/db'
import type { OutputEntry } from '../../src/lib/helm/types'
import {
  preparePayment,
  refreshAccount,
} from '../../src/lib/workflows/wallet'
import {
  ACCOUNT,
  NODE_PROFILE,
  ZERO_32,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from './fixtures'

const DERIVED_DATA = '01'.repeat(32)
const DERIVED_ADDRESS = 'cd'.repeat(32)

const MULTI_ACCOUNT: AccountRecord = {
  ...ACCOUNT,
  additionalAddresses: [
    {
      id: 'address-derived',
      data: DERIVED_DATA,
      address: DERIVED_ADDRESS,
      createdAt: '2026-12-02T00:00:00.000Z',
    },
  ],
}

const INFO: RevisedNodeInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: 'aa'.repeat(32),
  tip_height: 42n,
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

function derivedUtxo(amount: bigint, txByte: string): OutputEntry {
  return {
    id: { tx_hash: txByte.repeat(32), index: 0 },
    output: {
      version: 1,
      amount,
      data: DERIVED_DATA,
      commitment: DERIVED_ADDRESS,
    },
  }
}

function client(
  outputs: Record<string, OutputEntry[]>,
  options: { spent?: Iterable<string>; info?: RevisedNodeInfo } = {},
) {
  const requested: string[] = []
  const spent = new Set(options.spent ?? [])
  return {
    requested,
    getNodeInfo: vi.fn(async () => options.info ?? INFO),
    async getInfo() {
      return options.info ?? INFO
    },
    async getAddressUtxos(address: string) {
      requested.push(address)
      return {
        items: (outputs[address] ?? []).map((entry) => ({
          id: entry.id,
          output: entry.output,
          spent_in_mempool: spent.has(
            `${entry.id.tx_hash}:${entry.id.index}`,
          ),
          pending: false,
        })),
        next_cursor: null,
      }
    },
  }
}

const storages: TestStorage[] = []

async function storage(): Promise<TestStorage> {
  const opened = await openTestStorage('helm-multi-address')
  storages.push(opened)
  return opened
}

afterEach(async () => {
  for (const opened of storages.splice(0)) {
    await opened.close()
  }
})

describe('multiple addresses on one account', () => {
  it('refreshes and combines UTXOs from every address', async () => {
    const opened = await storage()
    const primary = makeUtxo(10n, ACCOUNT.address, '11')
    const derived = derivedUtxo(20n, '22')
    const node = client({
      [ACCOUNT.address]: [primary],
      [DERIVED_ADDRESS]: [derived],
    })

    const result = await refreshAccount(MULTI_ACCOUNT, NODE_PROFILE, {
      client: node,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
    })

    expect(result.state).toBe('ready')
    expect(result.cache?.networkId).toBe(NODE_PROFILE.network.networkId)
    expect(result.cache?.amount).toBe('30')
    expect(result.cache?.utxos).toEqual([primary, derived])
    expect(result.cache?.ownedV1Outpoints).toEqual([primary.id, derived.id])
    expect(node.getNodeInfo).toHaveBeenCalledTimes(1)
    expect(node.requested).toEqual([ACCOUNT.address, DERIVED_ADDRESS])
    expect(await opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id)).toEqual(
      result.cache,
    )
  })

  it('records owned V1 outpoints across addresses including mempool-spent ones', async () => {
    const opened = await storage()
    const primary = makeUtxo(10n, ACCOUNT.address, '11')
    const derived = derivedUtxo(20n, '22')
    const node = client(
      {
        [ACCOUNT.address]: [primary],
        [DERIVED_ADDRESS]: [derived],
      },
      { spent: [`${derived.id.tx_hash}:${derived.id.index}`] },
    )

    const result = await refreshAccount(MULTI_ACCOUNT, NODE_PROFILE, {
      client: node,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
    })

    expect(result.cache).toMatchObject({
      networkId: NODE_PROFILE.network.networkId,
      amount: '30',
      spendableAmount: '10',
      mempoolSpentAmount: '20',
      utxos: [primary],
      ownedV1Outpoints: [primary.id, derived.id],
    })
  })

  it('prepares a payment that spends from a derived address', async () => {
    const opened = await storage()
    const primary = makeUtxo(10n, ACCOUNT.address, '11')
    const derived = derivedUtxo(20n, '22')
    const node = client({
      [ACCOUNT.address]: [primary],
      [DERIVED_ADDRESS]: [derived],
    })

    await refreshAccount(MULTI_ACCOUNT, NODE_PROFILE, {
      client: node,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
    })
    const prepared = await preparePayment({
      account: MULTI_ACCOUNT,
      nodeProfile: NODE_PROFILE,
      recipient: 'cc'.repeat(32),
      amount: 25n,
      client: node,
      cache: opened.repos.cache,
      reconciliation: opened.repos.reconciliation,
    })

    expect(prepared.plan.selectedUtxos).toEqual([primary, derived])
    expect(prepared.review.senderAddress).toBe(ACCOUNT.address)
    expect(prepared.review.outputs[0]).toMatchObject({
      amount: 25n,
      data: ZERO_32,
      commitment: 'cc'.repeat(32),
    })
    expect(prepared.review.outputs[1]).toMatchObject({
      amount: 5n,
      data: ZERO_32,
      commitment: ACCOUNT.address,
    })
    expect(node.getNodeInfo).toHaveBeenCalledTimes(2)
  })
})
