import { ZERO_ADDRESS_DATA } from '../helm/address'
import { toHex } from '../helm/hex'
import { computeTransactionHash } from '../helm/transaction'
import type {
  Hex32,
  MempoolEntry,
  NodeProfile,
  OrdinaryOutput,
} from '../helm/types'
import {
  accountAddresses,
  type AccountRecord,
  type ActivityRecord,
} from '../storage/db'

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
  now: number
}

type OwnedAddress = { address: Hex32; data: Hex32 }

function isOwnedOutput(
  output: OrdinaryOutput,
  addresses: readonly OwnedAddress[],
): boolean {
  return addresses.some(
    (address) =>
      output.commitment === address.address && output.data === address.data,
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
 * Derives activity rows from the node mempool. Only transactions that spend
 * from an account key or pay one of its addresses are returned. A transaction
 * that already has a local sent record is left to that record so the same
 * payment is not listed twice.
 */
export function collectMempoolActivity({
  nodes,
  accounts,
  records,
  now,
}: CollectMempoolActivityOptions): MempoolActivityItem[] {
  if (accounts.length === 0) {
    return []
  }

  const observedAt = new Date(now).toISOString()
  const recordsByTx = new Map<string, ActivityRecord>()
  for (const record of records) {
    recordsByTx.set(
      `${record.nodeProfileId}|${record.transactionHash.toLowerCase()}`,
      record,
    )
  }

  const entriesByAccount = new Map<
    string,
    { account: AccountRecord; addresses: OwnedAddress[] }
  >(
    accounts.map((account) => [
      account.id,
      { account, addresses: accountAddresses(account) },
    ]),
  )

  const items: MempoolActivityItem[] = []
  for (const { profile, entries } of nodes) {
    for (const entry of entries) {
      let transactionHash: Hex32
      try {
        transactionHash = toHex(computeTransactionHash(entry.transaction))
      } catch {
        continue
      }
      const localRecord = recordsByTx.get(
        `${profile.id}|${transactionHash.toLowerCase()}`,
      )

      for (const { account, addresses } of entriesByAccount.values()) {
        const ownsInput = entry.transaction.inputs.some(
          (input) => input.public_key === account.publicKeyHex,
        )
        const ownedOutputs = entry.transaction.outputs.filter((output) =>
          isOwnedOutput(output, addresses),
        )

        if (ownsInput) {
          // The locally persisted record for this payment is already listed.
          if (localRecord?.accountId === account.id) {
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
            id: `mempool|${profile.id}|${transactionHash}|${account.id}|sent`,
            at: observedAt,
            accountId: account.id,
            accountName: account.name,
            direction: 'sent',
            transactionHash,
            nodeProfileId: profile.id,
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
          id: `mempool|${profile.id}|${transactionHash}|${account.id}|received`,
          at: observedAt,
          accountId: account.id,
          accountName: account.name,
          direction: 'received',
          transactionHash,
          nodeProfileId: profile.id,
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
