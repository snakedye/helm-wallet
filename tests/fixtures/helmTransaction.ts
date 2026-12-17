import { blake2s } from '@noble/hashes/blake2.js'
import { expect } from 'vitest'
import type { PlanPaymentInput } from '../../src/lib/helm/payment'
import { PaymentError } from '../../src/lib/helm/payment'
import {
  computeSighash,
  type SignablePaymentPlan,
} from '../../src/lib/helm/transaction'
import type {
  Input,
  OrdinaryOutput,
  OrdinaryTransaction,
  Output,
  OutputEntry,
  OutputId,
  Transaction,
} from '../../src/lib/helm/types'

// Frozen with Python hashlib.blake2s; signatures frozen with OpenSSL Ed25519.
export const SECRET_A =
  '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
export const PUBLIC_A =
  '03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8'
export const PUBLIC_B =
  '76a1592044a6e4f511265bca73a604d90b0529d1df602be30a19a9257660d1f5'
export const ADDRESS_A =
  '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
export const ADDRESS_B =
  '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
export const HASH_11 = '11'.repeat(32)
export const HASH_22 = '22'.repeat(32)
export const ZERO32 = '00'.repeat(32)
export const SIGNATURE_A = 'ab'.repeat(64)
export const SIGHASH_1 =
  '42a93636d9f7b1a7c02df281a2bcfb14d800fb9882c3d75417e5d2c45430c412'
export const SIGHASH_2 =
  '8672fb0d39526c084dcecb0e9804375a0095239b27e2bb85fc13f639658f5b29'
export const SIGHASH_3 =
  '009d60ca5b9ae5008df886d581cc7cfbcac60aca4d22ff95bfbb8dd34fe58e89'
export const SIGNATURE_1 =
  'fccb74ea074b4b79942a44dc00f1525b3aaa82441b62a418004a71ed3069be5fa29a256b494485a9484099ced33632ea477335b8760029ffaacc072de8283c01'
export const TXHASH_1 =
  'e65586fa4d27463f3433f35c3a50005f5fccc0e8861bbc15ec0646722d41593b'
export const TXHASH_1_ONE_BYTE_COUNT =
  'a721caccb33aca0cf61050557d542ce63d56bcf8870954f8f0a2419ac00fc995'
export const TXHASH_2 =
  '1ee7a0d1931250c3f2a6f8db4b325b92ed68dd4321925c860fd3f9c846b972d4'
export const TXHASH_2_ONE_BYTE_COUNT =
  '6b28fff5424b29f53252365dcc6a1bb9acbff75bf397ce25c9a0b4e2c0c30d77'
export const TXHASH_SIGNED_MULTI =
  '2c63623fddc5b7f72aed97d4f1f48dc7cf92f781f3c06eaf7324372fd3db2973'
export const TXHASH_3 =
  '0906071cb33b1b146b5e36a5b6a1f879c6f934258f199bfbcd817823c4318463'
export const MAX_U64 = 18446744073709551615n

export const OUTPOINT_1: OutputId = { tx_hash: HASH_11, index: 3 }
export const OUTPOINT_2: OutputId = { tx_hash: HASH_22, index: 255 }
export const OUTPUT_1: Output = {
  version: 1,
  amount: 50000n,
  data: ZERO32,
  commitment: ADDRESS_A,
}
export const OUTPUT_2: Output = {
  version: 1,
  amount: 70000n,
  data: ZERO32,
  commitment: ADDRESS_B,
}
export const OUTPUT_3: Output = {
  version: 1,
  amount: 12345n,
  data: ZERO32,
  commitment: ADDRESS_A,
}
export const OUTPUT_MAX: Output = {
  version: 1,
  amount: MAX_U64,
  data: ZERO32,
  commitment: ADDRESS_B,
}

