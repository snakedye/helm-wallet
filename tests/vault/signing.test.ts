import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { planPayment } from '../../src/lib/helm/payment'
import { ZERO_ADDRESS_DATA } from '../../src/lib/helm/address'
import { newAccountRecord } from '../../src/lib/vault/accounts'
import { VaultService } from '../../src/lib/vault/service'
import type { VaultAccountSecretRecord } from '../../src/lib/vault/types'
import {
  NODE_PROFILE,
  makeUtxo,
  openTestStorage,
  type TestStorage,
} from '../workflows/fixtures'

const PASSWORD = 'correct horse battery'
const RECIPIENT = 'cc'.repeat(32)
let storage: TestStorage
let vault: VaultService
let account: VaultAccountSecretRecord
function makePlan() {
  return planPayment({
    accountId: account.id,
    nodeProfile: NODE_PROFILE,
    senderAddress: account.address,
    recipient: RECIPIENT,
    amount: 400n,
    utxos: [makeUtxo(1_000n, account.address)],
  })
}
beforeEach(async () => {
  storage = await openTestStorage('helm-vault-signing-test')
  vault = await VaultService.open({ db: storage.db })
  account = await newAccountRecord('Signer', {
    id: 'account-signer',
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  await vault.create({ password: PASSWORD, account })
  await vault.unlock(PASSWORD)
})
afterEach(async () => {
  await vault.close()
  await storage.close()
})

describe('vault account signer', () => {
  it('signs a plan once and refuses a second use', async () => {
    const signer = await vault.createAccountSigner(account.id)
    const signed = await signer(makePlan())
    expect(signed.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(signed.payload.inputs).toHaveLength(1)
    expect(signed.payload.inputs[0]?.signature).toMatch(/^[0-9a-f]{128}$/)
    expect(signed.payload.inputs[0]?.witness).toBe('')
    await expect(signer(makePlan())).rejects.toMatchObject({
      code: 'SIGNER_USED',
    })
  })
  it('signs a UTXO received at a derived address with the same key', async () => {
    const updated = await vault.addAccountAddress(account.id)
    const derived = updated.additionalAddresses![0]!
    const plan = planPayment({
      accountId: account.id,
      nodeProfile: NODE_PROFILE,
      senderAddress: account.address,
      senderAddresses: [
        { address: account.address, data: ZERO_ADDRESS_DATA },
        { address: derived.address, data: derived.data },
      ],
      recipient: RECIPIENT,
      amount: 400n,
      utxos: [
        {
          id: { tx_hash: '13'.repeat(32), index: 0 },
          output: {
            version: 1,
            amount: 1_000n,
            data: derived.data,
            commitment: derived.address,
          },
        },
      ],
    })
    const signed = await (await vault.createAccountSigner(account.id))(plan)
    expect(signed.payload.inputs[0]?.public_key).toBe(account.publicKeyHex)
    expect(signed.payload.inputs[0]?.signature).toMatch(/^[0-9a-f]{128}$/)
  })
  it('fails closed when the wallet locks before signing', async () => {
    const signer = await vault.createAccountSigner(account.id)
    vault.lock()
    await expect(signer(makePlan())).rejects.toMatchObject({
      code: 'SIGNER_LOCKED',
    })
  })
  it('requires an unlocked vault and an existing account', async () => {
    await expect(vault.createAccountSigner(account.id)).resolves.toBeTypeOf(
      'function',
    )
    await expect(vault.createAccountSigner('missing')).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_FOUND',
    })
    vault.lock()
    await expect(vault.createAccountSigner(account.id)).rejects.toMatchObject({
      code: 'VAULT_LOCKED',
    })
  })
})
