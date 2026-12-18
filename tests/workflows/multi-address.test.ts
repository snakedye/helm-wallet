import { nodeInfo } from '../fixtures/wallet'
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { AccountRecord } from '../../src/lib/storage/db'
import type { OutputEntry } from '../../src/lib/helm/types'
import { preparePayment, refreshAccount } from '../../src/lib/workflows/wallet'
import { ACCOUNT, NODE_PROFILE, ZERO_32, makeUtxo, storage } from './fixtures'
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
const INFO: RevisedNodeInfo = nodeInfo({ tip_height: 42n })
const derivedUtxo = (amount: bigint, txByte: string): OutputEntry => ({
  id: { tx_hash: txByte.repeat(32), index: 0 },
  output: {
    version: 1,
    amount,
    data: DERIVED_DATA,
    commitment: DERIVED_ADDRESS,
  },
})
function client(
  outputs: Record<string, OutputEntry[]>,
  options: { spent?: Iterable<string>; info?: RevisedNodeInfo } = {},
) {
  const requested: string[] = []
  const spent = new Set(options.spent ?? [])
  return {
    requested,
    getInfo: vi.fn(async () => options.info ?? INFO),
    async getAddressUtxos(address: string) {
      requested.push(address)
      const items = (outputs[address] ?? []).map((entry) => ({
        id: entry.id,
        output: entry.output,
        spent_in_mempool: spent.has(`${entry.id.tx_hash}:${entry.id.index}`),
        pending: false,
      }))
      return { items, next_cursor: null }
    },
  }
}
async function refreshed(options: { spent?: Iterable<string> } = {}) {
  const opened = await storage()
  const primary = makeUtxo(10n, ACCOUNT.address, '11')
  const derived = derivedUtxo(20n, '22')
  const node = client(
    { [ACCOUNT.address]: [primary], [DERIVED_ADDRESS]: [derived] },
    options,
  )
  const result = await refreshAccount(MULTI_ACCOUNT, NODE_PROFILE, {
    client: node,
    cache: opened.repos.cache,
    reconciliation: opened.repos.reconciliation,
  })
  return { opened, primary, derived, node, result }
}
describe('multiple addresses on one account', () => {
  it('refreshes and combines UTXOs from every address', async () => {
    const { opened, primary, derived, node, result } = await refreshed()
    expect(result.state).toBe('ready')
    expect(result.cache?.networkId).toBe(NODE_PROFILE.network.networkId)
    expect(result.cache?.amount).toBe('30')
    expect(result.cache?.utxos).toEqual([primary, derived])
    expect(result.cache?.ownedV1Outpoints).toEqual([primary.id, derived.id])
    expect(node.getInfo).toHaveBeenCalledTimes(1)
    expect(node.requested).toEqual([ACCOUNT.address, DERIVED_ADDRESS])
    expect(await opened.repos.cache.get(ACCOUNT.id, NODE_PROFILE.id)).toEqual(
      result.cache,
    )
  })
  it('records owned V1 outpoints across addresses including mempool-spent ones', async () => {
    const { primary, derived, result } = await refreshed({
      spent: [`${'22'.repeat(32)}:0`],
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
    const { opened, primary, derived, node } = await refreshed()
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
    expect(node.getInfo).toHaveBeenCalledTimes(2)
  })
})
