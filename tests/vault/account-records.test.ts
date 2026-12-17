import { describe, expect, it } from 'vitest'
import {
  accountFromSecretKey,
  importAccountSecret,
} from '../../src/lib/helm/address'
import { toBytes } from '../../src/lib/helm/hex'
import {
  clearAccountSecret,
  importAccountRecord,
  newAccountRecord,
} from '../../src/lib/vault/accounts'

const SECRET = '11'.repeat(32)
const CREATED_AT = '2026-12-01T00:00:00.000Z'

describe('vault account records', () => {
  it('generates an independent account with matching derived metadata', async () => {
    const record = await newAccountRecord('  Primary  ', {
      id: 'account-test',
      createdAt: CREATED_AT,
    })
    expect(record).toMatchObject({
      id: 'account-test',
      name: 'Primary',
      createdAt: CREATED_AT,
    })
    expect(record.secretKeyHex).toMatch(/^[0-9a-f]{64}$/)
    expect(record.publicKeyHex).toMatch(/^[0-9a-f]{64}$/)
    expect(record.address).toMatch(/^[0-9a-f]{64}$/)
    const material = await accountFromSecretKey(toBytes(record.secretKeyHex))
    expect(material).toMatchObject({
      publicKeyHex: record.publicKeyHex,
      address: record.address,
    })
    material.secretKey.fill(0)
  })
  it('imports a raw secret and derives the same metadata', async () => {
    const record = await importAccountRecord('Imported', SECRET, {
      id: 'account-imported',
      createdAt: CREATED_AT,
    })
    const expected = await importAccountSecret(SECRET)
    expect(record.secretKeyHex).toBe(SECRET)
    expect(record.publicKeyHex).toBe(expected.publicKeyHex)
    expect(record.address).toBe(expected.address)
    expected.secretKey.fill(0)
  })
  it('rejects an empty name and invalid secret material', async () => {
    await expect(newAccountRecord('   ')).rejects.toThrow(/account name/i)
    await expect(importAccountRecord('Account', 'xyz')).rejects.toBeTruthy()
  })
  it('clears the secret field after storage', () => {
    const record = {
      id: 'account',
      name: 'Account',
      secretKeyHex: SECRET,
      publicKeyHex: 'aa'.repeat(32),
      address: 'bb'.repeat(32),
      createdAt: CREATED_AT,
    }
    clearAccountSecret(record)
    expect(record.secretKeyHex).toBe('')
  })
})
