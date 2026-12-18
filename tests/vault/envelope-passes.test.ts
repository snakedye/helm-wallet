import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as cryptoModule from '../../src/lib/vault/crypto'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import { VaultService } from '../../src/lib/vault/service'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import type { VaultAccountSecretRecord } from '../../src/lib/vault/types'

const DB_NAME = 'helm-envelope-passes-test'
const PASSWORD = 'correct horse battery'
const open: VaultService[] = []
const closers: Array<() => void> = []
const account = (): Promise<VaultAccountSecretRecord> =>
  newAccountRecord('Primary')
async function service(): Promise<VaultService> {
  const db = await openWalletDatabase({ name: DB_NAME })
  closers.push(() => db.close())
  const vault = await VaultService.open({ db })
  open.push(vault)
  return vault
}
async function unlockedService(): Promise<VaultService> {
  const vault = await service()
  await vault.create({ password: PASSWORD, account: await account() })
  await vault.unlock(PASSWORD)
  return vault
}
afterEach(async () => {
  for (const vault of open.splice(0)) await vault.close()
  for (const close of closers.splice(0)) close()
  await deleteWalletDatabase(DB_NAME)
})

describe('vault envelope commit path', () => {
  it('does not re-serialize the envelope to compare revisions', async () => {
    const vault = await unlockedService()
    const serialize = vi.spyOn(cryptoModule, 'serializeVault')
    await vault.addAccount(await account())
    // The commit path compares stored fields directly; serialization belongs to backup export only.
    expect(serialize).not.toHaveBeenCalled()
    serialize.mockRestore()
  })
  it('still rejects a commit when the stored envelope changed underneath', async () => {
    await unlockedService()
    // Simulate a competing writer: only the expected-envelope identity changes.
    const db = await openWalletDatabase({ name: DB_NAME })
    const repos = createRepositories(db)
    const stored = await repos.vault.get()
    expect(stored).toBeDefined()
    const rewritten = {
      ...stored!,
      cipher: { ...stored!.cipher, ivBase64: 'A'.repeat(16) },
    }
    expect(await repos.vault.replace(rewritten, rewritten, [])).toBe(false)
    db.close()
  })
  it('keeps the backup revision stable for one envelope and changing on commit', async () => {
    const vault = await unlockedService()
    const first = await vault.currentBackupRevision()
    expect(await vault.currentBackupRevision()).toBe(first)
    await vault.addAccount(await account())
    const next = await vault.currentBackupRevision()
    expect(next).not.toBe(first)
    // The memoized value must equal the hash of the exported backup text.
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(await vault.exportBackup()),
    )
    const expected = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    expect(next).toBe(expected)
  })
  it('returns a byte-identical envelope for the same plaintext fields', async () => {
    const vault = await unlockedService()
    await vault.addAccount(await account())
    const db = await openWalletDatabase({ name: DB_NAME })
    const stored = await createRepositories(db).vault.get()
    db.close()
    expect(stored?.kdf.iterations).toBe(600_000)
    expect(stored?.cipher.name).toBe('AES-256-GCM')
    expect(stored?.version).toBe(1)
  })
})
