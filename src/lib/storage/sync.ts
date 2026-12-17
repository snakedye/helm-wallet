import { isRecord } from '../isRecord'
export const VAULT_SYNC_CHANNEL = 'helm-wallet-vault-sync'
export type VaultLockReason = 'manual' | 'timeout' | 'remote' | 'delete'
export type VaultSyncMessage =
  | { type: 'activity'; at: number }
  | { type: 'balance'; at: number; accountId: string; nodeProfileId: string }
  | { type: 'recipients'; at: number }
  | { type: 'lock'; at: number; reason: VaultLockReason }
  | { type: 'accounts'; at: number }
  | { type: 'deleted'; at: number }
  | { type: 'sync'; at: number }
export type VaultSyncListener = (message: VaultSyncMessage) => void
export interface VaultSyncBus {
  post(message: VaultSyncMessage): void
  subscribe(listener: VaultSyncListener): () => void
  close(): void
}
type InMemoryListener = (message: VaultSyncMessage) => void
const inMemoryChannels = new Map<string, Set<InMemoryListener>>()
const isLockReason = (value: unknown): value is VaultLockReason =>
  value === 'manual' ||
  value === 'timeout' ||
  value === 'remote' ||
  value === 'delete'
export function isVaultSyncMessage(value: unknown): value is VaultSyncMessage {
  if (
    !isRecord(value) ||
    typeof value.type !== 'string' ||
    typeof value.at !== 'number' ||
    !Number.isFinite(value.at)
  )
    return false
  switch (value.type) {
    case 'activity':
    case 'recipients':
    case 'accounts':
    case 'deleted':
    case 'sync':
      return true
    case 'balance':
      return (
        typeof value.accountId === 'string' &&
        value.accountId.length > 0 &&
        typeof value.nodeProfileId === 'string' &&
        value.nodeProfileId.length > 0
      )
    case 'lock':
      return isLockReason(value.reason)
    default:
      return false
  }
}
abstract class SyncBusBase implements VaultSyncBus {
  protected readonly listeners = new Set<VaultSyncListener>()
  protected closed = false
  abstract post(message: VaultSyncMessage): void
  subscribe(listener: VaultSyncListener): () => void {
    if (this.closed) return () => undefined
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  protected emit(message: VaultSyncMessage): void {
    if (!this.closed)
      for (const listener of [...this.listeners]) listener(message)
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    this.listeners.clear()
    this.onClose()
  }
  protected onClose(): void {}
}
class BroadcastSyncBus extends SyncBusBase {
  private readonly channel: BroadcastChannel
  constructor(name: string) {
    super()
    this.channel = new BroadcastChannel(name)
    this.channel.onmessage = (event: MessageEvent<unknown>) => {
      if (isVaultSyncMessage(event.data)) this.emit(event.data)
    }
  }
  post(message: VaultSyncMessage): void {
    if (!this.closed) this.channel.postMessage(message)
  }
  protected override onClose(): void {
    this.channel.onmessage = null
    this.channel.close()
  }
}
class InMemorySyncBus extends SyncBusBase {
  private readonly name: string
  private readonly receive: InMemoryListener = (message) => this.emit(message)
  constructor(name: string) {
    super()
    this.name = name
    const channel = inMemoryChannels.get(name) ?? new Set<InMemoryListener>()
    channel.add(this.receive)
    inMemoryChannels.set(name, channel)
  }
  post(message: VaultSyncMessage): void {
    if (this.closed || !isVaultSyncMessage(message)) return
    const channel = inMemoryChannels.get(this.name)
    if (!channel) return
    for (const listener of [...channel])
      if (listener !== this.receive) listener(message)
  }
  protected override onClose(): void {
    const channel = inMemoryChannels.get(this.name)
    channel?.delete(this.receive)
    if (channel?.size === 0) inMemoryChannels.delete(this.name)
  }
}
/** BroadcastChannel when available; in-memory fallback shares messages by channel name. */
export const createVaultSync = (
  name: string = VAULT_SYNC_CHANNEL,
): VaultSyncBus =>
  typeof globalThis.BroadcastChannel === 'function'
    ? new BroadcastSyncBus(name)
    : new InMemorySyncBus(name)
export const createInMemoryVaultSync = (
  name: string = VAULT_SYNC_CHANNEL,
): VaultSyncBus => new InMemorySyncBus(name)
