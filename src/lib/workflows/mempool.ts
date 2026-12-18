import { ZERO_ADDRESS_DATA } from '../helm/address'
import { HelmAbortError } from '../helm/errors'
import { MAX_U64, toHex, tryWireHex } from '../helm/hex'
import { normalizeNodeProfile } from '../helm/profile'
import type { RevisedNodeInfo } from '../helm/schemas'
import { computeTransactionHash } from '../helm/transaction'
import type {
  BoundNodeProfile,
  Hex32,
  MempoolEntry,
  NodeProfile,
  OrdinaryOutput,
  OutputId,
} from '../helm/types'
import {
  accountAddresses,
  type AccountRecord,
  type ActivityRecord,
  type CachedBalance,
} from '../storage/db'
import { readBoundNodeInfo } from './wallet'
export interface BoundMempoolClient {
  getInfo(options?: { signal?: AbortSignal }): Promise<RevisedNodeInfo>
  getMempool(options?: { signal?: AbortSignal }): Promise<MempoolEntry[]>
}
/** Probes fresh `/info` binding before reading; mismatches fail before any mempool read. */
export async function readBoundMempool(
  client: BoundMempoolClient,
  profile: BoundNodeProfile,
  options: { signal?: AbortSignal } = {},
): Promise<MempoolEntry[]> {
  await readBoundNodeInfo(client, profile, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    allowSyncing: true,
  })
  if (options.signal?.aborted === true) {
    throw new HelmAbortError('The Helm node request was aborted')
  }
  return client.getMempool(
    options.signal === undefined ? {} : { signal: options.signal },
  )
}
export interface MempoolActivityItem {
  kind: 'mempool'
  id: string
  /** Observation time; mempool entries carry no timestamp. */
  at: string
  accountId: string
  accountName: string
  direction: 'sent' | 'received'
  transactionHash: Hex32
  nodeProfileId: string
  amount: string
  fee: string
  /** Recipient for sent items; matching account address for received items. */
  address: Hex32
  recipientData?: Hex32
}
export interface MempoolNodeEntries {
  profile: NodeProfile
  entries: readonly MempoolEntry[]
}
export interface CollectMempoolActivityOptions {
  nodes: readonly MempoolNodeEntries[]
  accounts: readonly AccountRecord[]
  records: readonly ActivityRecord[]
  /** Cached balances provide known owned V1 outpoints for this scope. */
  caches?: readonly CachedBalance[]
  now: number
}
type OwnedAddress = { address: Hex32; data: Hex32 }
function lookup<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key)
  if (value === undefined) {
    value = create()
    map.set(key, value)
  }
  return value
}
function canonicalOutpoint(id: OutputId): string | undefined {
  if (typeof id !== 'object' || id === null) return undefined
  if (!Number.isInteger(id.index) || id.index < 0 || id.index > 255)
    return undefined
  const txHash = tryWireHex(id.tx_hash, 32, 'value')
  return txHash === undefined ? undefined : `${txHash}:${id.index}`
}
function profileScope(
  profile: NodeProfile,
): { id: string; networkId: Hex32 } | undefined {
  if (profile.network === undefined) return undefined
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch {
    return undefined
  }
  if (normalized.network === undefined) return undefined
  return { id: normalized.id, networkId: normalized.network.networkId }
}
const isOwnedOutput = (
  output: OrdinaryOutput,
  addresses: readonly OwnedAddress[],
): boolean =>
  output.version === 1 &&
  addresses.some(
    (address) =>
      output.commitment === address.address && output.data === address.data,
  )
