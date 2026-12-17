import * as ed from '@noble/ed25519'
import { blake2s } from '@noble/hashes/blake2.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'

import { assertSecretKey, derivePublicKey } from './address'
import {
  MAX_U64,
  assertWireBytes,
  toBytes,
  toHex,
  u64be,
} from './hex'
import type {
  Hex32,
  Input,
  OrdinaryOutput,
  OrdinaryTransaction,
  Output,
  OutputEntry,
  OutputId,
  SignedTransaction,
  Transaction,
} from './types'

// Keep signing deterministic and independent of a browser's global crypto implementation.
ed.hashes.sha512 = sha512
ed.hashes.sha512Async = (message) => Promise.resolve(sha512(message))

export const ZERO32_HEX: Hex32 = '00'.repeat(32)
export const SIGHASH_BYTES = 32
export const MAX_PAYMENT_INPUTS = 255

export type TransactionErrorCode =
  | 'INVALID_SECRET_KEY'
  | 'INVALID_AMOUNT'
  | 'INVALID_INDEX'
  | 'INVALID_OUTPUT'
  | 'INVALID_INPUT'
  | 'INVALID_SIGHASH'
  | 'SIGHASH_MISMATCH'

export class TransactionError extends Error {
  readonly code: TransactionErrorCode

  constructor(message: string, code: TransactionErrorCode) {
    super(message)
    this.name = 'TransactionError'
    this.code = code
  }
}

interface NormalizedOutput {
  output: Output
  parts: Uint8Array[]
}

interface NormalizedOutpoint {
  id: OutputId
  parts: Uint8Array[]
}

export interface SignTransactionArgs {
  outpoints: readonly OutputId[]
  outputs: readonly Output[]
  secretKey: Uint8Array
}

export interface SignablePaymentPlan {
  selectedUtxos: readonly OutputEntry[]
  outputs: readonly Output[]
  sighash: Uint8Array
}

export function assertAmount(amount: bigint, label = 'amount'): bigint {
  if (typeof amount !== 'bigint' || amount < 0n || amount > MAX_U64) {
    throw new TransactionError(
      `${label} must be an unsigned 64-bit integer`,
      'INVALID_AMOUNT',
    )
  }
  return amount
}

export function assertIndex(index: number, label = 'output index'): number {
  if (!Number.isInteger(index) || index < 0 || index > 255) {
    throw new TransactionError(`${label} must be an unsigned byte`, 'INVALID_INDEX')
  }
  return index
}

function asBytes(
  value: string,
  sizeBytes: number,
  label: string,
  code: TransactionErrorCode,
): Uint8Array {
  if (typeof value !== 'string') {
    throw new TransactionError(`${label} must be hexadecimal`, code)
  }

  try {
    return toBytes(value, sizeBytes, label)
  } catch {
    throw new TransactionError(
      `${label} must be exactly ${sizeBytes} bytes of hexadecimal`,
      code,
    )
  }
}

function witnessBytes(value: string): Uint8Array {
  if (typeof value !== 'string') {
    throw new TransactionError('input witness must be hexadecimal', 'INVALID_INPUT')
  }

  try {
    assertWireBytes(value, 'input witness')
    return toBytes(value)
  } catch {
    throw new TransactionError(
      'input witness must be canonical even-length lowercase hex',
      'INVALID_INPUT',
    )
  }
}

interface NormalizedOutputFields {
  amount: bigint
  data: Hex32
  commitment: Hex32
  dataBytes: Uint8Array
  commitmentBytes: Uint8Array
}

function normalizeOutputFields(
  output: Output | OrdinaryOutput,
): NormalizedOutputFields {
  if (typeof output !== 'object' || output === null) {
    throw new TransactionError('output must be an object', 'INVALID_OUTPUT')
  }

  const amount = assertAmount(output.amount, 'output amount')
  const dataBytes = asBytes(output.data, 32, 'output data', 'INVALID_OUTPUT')
  const commitmentBytes = asBytes(
    output.commitment,
    32,
    'output commitment',
    'INVALID_OUTPUT',
  )

  return {
    amount,
    data: toHex(dataBytes),
    commitment: toHex(commitmentBytes),
    dataBytes,
    commitmentBytes,
  }
}

