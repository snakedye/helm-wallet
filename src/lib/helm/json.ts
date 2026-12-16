import { isLosslessNumber, parse, stringify } from 'lossless-json'

import {
  HexError,
  MAX_U64,
  assertWireBytes,
  assertWireHex,
} from './hex'
import { isValidUtxoCursor } from '../../../shared/helm-cursor'
import type {
  Input,
  MempoolEntry,
  OrdinaryTransaction,
  Output,
  OutputId,
  Transaction,
  UtxoPage,
  WalletOutput,
  WalletOutputEntry,
} from './types'

export { MAX_U64 }

export class HelmJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HelmJsonError'
  }
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertExactKeys(value: JsonRecord, keys: readonly string[], label: string): void {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new HelmJsonError(`${label} has unexpected or missing fields`)
  }
}

function decodeU8(value: unknown, label: string): number {
  if (!isLosslessNumber(value)) {
    throw new HelmJsonError(`${label} must be an unsigned byte`)
  }
  const token = value.toString()
  if (!/^(0|[1-9][0-9]*)$/.test(token)) {
    throw new HelmJsonError(`${label} must be an unsigned byte`)
  }
  const parsed = Number(token)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 255) {
    throw new HelmJsonError(`${label} must be an unsigned byte`)
  }
  return parsed
}

function decodeDomainU8(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new HelmJsonError(`${label} must be an unsigned byte`)
  }
  return value
}

function encodeWireHex(value: string, sizeBytes: number, label: string): string {
  try {
    return assertWireHex(value, sizeBytes, label)
  } catch (error) {
    throw codecError(error)
  }
}

function encodeWireBytes(value: string, label: string): string {
  try {
    return assertWireBytes(value, label)
  } catch (error) {
    throw codecError(error)
  }
}

function codecError(error: unknown): HelmJsonError {
  if (error instanceof HelmJsonError) {
    return error
  }
  if (error instanceof HexError) {
    return new HelmJsonError(error.message)
  }
  return new HelmJsonError('Invalid Helm JSON value')
}

export function parseJson(text: string): unknown {
  if (typeof text !== 'string') {
    throw new HelmJsonError('JSON input must be a string')
  }
  try {
    return parse(text)
  } catch {
    throw new HelmJsonError('Invalid JSON')
  }
}

export function stringifyJson(value: unknown): string {
  try {
    const encoded = stringify(value)
    if (encoded === undefined) {
      throw new HelmJsonError('Value cannot be represented as JSON')
    }
    return encoded
  } catch (error) {
    throw codecError(error)
  }
}

export function parseU64(value: unknown, label = 'value'): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n || value > MAX_U64) {
      throw new HelmJsonError(`${label} must be an unsigned 64-bit integer`)
    }
    return value
  }
  if (!isLosslessNumber(value)) {
    throw new HelmJsonError(`${label} must be an unsigned 64-bit integer`)
  }

  const token = value.toString()
  if (token.length > 20 || !/^(0|[1-9][0-9]*)$/.test(token)) {
    throw new HelmJsonError(`${label} must be an unsigned 64-bit integer`)
  }
  const parsed = BigInt(token)
  if (parsed > MAX_U64) {
    throw new HelmJsonError(`${label} must be an unsigned 64-bit integer`)
  }
  return parsed
}

function encodeU64(value: bigint, label: string): bigint {
  return parseU64(value, label)
}

export function decodeOutputId(value: unknown, label = 'output id'): OutputId {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['tx_hash', 'index'], label)
  if (typeof value.tx_hash !== 'string') {
    throw new HelmJsonError(`${label}.tx_hash must be hexadecimal`)
  }
  return {
    tx_hash: encodeWireHex(value.tx_hash, 32, `${label}.tx_hash`),
    index: decodeU8(value.index, `${label}.index`),
  }
}

export function decodeOutput(value: unknown, label = 'output'): Output {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['version', 'amount', 'data', 'commitment'], label)
  const version = decodeU8(value.version, `${label}.version`)
  if (version !== 1) {
    throw new HelmJsonError(`${label}.version must be 1`)
  }
  if (typeof value.data !== 'string' || typeof value.commitment !== 'string') {
    throw new HelmJsonError(`${label} hexadecimal fields are required`)
  }
  return {
    version: 1,
    amount: parseU64(value.amount, `${label}.amount`),
    data: encodeWireHex(value.data, 32, `${label}.data`),
    commitment: encodeWireHex(value.commitment, 32, `${label}.commitment`),
  }
}

export function decodeInput(value: unknown, label = 'input'): Input {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['output_id', 'public_key', 'witness', 'signature'], label)
  if (typeof value.public_key !== 'string' || typeof value.witness !== 'string' || typeof value.signature !== 'string') {
    throw new HelmJsonError(`${label} hexadecimal fields are required`)
  }
  return {
    output_id: decodeOutputId(value.output_id, `${label}.output_id`),
    public_key: encodeWireHex(value.public_key, 32, `${label}.public_key`),
    witness: encodeWireBytes(value.witness, `${label}.witness`),
    signature: encodeWireHex(value.signature, 64, `${label}.signature`),
  }
}

export function decodeWalletOutput(
  value: unknown,
  label = 'wallet output',
): WalletOutput {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['version', 'amount', 'data', 'commitment'], label)
  const version = decodeU8(value.version, `${label}.version`)
  if (version === 0) {
    throw new HelmJsonError(`${label}.version must be a nonzero unsigned byte`)
  }
  if (typeof value.data !== 'string' || typeof value.commitment !== 'string') {
    throw new HelmJsonError(`${label} hexadecimal fields are required`)
  }
  return {
    version,
    amount: parseU64(value.amount, `${label}.amount`),
    data: encodeWireHex(value.data, 32, `${label}.data`),
    commitment: encodeWireHex(value.commitment, 32, `${label}.commitment`),
  }
}