export function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
}
export function concat(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  )
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}
function be64(value: bigint): Uint8Array {
  return Uint8Array.from({ length: 8 }, (_, index) =>
    Number((value >> (56n - 8n * BigInt(index))) & 0xffn),
  )
}
function countBytes(value: number, width = 8): Uint8Array {
  return Uint8Array.from(
    { length: width },
    (_, index) => Math.floor(value / 256 ** (width - 1 - index)) & 0xff,
  )
}
export function outpointBytes(id: OutputId): Uint8Array {
  return concat([hexBytes(id.tx_hash), Uint8Array.of(id.index)])
}
export function outputBytes(output: Output | OrdinaryOutput): Uint8Array {
  return concat([
    Uint8Array.of(output.version),
    be64(output.amount),
    hexBytes(output.data),
    hexBytes(output.commitment),
  ])
}
export function independentSighash(
  outpoints: OutputId[],
  outputs: Output[],
): Uint8Array {
  return blake2s(
    concat([...outpoints.map(outpointBytes), ...outputs.map(outputBytes)]),
    { dkLen: 32 },
  )
}
export function independentTransactionHash(
  tx: Transaction | OrdinaryTransaction,
  countWidth = 8,
): Uint8Array {
  return blake2s(
    concat([
      countBytes(tx.inputs.length, countWidth),
      ...tx.inputs.flatMap((input) => [
        outpointBytes(input.output_id),
        hexBytes(input.witness),
        hexBytes(input.public_key),
      ]),
      countBytes(tx.outputs.length, countWidth),
      ...tx.outputs.map(outputBytes),
    ]),
    { dkLen: 32 },
  )
}
export const SECRET_A_BYTES = hexBytes(SECRET_A)
export function signArgs(
  outpoints: OutputId[] = [OUTPOINT_1],
  outputs: Output[] = [OUTPUT_1],
) {
  return { outpoints, outputs, secretKey: SECRET_A_BYTES }
}
export function paymentPlan(
  overrides: Partial<SignablePaymentPlan> = {},
): SignablePaymentPlan {
  const outputs = overrides.outputs ?? [OUTPUT_1]
  return {
    selectedUtxos: [{ id: OUTPOINT_1, output: OUTPUT_1 }],
    outputs,
    sighash: overrides.sighash ?? computeSighash([OUTPOINT_1], outputs),
    ...overrides,
  }
}
export function txInput(overrides: Partial<Input> = {}): Input {
  return {
    output_id: OUTPOINT_1,
    public_key: PUBLIC_A,
    witness: '',
    signature: SIGNATURE_A,
    ...overrides,
  }
}
export function signedTransaction(
  overrides: Partial<Transaction> = {},
): Transaction {
  return { inputs: [txInput()], outputs: [OUTPUT_1], ...overrides }
}

export const SENDER = ADDRESS_A
export const RECIPIENT = ADDRESS_B
export const OTHER = '9f'.repeat(32)
export const HASH_A = HASH_11
export const HASH_B = HASH_22
export const HASH_C = '33'.repeat(32)
export const PILOT_NETWORK =
  '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
export const PILOT_GENESIS =
  'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'
export const PROFILE = {
  id: 'node-local',
  name: 'Café Node',
  baseUrl: 'https://node.example.test/',
  networkLabel: 'Testnet',
  dedicated: true,
  network: { networkId: PILOT_NETWORK, genesisHash: PILOT_GENESIS },
}
export const INVALID_PAYMENT_NETWORKS: Array<[string, unknown]> = [
  [
    'uppercase networkId',
    { networkId: PILOT_NETWORK.toUpperCase(), genesisHash: PILOT_GENESIS },
  ],
  [
    'truncated networkId',
    { networkId: PILOT_NETWORK.slice(2), genesisHash: PILOT_GENESIS },
  ],
  [
    'prefixed genesisHash',
    { networkId: PILOT_NETWORK, genesisHash: `0x${PILOT_GENESIS}` },
  ],
  ['missing genesisHash', { networkId: PILOT_NETWORK }],
  ['non-object network binding', 'not-a-binding'],
]
export const MALFORMED_PAYMENT_INPUTS: Array<
  [string, Partial<PlanPaymentInput>, string]
> = [
  ['malformed recipient', { recipient: 'ab' }, 'INVALID_ADDRESS'],
  ['malformed sender', { senderAddress: 'not-hex' }, 'INVALID_ADDRESS'],
  ['blank account id', { accountId: '   ' }, 'INVALID_ACCOUNT_ID'],
  [
    'blank network label',
    { nodeProfile: { ...PROFILE, networkLabel: '' } },
    'INVALID_PROFILE',
  ],
  [
    'missing network binding',
    { nodeProfile: { ...PROFILE, network: undefined } },
    'INVALID_PROFILE',
  ],
  [
    'malformed utxo list',
    { utxos: undefined as unknown as OutputEntry[] },
    'INVALID_UTXOS',
  ],
]
export function utxo(
  txHash: string,
  index: number,
  amount: bigint,
  commitment = SENDER,
  data = ZERO32,
  version: number = 1,
): OutputEntry {
  return {
    id: { tx_hash: txHash, index },
    output: { version: version as 1, amount, data, commitment },
  }
}
export const MALFORMED_UTXOS: Array<[string, OutputEntry]> = [
  ['malformed tx hash', utxo('ab', 0, 60000n)],
  ['output index 256', utxo(HASH_A, 256, 60000n)],
  ['amount above u64', utxo(HASH_A, 0, MAX_U64 + 1n)],
]
export function paymentOutput(
  amount: bigint,
  commitment: string,
  data = ZERO32,
): Output {
  return { version: 1, amount, data, commitment }
}
export function paymentInput(
  overrides: Partial<PlanPaymentInput> = {},
): PlanPaymentInput {
  return {
    accountId: 'acct-001',
    nodeProfile: PROFILE,
    senderAddress: SENDER,
    recipient: RECIPIENT,
    amount: 100000n,
    utxos: [utxo(HASH_A, 0, 60000n), utxo(HASH_B, 1, 70000n)],
    ...overrides,
  }
}
export function paymentError(run: () => unknown): PaymentError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(PaymentError)
    return error as PaymentError
  }
  throw new Error('expected a PaymentError')
}
