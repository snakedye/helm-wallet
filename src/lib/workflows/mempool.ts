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

/** The subset of the Helm client used by a bound mempool read. */
export interface BoundMempoolClient {
  getInfo(options?: { signal?: AbortSignal }): Promise<RevisedNodeInfo>
  getMempool(options?: { signal?: AbortSignal }): Promise<MempoolEntry[]>
}

/**
 * Probes fresh `/info` for the profile's accepted binding before reading the
 * node mempool. A matching syncing node may still serve its mempool; mismatched,
 * unbound, unreachable, or malformed responses fail before any mempool read.
 */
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

/** A wallet-relevant transaction that is still waiting in a node mempool. */
export interface MempoolActivityItem {
  kind: 'mempool'
  id: string
  /** When this wallet observed the entry. Mempool entries carry no timestamp. */
  at: string
  accountId: string
  accountName: string
  direction: 'sent' | 'received'
  transactionHash: Hex32
  nodeProfileId: string
  amount: string
  fee: string
  /** Recipient for sent items; the matching account address for received items. */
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
  /** Cached balances provide the known owned V1 outpoints for this scope. */
  caches?: readonly CachedBalance[]
  now: number
}

type OwnedAddress = { address: Hex32; data: Hex32 }

function canonicalWireHex32(value: unknown): Hex32 | undefined {
  return tryWireHex(value, 32, 'value')
}

function canonicalOutpoint(id: OutputId): string | undefined {
  if (typeof id !== 'object' || id === null) {
    return undefined
  }
  if (
    !Number.isInteger(id.index) ||
    id.index < 0 ||
    id.index > 255
  ) {
    return undefined
  }
  const txHash = canonicalWireHex32(id.tx_hash)
  return txHash === undefined ? undefined : `${txHash}:${id.index}`
}

function profileScope(
  profile: NodeProfile,
): { id: string; networkId: Hex32 } | undefined {
  if (profile.network === undefined) {
    return undefined
  }
  let normalized: NodeProfile
  try {
    normalized = normalizeNodeProfile(profile)
  } catch {
    return undefined
  }
  if (normalized.network === undefined) {
    return undefined
  }
  return {
    id: normalized.id,
    networkId: normalized.network.networkId,
  }
}

function isOwnedOutput(
  output: OrdinaryOutput,
  addresses: readonly OwnedAddress[],
): boolean {
  return (
    output.version === 1 &&
    addresses.some(
      (address) =>
        output.commitment === address.address && output.data === address.data,
    )
  )
}

function sumOutputs(outputs: readonly OrdinaryOutput[]): bigint {
  let total = 0n
  for (const output of outputs) {
    total += output.amount
  }
  return total
}

/**
 * Derives activity rows from the node mempool. A transaction is relevant when
 * it pays one of an account's V1 addresses or spends a known owned V1 outpoint
 * recorded by a matching profile cache in the same network. A script public key
 * alone never proves ownership. A transaction that already has a local sent
 * record in the same network is left to that record so the same payment is not
 * listed twice.
 */
export function collectMempoolActivity({
  nodes,
  accounts,
  records,
  caches = [],
  now,
}: CollectMempoolActivityOptions): MempoolActivityItem[] {
  if (accounts.length === 0) {
    return []
  }

  const observedAt = new Date(now).toISOString()
  const sentAccountsByScope = new Map<string, Set<string>>()
  for (const record of records) {
    const networkId = canonicalWireHex32(record.networkId)
    const txHash = canonicalWireHex32(record.transactionHash)
    if (networkId === undefined || txHash === undefined) {
      continue
    }
    const key = `${networkId}|${txHash}`
    let accountIds = sentAccountsByScope.get(key)
    if (accountIds === undefined) {
      accountIds = new Set<string>()
      sentAccountsByScope.set(key, accountIds)
    }
    accountIds.add(record.accountId)
  }

  const ownedOutpointsByScope = new Map<string, Map<string, Set<string>>>()
  for (const cache of caches) {
    const networkId = canonicalWireHex32(cache.networkId)
    if (
      networkId === undefined ||
      typeof cache.nodeProfileId !== 'string' ||
      cache.nodeProfileId.length === 0 ||
      !Array.isArray(cache.ownedV1Outpoints)
    ) {
      continue
    }
    const scopeKey = `${cache.nodeProfileId}|${networkId}`
    let byAccount = ownedOutpointsByScope.get(scopeKey)
    if (byAccount === undefined) {
      byAccount = new Map<string, Set<string>>()
      ownedOutpointsByScope.set(scopeKey, byAccount)
    }
    let outpoints = byAccount.get(cache.accountId)
    if (outpoints === undefined) {
      outpoints = new Set<string>()
      byAccount.set(cache.accountId, outpoints)
    }
    for (const outpoint of cache.ownedV1Outpoints) {
      const key = canonicalOutpoint(outpoint)
      if (key !== undefined) {
        outpoints.add(key)
      }
    }
  }

  const accountEntries = accounts.map((account) => ({
    account,
    addresses: accountAddresses(account),
  }))

  const items: MempoolActivityItem[] = []
  for (const { profile, entries } of nodes) {
    const scope = profileScope(profile)
    if (scope === undefined) {
      continue
    }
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
      ) {
        continue
      }
      let transactionHash: Hex32
      try {
        transactionHash = toHex(computeTransactionHash(entry.transaction))
      } catch {
        continue
      }
      const inputOutpoints = new Set<string>()
      for (const input of entry.transaction.inputs) {
        const key = canonicalOutpoint(input.output_id)
        if (key !== undefined) {
          inputOutpoints.add(key)
        }
      }
      const localSentAccounts = sentAccountsByScope.get(
        `${scope.networkId}|${transactionHash}`,
      )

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
          if (localSentAccounts?.has(account.id)) {
            continue
          }
          const externalOutputs = entry.transaction.outputs.filter(
            (output) => !isOwnedOutput(output, addresses),
          )
          if (externalOutputs.length === 0) {
            // A pure self-transfer is visible through the local record, when
            // one exists; an unknown self-transfer has no meaningful amount.
            continue
          }
          const destination = externalOutputs[0]!
          items.push({
            kind: 'mempool',
            id: `mempool|${scope.id}|${transactionHash}|${account.id}|sent`,
            at: observedAt,
            accountId: account.id,
            accountName: account.name,
            direction: 'sent',
            transactionHash,
            nodeProfileId: scope.id,
            amount: sumOutputs(externalOutputs).toString(),
            fee: entry.fee.toString(),
            address: destination.commitment,
            ...(destination.data === ZERO_ADDRESS_DATA
              ? {}
              : { recipientData: destination.data }),
          })
          continue
        }

        if (ownedOutputs.length === 0) {
          continue
        }
        const destination = ownedOutputs[0]!
        const ownedAddress = addresses.find(
          (address) =>
            address.address === destination.commitment &&
            address.data === destination.data,
        )
        items.push({
          kind: 'mempool',
          id: `mempool|${scope.id}|${transactionHash}|${account.id}|received`,
          at: observedAt,
          accountId: account.id,
          accountName: account.name,
          direction: 'received',
          transactionHash,
          nodeProfileId: scope.id,
          amount: sumOutputs(ownedOutputs).toString(),
          fee: entry.fee.toString(),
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
