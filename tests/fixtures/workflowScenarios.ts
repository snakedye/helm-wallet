import { vi } from 'vitest'

import { cachedBalance, nodeInfo } from './wallet'
import { ZERO_32, ACCOUNT, NODE_PROFILE, makeUtxo } from '../workflows/fixtures'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import type {
  BoundNodeProfile,
  FeeEstimate,
  MempoolEntry,
  NodeProfile,
  OrdinaryOutput,
  OrdinaryTransaction,
  OutputEntry,
  OutputId,
  TransactionStatus,
  UtxoPage,
  WalletOutputEntry,
} from '../../src/lib/helm/types'
import type {
  AccountRecord,
  ActivityRecord,
  ActivityRepository,
  CachedBalance,
  SettingsRepository,
} from '../../src/lib/storage/db'
import type { MempoolNodeEntries } from '../../src/lib/workflows/mempool'
import {
  incomingKey,
  type IncomingObservation,
} from '../../src/features/activity/useWalletActivity'
import { ActivityPoller } from '../../src/lib/workflows/activity'
import type { FeeClient } from '../../src/lib/workflows/fees'
import type {
  SweepBreakdown,
  SweepCacheScope,
} from '../../src/lib/workflows/sweep-cache'

export const EXTERNAL = 'cc'.repeat(32)
export const OTHER_NETWORK_ID = EXTERNAL
export const MEMPOOL_NOW = Date.parse('2026-12-08T12:00:00.000Z')
export const INCOMING_NOW = Date.parse('2026-12-03T12:00:00.000Z')
export const INCOMING_TX_HASH = '55'.repeat(32)
export const OTHER_TX_HASH = '66'.repeat(32)

export function reboundProfile(
  profile: BoundNodeProfile = NODE_PROFILE,
  networkId = OTHER_NETWORK_ID,
  overrides: Partial<BoundNodeProfile> = {},
): BoundNodeProfile {
  return {
    ...profile,
    ...overrides,
    network: { networkId, genesisHash: profile.network.genesisHash },
  }
}

export const LATER_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  id: 'node-2',
  name: 'Other node',
}
export const OTHER_NETWORK_PROFILE: BoundNodeProfile = {
  ...reboundProfile(),
  id: 'node-other-network',
  name: 'Same genesis other network',
}
export const INCOMING_OTHER_PROFILE: BoundNodeProfile = {
  ...reboundProfile(),
  id: 'node-other',
  name: 'Same genesis other network',
}
export const SECOND_PROFILE: BoundNodeProfile = {
  ...NODE_PROFILE,
  id: 'node-2',
  name: 'Second profile',
}
export const UNBOUND_PROFILE: NodeProfile = {
  ...NODE_PROFILE,
  id: 'node-unbound',
  network: undefined,
}
export const REBOUND_PROFILE: BoundNodeProfile = reboundProfile()

export function activityRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id: 'activity-1',
    planFingerprint: 'dd'.repeat(32),
    transactionHash: 'ee'.repeat(32),
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: EXTERNAL,
    amount: '10',
    fee: '0',
    status: 'submitted',
    confirmations: '0',
    createdAt: '2026-12-08T11:00:00.000Z',
    updatedAt: '2026-12-08T11:00:00.000Z',
    ...overrides,
  }
}

export function ordinaryOutput(
  amount: bigint,
  commitment = EXTERNAL,
  data = ZERO_32,
  version = 1,
): OrdinaryOutput {
  return { version, amount, data, commitment }
}

export function ordinaryTransaction(
  inputs: OrdinaryTransaction['inputs'],
  outputs: OrdinaryOutput[],
): OrdinaryTransaction {
  return { inputs, outputs }
}

export function txInput(
  publicKey: string,
  outputId: OutputId = { tx_hash: '11'.repeat(32), index: 0 },
): OrdinaryTransaction['inputs'][number] {
  return {
    output_id: outputId,
    public_key: publicKey,
    witness: '',
    signature: '22'.repeat(64),
  }
}

export function mempoolEntry(
  overrides: Partial<MempoolEntry> = {},
): MempoolEntry {
  return {
    transaction: ordinaryTransaction(
      [],
      [ordinaryOutput(10n, ACCOUNT.address)],
    ),
    fee: 0n,
    ...overrides,
  }
}

export function sentEntry(
  outputs: OrdinaryOutput[],
  options: { fee?: bigint; outpoint?: OutputId } = {},
): MempoolEntry {
  const outpoint = options.outpoint ?? { tx_hash: '11'.repeat(32), index: 0 }
  return mempoolEntry({
    transaction: ordinaryTransaction(
      [txInput(ACCOUNT.publicKeyHex, outpoint)],
      outputs,
    ),
    fee: options.fee ?? 0n,
  })
}

