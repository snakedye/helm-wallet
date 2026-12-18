import { createHash } from 'node:crypto'
import {
  accountFromSecretKey,
  type AccountKeyMaterial,
} from '../../src/lib/helm/address'
import type { OutputEntry } from '../../src/lib/helm/types'

export const ZERO32 = '00'.repeat(32)
const blake2s = (parts: readonly (string | Uint8Array)[]) =>
  parts
    .reduce((hash, part) => hash.update(part), createHash('blake2s256'))
    .digest()
export const blake2sHex = (...parts: Uint8Array[]): string =>
  blake2s(parts).toString('hex')
export const deterministicSecret = (label: string): Uint8Array =>
  new Uint8Array(blake2s([label]))
export const deterministicHash = (label: string): string =>
  blake2s([label]).toString('hex')

export interface ExactMatchFixture {
  readonly name: string
  readonly secretKeyHex: string
  readonly sender: AccountKeyMaterial
  readonly recipient: string
  readonly amount: bigint
  readonly total: bigint
  readonly utxos: readonly OutputEntry[]
}

/**
 * Builds deterministic single- and multi-input payments satisfying
 * sum(first n-1) < amount < sum(all n), so the wallet selects every UTXO and
 * still produces non-zero change, matching the CLI's spend-all policy.
 */
export async function buildExactMatchFixtures(
  count = 36,
): Promise<ExactMatchFixture[]> {
  const fixtures: ExactMatchFixture[] = []
  const sum = (values: readonly bigint[]) =>
    values.reduce((total, value) => total + value, 0n)
  for (let index = 0; index < count; index += 1) {
    const secret = deterministicSecret(`sender:${index}`)
    const sender = await accountFromSecretKey(secret)
    const recipient = (
      await accountFromSecretKey(deterministicSecret(`recipient:${index}`))
    ).address
    const inputCount = (index % 3) + 1
    const amounts = Array.from({ length: inputCount }, (_, inputIndex) =>
      BigInt(100_000 + index * 1_000 + inputIndex * 10_000),
    )
    const total = sum(amounts)
    const prefix = sum(amounts.slice(0, -1))
    const amount =
      inputCount === 1
        ? total - BigInt(1 + (index % 17))
        : prefix + BigInt(1 + (index % 7))
    if (!(prefix < amount && amount < total)) {
      throw new Error(`fixture ${index} violates the exact-match inequality`)
    }
    const utxos: OutputEntry[] = amounts.map((value, inputIndex) => ({
      id: {
        tx_hash: deterministicHash(`utxo:${index}:${inputIndex}`),
        index: inputIndex,
      },
      output: {
        version: 1,
        amount: value,
        data: ZERO32,
        commitment: sender.address,
      },
    }))
    fixtures.push({
      name: `fixture-${String(index).padStart(2, '0')}-${inputCount}input`,
      secretKeyHex: Buffer.from(secret).toString('hex'),
      sender,
      recipient,
      amount,
      total,
      utxos,
    })
  }
  return fixtures
}