function normalizeOutput(output: Output): NormalizedOutput {
  if (typeof output !== 'object' || output === null) {
    throw new TransactionError('output must be an object', 'INVALID_OUTPUT')
  }
  if (output.version !== 1) {
    throw new TransactionError('output version must be 1', 'INVALID_OUTPUT')
  }

  const fields = normalizeOutputFields(output)
  return {
    output: {
      version: 1,
      amount: fields.amount,
      data: fields.data,
      commitment: fields.commitment,
    },
    parts: [
      Uint8Array.of(1),
      u64be(fields.amount),
      fields.dataBytes,
      fields.commitmentBytes,
    ],
  }
}

function normalizeOrdinaryOutput(output: OrdinaryOutput): Uint8Array[] {
  if (typeof output !== 'object' || output === null) {
    throw new TransactionError('output must be an object', 'INVALID_OUTPUT')
  }
  if (
    !Number.isInteger(output.version) ||
    output.version < 1 ||
    output.version > 255
  ) {
    throw new TransactionError(
      'output version must be an unsigned nonzero byte',
      'INVALID_OUTPUT',
    )
  }
  const fields = normalizeOutputFields(output)
  return [
    Uint8Array.of(output.version),
    u64be(fields.amount),
    fields.dataBytes,
    fields.commitmentBytes,
  ]
}

function normalizeOutpoint(id: OutputId): NormalizedOutpoint {
  if (typeof id !== 'object' || id === null) {
    throw new TransactionError('output id must be an object', 'INVALID_INPUT')
  }

  const txHashBytes = asBytes(id.tx_hash, 32, 'outpoint tx hash', 'INVALID_INPUT')
  const index = assertIndex(id.index, 'outpoint index')

  return {
    id: { tx_hash: toHex(txHashBytes), index },
    parts: [txHashBytes, Uint8Array.of(index)],
  }
}

export function assertOutput(output: Output): void {
  normalizeOutput(output)
}

export function assertOutputId(id: OutputId): void {
  normalizeOutpoint(id)
}

export function createOutput(
  amount: bigint,
  commitment: Hex32,
  data: Hex32 = ZERO32_HEX,
): Output {
  return normalizeOutput({
    version: 1,
    amount: assertAmount(amount),
    data,
    commitment,
  }).output
}

// Helm's sighash intentionally has no counts and excludes keys, witnesses, and signatures.
export function computeSighash(
  outpoints: readonly OutputId[],
  outputs: readonly Output[],
): Uint8Array {
  if (!Array.isArray(outpoints) || !Array.isArray(outputs)) {
    throw new TransactionError(
      'outpoints and outputs must be arrays',
      'INVALID_INPUT',
    )
  }
  const parts: Uint8Array[] = []

  for (const outpoint of outpoints) {
    parts.push(...normalizeOutpoint(outpoint).parts)
  }
  for (const output of outputs) {
    parts.push(...normalizeOutput(output).parts)
  }

  return blake2s(concatBytes(...parts), { dkLen: SIGHASH_BYTES })
}

export function computeTransactionHash(
  transaction: OrdinaryTransaction,
): Uint8Array {
  if (typeof transaction !== 'object' || transaction === null) {
    throw new TransactionError('transaction must be an object', 'INVALID_INPUT')
  }
  if (!Array.isArray(transaction.inputs) || !Array.isArray(transaction.outputs)) {
    throw new TransactionError(
      'transaction must contain input and output arrays',
      'INVALID_INPUT',
    )
  }

  // Protocol counts are fixed-width big-endian u64 values across targets.
  const parts: Uint8Array[] = [u64be(BigInt(transaction.inputs.length))]

  for (const input of transaction.inputs) {
    if (typeof input !== 'object' || input === null) {
      throw new TransactionError('input must be an object', 'INVALID_INPUT')
    }

    parts.push(...normalizeOutpoint(input.output_id).parts)
    parts.push(witnessBytes(input.witness))
    parts.push(asBytes(input.public_key, 32, 'input public key', 'INVALID_INPUT'))
  }

  parts.push(u64be(BigInt(transaction.outputs.length)))

  for (const output of transaction.outputs) {
    parts.push(...normalizeOrdinaryOutput(output))
  }

  return blake2s(concatBytes(...parts), { dkLen: 32 })
}