function sumOutputs(outputs: readonly OrdinaryOutput[]): bigint {
  let total = 0n
  for (const output of outputs) total += output.amount
  return total
}
/** Derives mempool rows from own V1 outputs or known owned outpoints; public keys never prove ownership. */
export function collectMempoolActivity({
  nodes,
  accounts,
  records,
  caches = [],
  now,
}: CollectMempoolActivityOptions): MempoolActivityItem[] {
  if (accounts.length === 0) return []
  const observedAt = new Date(now).toISOString()
  const sentAccountsByScope = new Map<string, Set<string>>()
  for (const record of records) {
    const networkId = tryWireHex(record.networkId, 32, 'value')
    const txHash = tryWireHex(record.transactionHash, 32, 'value')
    if (networkId === undefined || txHash === undefined) continue
    lookup(sentAccountsByScope, `${networkId}|${txHash}`, () => new Set()).add(
      record.accountId,
    )
  }
  const ownedOutpointsByScope = new Map<string, Map<string, Set<string>>>()
  for (const cache of caches) {
    const networkId = tryWireHex(cache.networkId, 32, 'value')
    if (
      networkId === undefined ||
      typeof cache.nodeProfileId !== 'string' ||
      cache.nodeProfileId.length === 0 ||
      !Array.isArray(cache.ownedV1Outpoints)
    )
      continue
    const byAccount = lookup(
      ownedOutpointsByScope,
      `${cache.nodeProfileId}|${networkId}`,
      () => new Map<string, Set<string>>(),
    )
    const outpoints = lookup(
      byAccount,
      cache.accountId,
      () => new Set<string>(),
    )
    for (const outpoint of cache.ownedV1Outpoints) {
      const key = canonicalOutpoint(outpoint)
      if (key !== undefined) outpoints.add(key)
    }
  }
  const accountEntries = accounts.map((account) => ({
    account,
    addresses: accountAddresses(account),
  }))
  const items: MempoolActivityItem[] = []
  for (const { profile, entries } of nodes) {
    const scope = profileScope(profile)
    if (scope === undefined) continue
    const outpointsByAccount = ownedOutpointsByScope.get(
      `${scope.id}|${scope.networkId}`,
    )
    for (const entry of entries) {
      if (
        typeof entry !== 'object' ||
        entry === null ||
        typeof entry.fee !== 'bigint' ||
        entry.fee < 0n ||
        entry.fee > MAX_U64
      )
        continue
      let transactionHash: Hex32
      try {
        transactionHash = toHex(computeTransactionHash(entry.transaction))
      } catch {
        continue
      }
      const inputOutpoints = new Set<string>()
      for (const input of entry.transaction.inputs) {
        const key = canonicalOutpoint(input.output_id)
        if (key !== undefined) inputOutpoints.add(key)
      }
      const localSentAccounts = sentAccountsByScope.get(
        `${scope.networkId}|${transactionHash}`,
      )
      const baseItem = (
        account: AccountRecord,
        direction: 'sent' | 'received',
        amount: bigint,
      ) => ({
        kind: 'mempool' as const,
        at: observedAt,
        accountId: account.id,
        accountName: account.name,
        direction,
        transactionHash,
        nodeProfileId: scope.id,
        id: `mempool|${scope.id}|${transactionHash}|${account.id}|${direction}`,
        amount: amount.toString(),
        fee: entry.fee.toString(),
      })
      for (const { account, addresses } of accountEntries) {
        const ownedOutputs = entry.transaction.outputs.filter((output) =>
          isOwnedOutput(output, addresses),
        )
        const ownedOutpoints = outpointsByAccount?.get(account.id)
        const ownsOutpoint =
          ownedOutpoints !== undefined &&
          [...inputOutpoints].some((outpoint) => ownedOutpoints.has(outpoint))
        if (ownsOutpoint) {
          // The locally persisted record for this payment is already listed.
          if (localSentAccounts?.has(account.id)) continue
          const externalOutputs = entry.transaction.outputs.filter(
            (output) => !isOwnedOutput(output, addresses),
          )
          if (externalOutputs.length === 0) continue
          const destination = externalOutputs[0]!
          items.push({
            ...baseItem(account, 'sent', sumOutputs(externalOutputs)),
            address: destination.commitment,
            ...(destination.data === ZERO_ADDRESS_DATA
              ? {}
              : { recipientData: destination.data }),
          })
          continue
        }
        if (ownedOutputs.length === 0) continue
        const destination = ownedOutputs[0]!
        const ownedAddress = addresses.find(
          (address) =>
            address.address === destination.commitment &&
            address.data === destination.data,
        )
        items.push({
          ...baseItem(account, 'received', sumOutputs(ownedOutputs)),
          address: ownedAddress?.address ?? destination.commitment,
        })
      }
    }
  }
  return items.sort(
    (left, right) =>
      left.at.localeCompare(right.at) || left.id.localeCompare(right.id),
  )
}
