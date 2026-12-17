import { CodedError } from '../CodedError'
import { readAccountAddress } from '../accountAddress'
import { isRecord } from '../isRecord'
import { secureId } from '../secureId'
import {
  ZERO_ADDRESS_DATA,
  deriveAddressData,
  deriveAddressDataFromSeed,
  deriveAddressSeed,
  importAccountSecret,
} from '../helm/address'
import { toBytes, toHex } from '../helm/hex'
import { signPayment } from '../helm/transaction'
import type { Hex32, SignedTransaction, TransactionPlan } from '../helm/types'
import {
  StorageError,
  clearVaultData,
  createRepositories,
  openWalletDatabase,
  type AccountAddressRecord,
  type AccountRecord,
  type Migration,
  type WalletRepositories,
} from '../storage/db'
import { createVaultSync, type VaultSyncBus } from '../storage/sync'
import {
  VaultError,
  createVault as encryptNewVault,
  decryptVault,
  encryptVaultWithKey,
  envelopeIdentity,
  unlockVault,
  parseVault,
  serializeVault,
} from './crypto'
import { LockController, type LockReason } from './lock'
import { newAccountAddressRecord } from './accounts'
import type {
  VaultAccountAddressRecord,
  VaultAccountSecretRecord,
  VaultPlaintext,
  VaultEnvelope,
} from './types'
export const DELETE_CONFIRMATION = 'DELETE'
export const RESET_CONFIRMATION = 'RESET'
export type VaultServiceErrorCode =
  | 'NO_VAULT'
  | 'VAULT_EXISTS'
  | 'VAULT_LOCKED'
  | 'CONFIRMATION_MISMATCH'
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_EXISTS'
  | 'ACCOUNT_MISMATCH'
  | 'INVALID_ACCOUNT'
  | 'INVALID_NAME'
  | 'STORAGE_CONFLICT'
  | 'SIGNER_USED'
  | 'SIGNER_LOCKED'
export class VaultServiceError extends CodedError<VaultServiceErrorCode> {
  override name = 'VaultServiceError'
}
export interface VaultStatus {
  exists: boolean
  locked: boolean
  accountCount: number
}
export interface CreateVaultInput {
  password: string
  account: VaultAccountSecretRecord
}
export interface RestoreBackupInput {
  serialized: string
  password: string
}
export interface BackupExport {
  serialized: string
  revision: Hex32
}
export interface ImportRawSecretInput {
  password: string
  name: string
  secretKeyHex: string
  id?: string
  createdAt?: string
}
export interface DeleteVaultInput {
  password: string
  confirmation: string
}
export interface ResetVaultInput {
  confirmation: string
}
export interface VaultServiceOptions {
  databaseName?: string
  db?: IDBDatabase
  dbVersion?: number
  migrations?: readonly Migration[]
  sync?: VaultSyncBus
  now?: () => number
  createId?: () => string
  onLock?: (reason: LockReason, remote: boolean) => void
  onDelete?: () => void
  onAccountsChanged?: () => void
}
const HEX_32 = /^[0-9a-f]{64}$/
const isHex32 = (value: unknown): value is string =>
  typeof value === 'string' && HEX_32.test(value)
function fail(message: string, code: VaultServiceErrorCode): never {
  throw new VaultServiceError(message, code)
}
function invalidAccount(message = 'Invalid account record.'): never {
  fail(message, 'INVALID_ACCOUNT')
}
function mismatch(message: string): never {
  fail(message, 'ACCOUNT_MISMATCH')
}
function accountExists(message: string): never {
  fail(message, 'ACCOUNT_EXISTS')
}
function attempt<T>(fn: () => T, onError: () => never): T {
  try {
    return fn()
  } catch {
    return onError()
  }
}
const orInvalid = <T>(fn: () => T): T => attempt(fn, () => invalidAccount())
const orInvalidAddress = <T>(fn: () => T): T =>
  attempt(fn, () => fail('Invalid address index.', 'INVALID_ACCOUNT'))