function assertOutpointPolicy(outpoints: readonly OutputId[]): void {
  if (!Array.isArray(outpoints)) {
    throw new TransactionError('outpoints must be an array', 'INVALID_INPUT')
  }
  if (outpoints.length > MAX_PAYMENT_INPUTS) {
    throw new TransactionError(
      `transactions may spend at most ${MAX_PAYMENT_INPUTS} inputs`,
      'INVALID_INPUT',
    )
  }
  const seen = new Set<string>()
  for (const outpoint of outpoints) {
    const normalized = normalizeOutpoint(outpoint).id
    const key = `${normalized.tx_hash}:${normalized.index}`
    if (seen.has(key)) {
      throw new TransactionError('duplicate outpoints are not allowed', 'INVALID_INPUT')
    }
    seen.add(key)
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }

  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index]
  }
  return difference === 0
}

async function signDigest(
  digest: Uint8Array,
  outpoints: readonly OutputId[],
  outputs: readonly Output[],
  secretKey: Uint8Array,
): Promise<SignedTransaction> {
  if (!(digest instanceof Uint8Array) || digest.length !== SIGHASH_BYTES) {
    throw new TransactionError(
      `sighash must be exactly ${SIGHASH_BYTES} bytes`,
      'INVALID_SIGHASH',
    )
  }

  try {
    assertSecretKey(secretKey)
  } catch {
    throw new TransactionError(
      'secret key must be exactly 32 bytes',
      'INVALID_SECRET_KEY',
    )
  }

  let publicKey: Uint8Array
  try {
    publicKey = await derivePublicKey(secretKey)
  } catch {
    throw new TransactionError(
      'secret key must be exactly 32 bytes',
      'INVALID_SECRET_KEY',
    )
  }

  const normalizedOutpoints = outpoints.map((outpoint) => normalizeOutpoint(outpoint))
  const normalizedOutputs = outputs.map((output) => normalizeOutput(output))
  const signature = toHex(await ed.signAsync(digest, secretKey))
  const publicKeyHex = toHex(publicKey)

  const inputs: Input[] = normalizedOutpoints.map((outpoint) => ({
    output_id: outpoint.id,
    public_key: publicKeyHex,
    witness: '',
    signature,
  }))

  const payload: Transaction = {
    inputs,
    outputs: normalizedOutputs.map((output) => output.output),
  }

  return { hash: toHex(computeTransactionHash(payload)), payload }
}

export async function signTransaction(
  args: SignTransactionArgs,
): Promise<SignedTransaction> {
  if (typeof args !== 'object' || args === null) {
    throw new TransactionError('signing arguments must be an object', 'INVALID_INPUT')
  }
  if (!Array.isArray(args.outpoints) || !Array.isArray(args.outputs)) {
    throw new TransactionError(
      'outpoints and outputs must be arrays',
      'INVALID_INPUT',
    )
  }
  assertOutpointPolicy(args.outpoints)

  const digest = computeSighash(args.outpoints, args.outputs)
  return signDigest(digest, args.outpoints, args.outputs, args.secretKey)
}

export async function signPayment(
  plan: SignablePaymentPlan,
  secretKey: Uint8Array,
): Promise<SignedTransaction> {
  if (typeof plan !== 'object' || plan === null) {
    throw new TransactionError('payment plan must be an object', 'INVALID_INPUT')
  }
  if (!Array.isArray(plan.selectedUtxos) || !Array.isArray(plan.outputs)) {
    throw new TransactionError(
      'payment plan must contain selected UTXOs and outputs',
      'INVALID_INPUT',
    )
  }

  const outpoints = plan.selectedUtxos.map((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new TransactionError('selected UTXO must be an object', 'INVALID_INPUT')
    }
    assertOutput(entry.output)
    return entry.id
  })
  assertOutpointPolicy(outpoints)
  const digest = computeSighash(outpoints, plan.outputs)

  if (!(plan.sighash instanceof Uint8Array) || plan.sighash.length !== SIGHASH_BYTES) {
    throw new TransactionError(
      `plan sighash must be exactly ${SIGHASH_BYTES} bytes`,
      'INVALID_SIGHASH',
    )
  }
  if (!bytesEqual(plan.sighash, digest)) {
    throw new TransactionError(
      'plan sighash does not match the selected UTXOs and outputs',
      'SIGHASH_MISMATCH',
    )
  }

  return signDigest(digest, outpoints, plan.outputs, secretKey)
}
