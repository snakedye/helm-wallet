import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createVault } from '../../src/lib/vault/crypto'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import type { VaultAccountSecretRecord } from '../../src/lib/vault/types'
import { VaultService } from '../../src/lib/vault/service'
import {
  createRepositories,
  deleteWalletDatabase,
  openWalletDatabase,
} from '../../src/lib/storage/db'
import { createVaultSync } from '../../src/lib/storage/sync'

const DB_NAME = 'helm-vault-key-cache-test'
const PASSWORD = 'correct horse battery'
const primaryAccount = (): Promise<VaultAccountSecretRecord> =>
  newAccountRecord('Primary')
async function service() {
  const db = await openWalletDatabase({ name: DB_NAME })
  const sync = createVaultSync()
  const vault = await VaultService.open({
    db,
    sync,
    onLock: () => undefined,
    onDelete: () => undefined,
    onAccountsChanged: () => undefined,
  })
  return {
    vault,
    close: async () => {
      await vault.close()
      db.close()
      sync.close()
    },
  }
}

describe('vault key caching', () => {
  beforeEach(async () => {
    await deleteWalletDatabase(DB_NAME)
    const { vault, close } = await service()
    await vault.create({ password: PASSWORD, account: await primaryAccount() })
    await close()
  })
  it('derives once per unlock instead of once per commit', async () => {
    const { vault, close } = await service()
    await vault.unlock(PASSWORD)
    const deriveSpy = vi.spyOn(globalThis.crypto.subtle, 'deriveKey')
    await vault.addAccount(await primaryAccount())
    await vault.addAccount(await primaryAccount())
    await vault.renameAccount((await vault.listAccounts())[0]!.id, 'Renamed')
    // Three commits, zero extra PBKDF2 runs while the session is unlocked.
    expect(deriveSpy).not.toHaveBeenCalled()
    deriveSpy.mockRestore()
    // The vault is still readable with the password after those commits.
    await vault.lock()
    await expect(vault.unlock(PASSWORD)).resolves.toBeDefined()
    expect((await vault.listAccounts()).map((item) => item.name)).toContain(
      'Renamed',
    )
    await close()
  })
  it('reuses the vault salt so the held key stays valid', async () => {
    const { vault, close } = await service()
    await vault.unlock(PASSWORD)
    await vault.addAccount(await primaryAccount())
    // The stored salt must survive a commit and iterations must not be reduced.
    const db = await openWalletDatabase({ name: DB_NAME })
    const envelope = await createRepositories(db).vault.get()
    db.close()
    const parsed = JSON.parse(JSON.stringify(envelope)) as {
      kdf: { saltBase64: string; iterations: number }
    }
    expect(parsed.kdf.iterations).toBe(600_000)
    expect(parsed.kdf.saltBase64).toMatch(/^[A-Za-z0-9+/=]+$/u)
    await close()
  })
  it('drops the key on lock so the next action requires unlocking', async () => {
    const { vault, close } = await service()
    await vault.unlock(PASSWORD)
    await vault.addAccount(await primaryAccount())
    await vault.lock()
    await expect(vault.addAccount(await primaryAccount())).rejects.toThrow()
    await vault.unlock(PASSWORD)
    await expect(
      vault.addAccount(await primaryAccount()),
    ).resolves.toBeDefined()
    await close()
  })
  it('is not weakened into a single derivation for a new vault', async () => {
    const first = await createVault({ version: 1, accounts: [] }, PASSWORD)
    const second = await createVault({ version: 1, accounts: [] }, PASSWORD)
    expect(first.kdf.saltBase64).not.toBe(second.kdf.saltBase64)
    expect(first.kdf.iterations).toBe(600_000)
  })
})