// Backup revision is SHA-256 of the serialized envelope. Memoize against the
// stored fields' identity; every commit changes the IV, so entries never go stale.
const backupRevisionCache = new Map<string, Hex32>()
const BACKUP_REVISION_CACHE_LIMIT = 8
async function revisionForSerializedBackup(serialized: string): Promise<Hex32> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new VaultError(
      'Browser cryptography is unavailable.',
      'CRYPTO_UNAVAILABLE',
    )
  }
  const digest = await subtle.digest(
    'SHA-256',
    new TextEncoder().encode(serialized),
  )
  return toHex(new Uint8Array(digest))
}
function publicAddress(
  address: VaultAccountAddressRecord,
): AccountAddressRecord {
  const { id, data, address: addressHex, index, createdAt } = address
  return {
    id,
    data,
    address: addressHex,
    ...(index === undefined ? {} : { index }),
    createdAt,
  }
}
function publicAccount(account: VaultAccountSecretRecord): AccountRecord {
  const { id, name, publicKeyHex, address, createdAt, additionalAddresses } =
    account
  return {
    id,
    name,
    publicKeyHex,
    address,
    createdAt,
    ...(additionalAddresses?.length
      ? { additionalAddresses: additionalAddresses.map(publicAddress) }
      : {}),
  }
}
const secretKeyBytes = (secretKeyHex: string): Uint8Array =>
  toBytes(secretKeyHex, 32, 'account secret')
const defaultCreateId = (): string =>
  secureId(
    'account',
    () =>
      new VaultServiceError(
        'Secure account ID generation is unavailable.',
        'INVALID_ACCOUNT',
      ),
    true,
  )