export function decodeWalletOutputEntry(
  value: unknown,
  label = 'wallet output entry',
): WalletOutputEntry {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(
    value,
    ['id', 'output', 'spent_in_mempool', 'pending'],
    label,
  )
  if (
    typeof value.spent_in_mempool !== 'boolean' ||
    typeof value.pending !== 'boolean'
  ) {
    throw new HelmJsonError(`${label} spend state must be boolean`)
  }
  return {
    id: decodeOutputId(value.id, `${label}.id`),
    output: decodeWalletOutput(value.output, `${label}.output`),
    spent_in_mempool: value.spent_in_mempool,
    pending: value.pending,
  }
}

function decodeUtxoCursor(value: unknown, label: string): string | null {
  if (value === null) {
    return null
  }
  if (typeof value !== 'string' || !isValidUtxoCursor(value)) {
    throw new HelmJsonError(`${label} must be a canonical output cursor`)
  }
  return value
}

export function decodeUtxoPage(
  value: unknown,
  label = 'utxo page',
): UtxoPage {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['items', 'next_cursor'], label)
  if (!Array.isArray(value.items)) {
    throw new HelmJsonError(`${label}.items must be an array`)
  }
  return {
    items: value.items.map((entry, index) =>
      decodeWalletOutputEntry(entry, `${label}.items[${index}]`),
    ),
    next_cursor: decodeUtxoCursor(
      value.next_cursor,
      `${label}.next_cursor`,
    ),
  }
}

export function parseUtxoPage(text: string): UtxoPage {
  return decodeUtxoPage(parseJson(text))
}


export function decodeTransaction(value: unknown, label = 'transaction'): Transaction {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['inputs', 'outputs'], label)
  if (!Array.isArray(value.inputs) || !Array.isArray(value.outputs)) {
    throw new HelmJsonError(`${label} inputs and outputs must be arrays`)
  }
  return {
    inputs: value.inputs.map((input, index) => decodeInput(input, `${label}.inputs[${index}]`)),
    outputs: value.outputs.map((output, index) => decodeOutput(output, `${label}.outputs[${index}]`)),
  }
}

export function decodeOrdinaryTransaction(
  value: unknown,
  label = 'transaction',
): OrdinaryTransaction {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['inputs', 'outputs'], label)
  if (!Array.isArray(value.inputs) || !Array.isArray(value.outputs)) {
    throw new HelmJsonError(`${label} inputs and outputs must be arrays`)
  }
  return {
    inputs: value.inputs.map((input, index) =>
      decodeInput(input, `${label}.inputs[${index}]`),
    ),
    outputs: value.outputs.map((output, index) =>
      decodeWalletOutput(output, `${label}.outputs[${index}]`),
    ),
  }
}

export function decodeMempoolEntry(
  value: unknown,
  label = 'mempool entry',
): MempoolEntry {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['transaction', 'fee'], label)
  return {
    transaction: decodeOrdinaryTransaction(
      value.transaction,
      `${label}.transaction`,
    ),
    fee: parseU64(value.fee, `${label}.fee`),
  }
}

export function parseMempoolEntries(text: string): MempoolEntry[] {
  const value = parseJson(text)
  if (!Array.isArray(value)) {
    throw new HelmJsonError('mempool response must be an array')
  }
  return value.map((entry, index) =>
    decodeMempoolEntry(entry, `mempool entry ${index}`),
  )
}

export function parseTransaction(text: string): Transaction {
  return decodeTransaction(parseJson(text))
}

function encodeDomainId(value: OutputId, label: string): OutputId {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['tx_hash', 'index'], label)
  return {
    tx_hash: encodeWireHex(value.tx_hash, 32, `${label}.tx_hash`),
    index: decodeDomainU8(value.index, `${label}.index`),
  }
}

function encodeDomainOutput(value: Output, label: string): Output {
  if (!isRecord(value)) {
    throw new HelmJsonError(`${label} must be an object`)
  }
  assertExactKeys(value, ['version', 'amount', 'data', 'commitment'], label)
  if (value.version !== 1) {
    throw new HelmJsonError(`${label}.version must be 1`)
  }
  return {
    version: 1,
    amount: encodeU64(value.amount, `${label}.amount`),
    data: encodeWireHex(value.data, 32, `${label}.data`),
    commitment: encodeWireHex(value.commitment, 32, `${label}.commitment`),
  }
}

export function stringifyTransaction(value: Transaction): string {
  if (!isRecord(value) || !Array.isArray(value.inputs) || !Array.isArray(value.outputs)) {
    throw new HelmJsonError('transaction must contain input and output arrays')
  }
  assertExactKeys(value, ['inputs', 'outputs'], 'transaction')
  return stringifyJson({
    inputs: value.inputs.map((input, index) => {
      if (!isRecord(input)) {
        throw new HelmJsonError(`inputs[${index}] must be an object`)
      }
      assertExactKeys(
        input,
        ['output_id', 'public_key', 'witness', 'signature'],
        `inputs[${index}]`,
      )
      return {
        output_id: encodeDomainId(input.output_id, `inputs[${index}].output_id`),
        public_key: encodeWireHex(input.public_key, 32, `inputs[${index}].public_key`),
        witness: encodeWireBytes(input.witness, `inputs[${index}].witness`),
        signature: encodeWireHex(input.signature, 64, `inputs[${index}].signature`),
      }
    }),
    outputs: value.outputs.map((output, index) => encodeDomainOutput(output, `outputs[${index}]`)),
  })
}
