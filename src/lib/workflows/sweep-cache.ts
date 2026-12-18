import type {
  Hex32,
  NetworkBinding,
  OutputEntry,
  OutputId,
} from '../helm/types'
/**
 * Short-lived in-memory sweep breakdown for one send draft: never persisted,
 * never shared across drafts, and never used by pre-broadcast verification.
 * Stores the whole breakdown, including Mempool-spent and Unsupported components.
 */
export interface SweepCacheOptions {
  ttlMs: number
  now?: () => number
}
export interface SweepCacheScope {
  profileId?: string
  nodeIdentity?: string
  baseUrl?: string
  network?: NetworkBinding
  networkId?: Hex32
  genesisHash?: Hex32
}
export interface SweepBreakdown {
  balance: bigint
  spendable: bigint
  mempoolSpent: bigint
  unsupported: bigint
  spendableUtxos: OutputEntry[]
  ownedV1Outpoints: OutputId[]
}
export interface SweepResult {
  breakdown: SweepBreakdown
  fetchedAt: number
}
function scopePrefix(identity: string | SweepCacheScope): string {
  if (typeof identity === 'string') return identity
  const parts: string[] = []
  if (identity.profileId !== undefined)
    parts.push(`profile:${identity.profileId}`)
  if (identity.nodeIdentity !== undefined)
    parts.push(`node:${identity.nodeIdentity}`)
  if (identity.baseUrl !== undefined) parts.push(`baseUrl:${identity.baseUrl}`)
  if (identity.network !== undefined) {
    parts.push(
      `network:${identity.network.networkId}:${identity.network.genesisHash}`,
    )
  }
  if (identity.networkId !== undefined || identity.genesisHash !== undefined) {
    parts.push(
      `network:${identity.networkId ?? ''}:${identity.genesisHash ?? ''}`,
    )
  }
  return parts.join('|')
}
export class UtxoSweepCache {
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly entries = new Map<string, SweepResult>()
  constructor(options: SweepCacheOptions) {
    this.ttlMs = options.ttlMs
    this.now = options.now ?? Date.now
  }
  /** Stable key over addresses, profile/node identity, and accepted network binding. */
  static keyFor(
    addresses: readonly { address: Hex32; data: Hex32 }[],
    identity: string | SweepCacheScope,
    network?: NetworkBinding,
  ): string {
    const binding =
      network === undefined
        ? ''
        : `|network:${network.networkId}:${network.genesisHash}`
    const set = addresses
      .map((address) => `${address.address}:${address.data}`)
      .join(',')
    return `${scopePrefix(identity)}${binding}|${set}`
  }
  read(key: string): SweepBreakdown | null {
    const entry = this.entries.get(key)
    if (entry === undefined) return null
    if (this.now() - entry.fetchedAt >= this.ttlMs) {
      this.entries.delete(key)
      return null
    }
    return entry.breakdown
  }
  write(key: string, breakdown: SweepBreakdown): void {
    this.entries.set(key, {
      breakdown: {
        ...breakdown,
        spendableUtxos: [...breakdown.spendableUtxos],
        ownedV1Outpoints: [...(breakdown.ownedV1Outpoints ?? [])],
      },
      fetchedAt: this.now(),
    })
  }
  clear(): void {
    this.entries.clear()
  }
}
/** Default shared sweep lifetime: seconds, not minutes. */
export const DEFAULT_SWEEP_TTL_MS = 10_000