export function sentMempoolEntry(
  publicKey: string,
  outputs: OrdinaryOutput[],
  fee = 0n,
): MempoolEntry {
  return mempoolEntry({
    transaction: ordinaryTransaction([txInput(publicKey)], outputs),
    fee,
  })
}

export function derivedAccount(
  data: string,
  address: string,
  index = 2,
): AccountRecord {
  return {
    ...ACCOUNT,
    additionalAddresses: [
      {
        id: 'address-2',
        data,
        address,
        index,
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ],
  }
}

export function nodesOf(
  entries: MempoolEntry[],
  profile: NodeProfile = NODE_PROFILE,
): MempoolNodeEntries[] {
  return [{ profile, entries }]
}

export function mempoolCache(
  outpoints: OutputId[] = [],
  overrides: Partial<CachedBalance> = {},
): CachedBalance {
  return {
    accountId: ACCOUNT.id,
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    amount: '0',
    spendableAmount: '0',
    mempoolSpentAmount: '0',
    unsupportedAmount: '0',
    componentsKnown: true,
    utxos: [],
    ownedV1Outpoints: outpoints,
    fetchedAt: new Date(MEMPOOL_NOW).toISOString(),
    stale: false,
    epoch: 0,
    ...overrides,
  }
}

export function observation(
  overrides: Partial<IncomingObservation> = {},
): IncomingObservation {
  return {
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    accountId: ACCOUNT.id,
    accountAddress: ACCOUNT.address,
    txHash: INCOMING_TX_HASH,
    outputIndex: 0,
    amount: '10',
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

export function withObservationKey(
  value: IncomingObservation,
  key?: string,
): [string, IncomingObservation] {
  return [
    key ??
      incomingKey(
        value.networkId,
        value.accountId,
        value.txHash,
        value.outputIndex,
      ),
    value,
  ]
}

export function incomingRecord(
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return activityRecord({
    planFingerprint: 'aa'.repeat(32),
    transactionHash: INCOMING_TX_HASH,
    recipient: 'dd'.repeat(32),
    amount: '1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  })
}

export function scopedIncomingCache(
  txByte = '55',
  overrides: Partial<CachedBalance> = {},
  index = 0,
): CachedBalance {
  const utxo = makeUtxo(10n, ACCOUNT.address, txByte, index)
  return cachedBalance('10', {
    utxos: [utxo],
    ownedV1Outpoints: [utxo.id],
    fetchedAt: new Date(INCOMING_NOW).toISOString(),
    ...overrides,
  })
}

export function settingsWith(values: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...values }
  const put = vi.fn(async (key: string, value: unknown) => {
    store[key] = value
  })
  return {
    put,
    settings: {
      get: vi.fn(async (key: string) => store[key]),
      put,
      update: vi.fn(),
      clear: vi.fn(),
    } as unknown as SettingsRepository,
  }
}

export function utxoPage(entries: WalletOutputEntry[]): UtxoPage {
  return { items: entries, next_cursor: null }
}

export function feeEstimate(overrides: Partial<FeeEstimate> = {}): FeeEstimate {
  return {
    mempool_size: 1,
    mempool_vsize: 200n,
    min_fee_rate: 0,
    median_fee_rate: 1,
    max_fee_rate: 2,
    suggested_fee_rate: 1,
    suggested_fee: null,
    ...overrides,
  }
}

export function walletEntry(
  amount: bigint,
  index = 0,
  overrides: Partial<WalletOutputEntry['output']> & { spent?: boolean } = {},
): WalletOutputEntry {
  return {
    id: { tx_hash: '11'.repeat(32), index },
    output: {
      version: overrides.version ?? 1,
      amount,
      data: overrides.data ?? ZERO_32,
      commitment: overrides.commitment ?? ACCOUNT.address,
    },
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}

export function feeClient(
  entries: WalletOutputEntry[],
  estimates: FeeEstimate[],
  info: RevisedNodeInfo,
) {
  return {
    getInfo: vi.fn(async () => info),
    getAddressUtxos: vi.fn(async () => utxoPage(entries)),
    getFeeEstimate: vi.fn(async (_txVsize?: bigint) => {
      void _txVsize
      const next = estimates.shift()
      if (next === undefined) throw new Error('unexpected fee request')
      return next
    }),
  } satisfies FeeClient & {
    getInfo: ReturnType<typeof vi.fn>
    getAddressUtxos: ReturnType<typeof vi.fn>
    getFeeEstimate: ReturnType<typeof vi.fn>
  }
}

export function sweepEntry(
  index: number,
  commitment: string,
  data = ZERO_32,
): OutputEntry {
  return {
    id: { tx_hash: '11'.repeat(32), index },
    output: { version: 1, amount: 1_000n + BigInt(index), data, commitment },
  }
}

export function listedOutput(value: OutputEntry): WalletOutputEntry {
  return { ...value, spent_in_mempool: false, pending: false }
}

export const SWEEP_ADDRESSES = [
  { address: 'aa'.repeat(32), data: ZERO_32 },
  { address: 'bb'.repeat(32), data: '01'.repeat(32) },
]
export const SWEEP_NETWORK_A = { ...NODE_PROFILE.network }
export const SWEEP_NETWORK_B = {
  ...NODE_PROFILE.network,
  networkId: 'ff'.repeat(32),
}
export const SWEEP_NODE_SCOPE: SweepCacheScope = {
  profileId: NODE_PROFILE.id,
  baseUrl: NODE_PROFILE.baseUrl,
  network: SWEEP_NETWORK_A,
}

export function sweepBreakdown(utxos: OutputEntry[]): SweepBreakdown {
  return {
    balance: 100n,
    spendable: 100n,
    mempoolSpent: 0n,
    unsupported: 0n,
    spendableUtxos: utxos,
    ownedV1Outpoints: utxos.map((utxo) => utxo.id),
  }
}

export function sweepWalletEntry(
  address: { address: string; data: string },
  index: number,
  txByte: string,
  amount: bigint,
  overrides: { version?: number; spent?: boolean } = {},
): WalletOutputEntry {
  return {
    id: { tx_hash: txByte.repeat(32), index },
    output: {
      version: overrides.version ?? 1,
      amount,
      data: address.data,
      commitment: address.address,
    },
    spent_in_mempool: overrides.spent ?? false,
    pending: false,
  }
}

export function sweepUtxoClient(utxos: (address: string) => OutputEntry[]) {
  return {
    getAddressUtxos: vi.fn(async (address: string) =>
      utxoPage(utxos(address).map(listedOutput)),
    ),
  }
}

export const POLLER_START = Date.parse('2026-12-10T12:00:00.000Z')
export const POLLER_HASH = '22'.repeat(32)
export const POLLER_INFO: RevisedNodeInfo = nodeInfo()
const pollerMinutesAgo = (minutes: number) =>
  new Date(POLLER_START - minutes * 60_000).toISOString()

export function pollerRecord(
  id: string,
  status: ActivityRecord['status'],
  updatedMinutesAgo: number,
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  return {
    id,
    planFingerprint: '11'.repeat(32),
    transactionHash: POLLER_HASH,
    accountId: 'account-1',
    nodeProfileId: NODE_PROFILE.id,
    networkId: NODE_PROFILE.network.networkId,
    recipient: '33'.repeat(32),
    amount: '1000',
    fee: '0',
    status,
    confirmations: status === 'confirmed' ? '1' : '0',
    createdAt: pollerMinutesAgo(updatedMinutesAgo + 1),
    updatedAt: pollerMinutesAgo(updatedMinutesAgo),
    ...overrides,
  }
}

/** Minimal in-memory repository; only what the poller touches. */
export function makeActivityRepository(
  records: ActivityRecord[],
): ActivityRepository {
  const store = new Map(records.map((record) => [record.id, record]))
  return {
    async list() {
      return [...store.values()]
    },
    async get(id: string) {
      return store.get(id)
    },
    async compareAndPutWithBalanceInvalidation(
      expected: ActivityRecord,
      next: ActivityRecord,
    ) {
      if (store.get(expected.id) !== expected) return false
      store.set(next.id, next)
      return true
    },
  } as unknown as ActivityRepository
}

export function confirmedTxStatus(): TransactionStatus {
  return {
    tx_hash: POLLER_HASH,
    status: 'confirmed',
    confirmations: 1n,
    block_hash: '44'.repeat(32),
    height: 1,
    fee: 0n,
    vsize: 250n,
  }
}

export function countingPollerClient() {
  const hashes: string[] = []
  return {
    hashes,
    client: {
      getInfo: async () => POLLER_INFO,
      getTransactionStatus: async (hash: string) => {
        hashes.push(hash)
        return confirmedTxStatus()
      },
    },
  }
}

const defaultVisibility = {
  isVisible: () => true,
  subscribe: () => () => undefined,
}

export function createActivityPoller(
  records: ActivityRecord[],
  options: Partial<ConstructorParameters<typeof ActivityPoller>[0]> = {},
): ActivityPoller {
  return new ActivityPoller({
    activity: makeActivityRepository(records),
    client: countingPollerClient().client,
    now: () => POLLER_START,
    visibility: defaultVisibility,
    profiles: [NODE_PROFILE],
    ...options,
  })
}
