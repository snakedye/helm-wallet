import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type { CachedBalance } from '../../src/lib/storage/db'
import { ACCOUNT, NODE_PROFILE } from '../workflows/fixtures'

export function nodeInfo(
  overrides: Partial<RevisedNodeInfo> = {},
): RevisedNodeInfo {
  return {
    status: 'ok',
    syncing: false,
    tip_hash: 'aa'.repeat(32),
    tip_height: 1n,
    network_name: 'helm-wallet',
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
    ...overrides,
  }
}

export function wireInfo(tip_height: number) {
  return {
    ...nodeInfo(),
    tip_height,
    initial_supply: '1000000',
    cumulative_work: '0',
    locked_supply: '1000000',
    outside_pool: '0',
    historical_available_supply: '0',
  }
}

export function cachedBalance(
  amount: string,
  overrides: Partial<CachedBalance> = {},
): CachedBalance {
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount,
    spendableAmount: amount,
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    fetchedAt: '2026-12-03T12:00:00.000Z',
    stale: false,
    epoch: 0,
    ...overrides,
  }
}