function validateAccountAddress(
  publicKeyHex: string,
  seedHex: string,
  value: unknown,
): VaultAccountAddressRecord {
  const record = readAccountAddress(value, 'input')
  if (!record || record.data === ZERO_ADDRESS_DATA)
    invalidAccount('Invalid account address record.')
  const { data, address, index } = record
  if (index !== undefined) {
    const expectedData = orInvalid(() =>
      deriveAddressDataFromSeed(seedHex, index),
    )
    if (expectedData !== data)
      mismatch('Account address data does not match its derivation index.')
  }
  const derived = orInvalid(() => deriveAddressData(publicKeyHex, data))
  if (derived !== address)
    mismatch('Account address metadata does not match its derivation data.')
  return record
}
async function validateAccount(
  account: VaultAccountSecretRecord,
): Promise<VaultAccountSecretRecord> {
  if (
    !isRecord(account) ||
    typeof account.id !== 'string' ||
    account.id.length === 0 ||
    typeof account.name !== 'string' ||
    typeof account.createdAt !== 'string' ||
    !isHex32(account.secretKeyHex) ||
    !isHex32(account.publicKeyHex) ||
    !isHex32(account.address)
  )
    invalidAccount()
  const material = await importAccountSecret(account.secretKeyHex).catch(() =>
    invalidAccount(),
  )
  let expectedSeed: Hex32
  try {
    if (
      material.publicKeyHex !== account.publicKeyHex ||
      material.address !== account.address
    ) {
      mismatch('Account metadata does not match the supplied secret key.')
    }
    expectedSeed = orInvalid(() => deriveAddressSeed(material.secretKey))
  } finally {
    material.secretKey.fill(0)
  }
  if (
    account.addressSeedHex !== undefined &&
    (!isHex32(account.addressSeedHex) ||
      account.addressSeedHex !== expectedSeed)
  ) {
    mismatch('Account address seed does not match the supplied secret key.')
  }
  const validated: VaultAccountSecretRecord = {
    id: account.id,
    name: account.name,
    secretKeyHex: account.secretKeyHex,
    publicKeyHex: account.publicKeyHex,
    address: account.address,
    addressSeedHex: expectedSeed,
    createdAt: account.createdAt,
  }
  if (account.additionalAddresses !== undefined) {
    if (
      !Array.isArray(account.additionalAddresses) ||
      account.additionalAddresses.length === 0
    )
      invalidAccount()
    const ids = new Set([account.id])
    const addresses = new Set([account.address])
    const indexes = new Set<number>()
    validated.additionalAddresses = account.additionalAddresses.map((value) => {
      const address = validateAccountAddress(
        account.publicKeyHex,
        expectedSeed,
        value,
      )
      if (
        ids.has(address.id) ||
        addresses.has(address.address) ||
        (address.index !== undefined && indexes.has(address.index))
      ) {
        invalidAccount(
          'Account contains duplicate address identifiers, addresses, or indexes.',
        )
      }
      ids.add(address.id)
      addresses.add(address.address)
      if (address.index !== undefined) indexes.add(address.index)
      return address
    })
  }
  return validated
}
async function validateAccounts(
  accounts: readonly VaultAccountSecretRecord[],
): Promise<VaultAccountSecretRecord[]> {
  const validated: VaultAccountSecretRecord[] = []
  const ids = new Set<string>()
  const addresses = new Set<string>()
  for (const account of accounts) {
    const checked = await validateAccount(account)
    const accountAddresses = [
      checked.address,
      ...(checked.additionalAddresses ?? []).map((a) => a.address),
    ]
    if (ids.has(checked.id) || accountAddresses.some((a) => addresses.has(a))) {
      invalidAccount(
        'Vault contains duplicate account identifiers or addresses.',
      )
    }
    ids.add(checked.id)
    for (const address of accountAddresses) addresses.add(address)
    validated.push(checked)
  }
  return validated
}
function mapStorageWriteError(error: unknown): unknown {
  if (isRecord(error) && error.name === 'ConstraintError') {
    invalidAccount('Vault contains duplicate account identifiers or addresses.')
  }
  if (error instanceof VaultError) {
    return new VaultServiceError(
      'The stored vault is corrupt and cannot be updated.',
      'STORAGE_CONFLICT',
    )
  }
  return error
}
/** Owns the unlocked vault; writes encrypt before atomically committing against the read revision. */
export class VaultService {
  private readonly db: IDBDatabase
  private readonly ownsDatabase: boolean
  private readonly repos: WalletRepositories
  private readonly sync: VaultSyncBus
  private readonly ownsSync: boolean
  private readonly now: () => number
  private readonly createId: () => string
  private readonly onDelete?: () => void
  readonly lockController: LockController
  private plaintext: VaultPlaintext | null = null
  // Holds the derived key for the session (avoids re-running PBKDF2 on edits); dropped on clear.
  private sessionKey: { key: CryptoKey; saltBase64: string } | null = null
  private password: string | null = null
  private envelope: VaultEnvelope | null = null
  private closed = false
  static async open(options: VaultServiceOptions = {}): Promise<VaultService> {
    const ownsDatabase = options.db === undefined
    const db =
      options.db ??
      (await openWalletDatabase({
        name: options.databaseName,
        version: options.dbVersion,
        migrations: options.migrations,
      }))
    return new VaultService(db, options, ownsDatabase)
  }
  constructor(
    db: IDBDatabase,
    options: VaultServiceOptions = {},
    ownsDatabase = false,
  ) {
    this.db = db
    this.ownsDatabase = ownsDatabase
    this.repos = createRepositories(db)
    this.sync = options.sync ?? createVaultSync()
    this.ownsSync = options.sync === undefined
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? defaultCreateId
    this.onDelete = options.onDelete
    this.lockController = new LockController({
      sync: this.sync,
      now: this.now,
      onLock: (reason, remote) => {
        this.clearSession()
        options.onLock?.(reason, remote)
      },
      onDelete: () => {
        this.clearSession()
        this.onDelete?.()
      },
      onAccountsChanged: options.onAccountsChanged,
    })
  }
  get isLocked(): boolean {
    return this.lockController.isLocked
  }
  async status(): Promise<VaultStatus> {
    this.assertOpen()
    const envelope = await this.repos.vault.get()
    const accounts =
      envelope === undefined ? [] : await this.repos.accounts.list()
    return {
      exists: envelope !== undefined,
      locked: this.lockController.isLocked,
      accountCount: accounts.length,
    }
  }
  async hasVault(): Promise<boolean> {
    this.assertOpen()
    return (await this.repos.vault.get()) !== undefined
  }
  async create(input: CreateVaultInput): Promise<AccountRecord> {
    this.assertOpen()
    const account = await validateAccount(input.account)
    const envelope = await encryptNewVault(
      { version: 1, accounts: [account] },
      input.password,
    )
    await this.writeInitial(envelope, [account])
    return publicAccount(account)
  }
  async unlock(password: string): Promise<VaultPlaintext> {
    this.assertOpen()
    const envelope = await this.repos.vault.get()
    if (envelope === undefined) fail('No vault exists.', 'NO_VAULT')
    const opened = await unlockVault(envelope, password)
    await validateAccounts(opened.plaintext.accounts)
    this.plaintext = opened.plaintext
    this.password = password
    this.envelope = envelope
    this.sessionKey = { key: opened.key, saltBase64: opened.saltBase64 }
    this.lockController.beginSession()
    const keys = opened.plaintext.accounts.map((account) =>
      secretKeyBytes(account.secretKeyHex),
    )
    this.lockController.replaceKeyMaterial(...keys)
    this.lockController.recordActivity('user')
    return opened.plaintext
  }
  lock(): void {
    this.lockController.lock('manual')
  }
  async listAccounts(): Promise<AccountRecord[]> {
    this.assertOpen()
    return this.repos.accounts.list()
  }
  async addAccount(account: VaultAccountSecretRecord): Promise<AccountRecord> {
    this.requireUnlocked()
    if (
      typeof account === 'object' &&
      account !== null &&
      this.plaintext!.accounts.some((item) => item.id === account.id)
    ) {
      accountExists('An account with that ID already exists.')
    }
    const validated = await validateAccount(account)
    await this.commit({
      version: 1,
      accounts: [...this.plaintext!.accounts, validated],
    })
    return publicAccount(validated)
  }
  /** Derives another address from the same key/seed; `index` re-adds a specific derived address. */
  async addAccountAddress(
    accountId: string,
    index?: number,
  ): Promise<AccountRecord> {
    this.requireUnlocked()
    const account = this.findAccount(accountId)
    const seed =
      account.addressSeedHex ??
      deriveAddressSeed(secretKeyBytes(account.secretKeyHex))
    const existingIndexes = new Set(
      (account.additionalAddresses ?? [])
        .map((item) => item.index)
        .filter((v): v is number => v !== undefined),
    )
    const nextIndex =
      index ??
      (existingIndexes.size === 0 ? 1 : Math.max(...existingIndexes) + 1)
    if (!Number.isInteger(nextIndex) || nextIndex < 1 || nextIndex > 0xffffffff)
      fail('Invalid address index.', 'INVALID_ACCOUNT')
    if (existingIndexes.has(nextIndex))
      accountExists('That address index already belongs to this account.')
    const created = orInvalidAddress(() =>
      newAccountAddressRecord(account.publicKeyHex, seed, nextIndex),
    )
    const accounts = this.plaintext!.accounts
    const hasAddress = (other: VaultAccountSecretRecord) =>
      other.address === created.address ||
      (other.additionalAddresses ?? []).some(
        (item) => item.address === created.address,
      )
    if (accounts.some((other) => other.id !== accountId && hasAddress(other))) {
      accountExists('That address already belongs to another account.')
    }
    if (hasAddress(account))
      accountExists('That address already belongs to this account.')
    const updated: VaultAccountSecretRecord = {
      ...account,
      addressSeedHex: seed,
      additionalAddresses: [...(account.additionalAddresses ?? []), created],
    }
    await this.commit({
      version: 1,
      accounts: accounts.map((item) =>
        item.id === accountId ? updated : item,
      ),
    })
    return publicAccount(updated)
  }
  async renameAccount(id: string, name: string): Promise<AccountRecord> {
    this.requireUnlocked()
    if (typeof name !== 'string' || name.length === 0)
      fail('Account name must not be empty.', 'INVALID_NAME')
    const renamed = { ...this.findAccount(id), name }
    await this.commit({
      version: 1,
      accounts: this.plaintext!.accounts.map((item) =>
        item.id === id ? renamed : item,
      ),
    })
    return publicAccount(renamed)
  }
  async deleteAccount(id: string): Promise<void> {
    this.requireUnlocked()
    if (!this.plaintext!.accounts.some((item) => item.id === id))
      fail('Account was not found.', 'ACCOUNT_NOT_FOUND')
    await this.commit({
      version: 1,
      accounts: this.plaintext!.accounts.filter((item) => item.id !== id),
    })
  }
  async exportBackup(): Promise<string> {
    const serialized = serializeVault(await this.storedEnvelope())
    this.lockController.recordActivity('user')
    return serialized
  }
  async exportBackupWithRevision(): Promise<BackupExport> {
    const serialized = await this.exportBackup()
    return {
      serialized,
      revision: await revisionForSerializedBackup(serialized),
    }
  }
  async currentBackupRevision(): Promise<Hex32> {
    const envelope = await this.storedEnvelope()
    const identity = envelopeIdentity(envelope)
    const cached = backupRevisionCache.get(identity)
    if (cached !== undefined) return cached
    const revision = await revisionForSerializedBackup(serializeVault(envelope))
    if (backupRevisionCache.size >= BACKUP_REVISION_CACHE_LIMIT)
      backupRevisionCache.clear()
    backupRevisionCache.set(identity, revision)
    return revision
  }
  async revealSecret(id: string, password: string): Promise<string> {
    const plaintext = await decryptVault(await this.storedEnvelope(), password)
    const account = plaintext.accounts.find((item) => item.id === id)
    if (account === undefined)
      fail('Account was not found.', 'ACCOUNT_NOT_FOUND')
    this.lockController.recordActivity('user')
    return account.secretKeyHex
  }
  /** One-shot signer: key is registered with the lock controller, zeroized after signing, refused after lock/use. */
  async createAccountSigner(
    accountId: string,
  ): Promise<(plan: TransactionPlan) => Promise<SignedTransaction>> {
    this.requireUnlocked()
    const key = secretKeyBytes(this.findAccount(accountId).secretKeyHex)
    let used = false
    let cancelled = false
    const unregister = this.lockController.registerSigningController({
      cancel: () => {
        cancelled = true
        key.fill(0)
      },
    })
    return async (plan: TransactionPlan): Promise<SignedTransaction> => {
      if (used) fail('This signer has already been used.', 'SIGNER_USED')
      used = true
      if (cancelled || this.lockController.isLocked || this.closed) {
        key.fill(0)
        unregister()
        fail(
          'The wallet is locked. Unlock it and review the payment again.',
          'SIGNER_LOCKED',
        )
      }
      try {
        return await signPayment(plan, key)
      } finally {
        key.fill(0)
        unregister()
      }
    }
  }
  async restoreBackup(input: RestoreBackupInput): Promise<AccountRecord[]> {
    this.assertOpen()
    if (await this.hasVault()) fail('A vault already exists.', 'VAULT_EXISTS')
    const envelope = parseVault(input.serialized)
    const plaintext = await decryptVault(envelope, input.password)
    const accounts = await validateAccounts(plaintext.accounts)
    await this.writeInitial(envelope, accounts)
    return accounts.map(publicAccount)
  }
  async importRawSecret(input: ImportRawSecretInput): Promise<AccountRecord> {
    this.assertOpen()
    const material = await importAccountSecret(input.secretKeyHex).catch(() =>
      invalidAccount(),
    )
    let seedHex: Hex32
    try {
      seedHex = deriveAddressSeed(material.secretKey)
    } finally {
      material.secretKey.fill(0)
    }
    const validated = await validateAccount({
      id: input.id ?? this.createId(),
      name: input.name,
      secretKeyHex: input.secretKeyHex,
      publicKeyHex: material.publicKeyHex,
      address: material.address,
      addressSeedHex: seedHex,
      createdAt: input.createdAt ?? new Date(this.now()).toISOString(),
    })
    const envelope = await encryptNewVault(
      { version: 1, accounts: [validated] },
      input.password,
    )
    await this.writeInitial(envelope, [validated])
    return publicAccount(validated)
  }
  async deleteVault(input: DeleteVaultInput): Promise<void> {
    this.assertOpen()
    if (input.confirmation !== DELETE_CONFIRMATION)
      fail(
        `Type ${DELETE_CONFIRMATION} to confirm vault deletion.`,
        'CONFIRMATION_MISMATCH',
      )
    await decryptVault(await this.storedEnvelope(), input.password)
    await clearVaultData(this.db)
    this.finishDeletion()
  }
  async resetVault(input: ResetVaultInput): Promise<void> {
    this.assertOpen()
    if (input.confirmation !== RESET_CONFIRMATION)
      fail(
        `Type ${RESET_CONFIRMATION} to confirm local reset.`,
        'CONFIRMATION_MISMATCH',
      )
    await clearVaultData(this.db)
    this.finishDeletion()
  }
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.clearSession()
    this.lockController.dispose()
    if (this.ownsDatabase) this.db.close()
    if (this.ownsSync) this.sync.close()
  }
  private async storedEnvelope(): Promise<VaultEnvelope> {
    this.assertOpen()
    const envelope = await this.repos.vault.get()
    if (envelope === undefined) fail('No vault exists.', 'NO_VAULT')
    return envelope
  }
  private findAccount(id: string): VaultAccountSecretRecord {
    const account = this.plaintext?.accounts.find((item) => item.id === id)
    if (account === undefined)
      fail('Account was not found.', 'ACCOUNT_NOT_FOUND')
    return account
  }
  private finishDeletion(): void {
    this.clearSession()
    this.lockController.lock('delete')
    this.lockController.broadcastDeletion()
    this.onDelete?.()
  }
  private async writeInitial(
    envelope: VaultEnvelope,
    accounts: readonly VaultAccountSecretRecord[],
  ): Promise<void> {
    try {
      await this.repos.vault.create(envelope, accounts.map(publicAccount))
    } catch (error) {
      if (error instanceof StorageError && error.code === 'VAULT_EXISTS')
        fail('A vault already exists.', 'VAULT_EXISTS')
      throw mapStorageWriteError(error)
    }
    this.sync.post({ type: 'accounts', at: this.now() })
  }
  private async commit(next: VaultPlaintext): Promise<void> {
    if (this.password === null || this.envelope === null)
      fail('Unlock the vault first.', 'VAULT_LOCKED')
    const expected = this.envelope
    const envelope =
      this.sessionKey === null
        ? await encryptNewVault(next, this.password)
        : await encryptVaultWithKey(
            next,
            this.sessionKey.key,
            this.sessionKey.saltBase64,
          )
    let committed: boolean
    try {
      committed = await this.repos.vault.replace(
        expected,
        envelope,
        next.accounts.map(publicAccount),
      )
    } catch (error) {
      const mapped = mapStorageWriteError(error)
      if (error instanceof VaultError) {
        this.clearSession()
        this.lockController.invalidate('remote')
      }
      throw mapped
    }
    if (!committed) {
      this.clearSession()
      this.lockController.invalidate('remote')
      fail(
        'The vault changed in another tab. Unlock again and retry.',
        'STORAGE_CONFLICT',
      )
    }
    this.plaintext = next
    this.envelope = envelope
    const keys = next.accounts.map((account) =>
      secretKeyBytes(account.secretKeyHex),
    )
    this.lockController.replaceKeyMaterial(...keys)
    this.sync.post({ type: 'accounts', at: this.now() })
    this.lockController.recordActivity('user')
  }
  private requireUnlocked(): void {
    this.assertOpen()
    if (
      this.lockController.isLocked ||
      this.plaintext === null ||
      this.password === null
    ) {
      fail('Unlock the vault first.', 'VAULT_LOCKED')
    }
  }
  private clearSession(): void {
    this.plaintext = null
    this.password = null
    this.envelope = null
    // WebCrypto keys cannot be zeroized, so dropping the reference is the strongest guarantee.
    this.sessionKey = null
  }
  private assertOpen(): void {
    if (this.closed) fail('The vault service is closed.', 'NO_VAULT')
  }
}
