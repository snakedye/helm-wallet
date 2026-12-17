import { exactKeys, isRecord } from '../isRecord'
import { isLosslessNumber, parse, stringify } from 'lossless-json'

import { HexError, MAX_U64, assertWireBytes, assertWireHex } from './hex'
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
function fail(message: string): never {
  throw new HelmJsonError(message)
}

function asRecord(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) fail(`${label} must be an object`)
  return value
}
function assertExactKeys(
  value: JsonRecord,
  keys: readonly string[],
  label: string,
): void {
  if (!exactKeys(value, keys)) fail(`${label} has unexpected or missing fields`)
}
function codecError(error: unknown): HelmJsonError {
  if (error instanceof HelmJsonError) return error
  if (error instanceof HexError) return new HelmJsonError(error.message)
  return new HelmJsonError('Invalid Helm JSON value')
}
function encodeWire(
  value: string,
  label: string,
  sizeBytes?: number,
  bytes = false,
): string {
  try {
    return bytes
      ? assertWireBytes(value, label)
      : assertWireHex(value, sizeBytes, label)
  } catch (error) {
    throw codecError(error)
  }
}
function decodeU8(value: unknown, label: string): number {
  if (isLosslessNumber(value)) {
    const token = value.toString()
    if (/^(0|[1-9][0-9]*)$/.test(token)) {
      const parsed = Number(token)
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 255)
        return parsed
    }
  }
  fail(`${label} must be an unsigned byte`)
}
function decodeDomainU8(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 255)
    fail(`${label} must be an unsigned byte`)
  return value
}

export function parseJson(text: string): unknown {
  if (typeof text !== 'string') fail('JSON input must be a string')
  try {
    return parse(text)
  } catch {
    fail('Invalid JSON')
  }
}
export function stringifyJson(value: unknown): string {
  try {
    const encoded = stringify(value)
    if (encoded === undefined) fail('Value cannot be represented as JSON')
    return encoded
  } catch (error) {
    throw codecError(error)
  }
}
export function parseU64(value: unknown, label = 'value'): bigint {
  const invalid = `${label} must be an unsigned 64-bit integer`
  if (typeof value === 'bigint') {
    if (value < 0n || value > MAX_U64) fail(invalid)
    return value
  }
  if (!isLosslessNumber(value)) fail(invalid)
  const token = value.toString()
  if (token.length > 20 || !/^(0|[1-9][0-9]*)$/.test(token)) fail(invalid)
  const parsed = BigInt(token)
  if (parsed > MAX_U64) fail(invalid)
  return parsed
}

export function decodeOutputId(value: unknown, label = 'output id'): OutputId {
  const record = asRecord(value, label)
  assertExactKeys(record, ['tx_hash', 'index'], label)
  if (typeof record.tx_hash !== 'string')
    fail(`${label}.tx_hash must be hexadecimal`)
  return {
    tx_hash: encodeWire(record.tx_hash, `${label}.tx_hash`, 32),
    index: decodeU8(record.index, `${label}.index`),
  }
}
function decodeOutputFields(value: unknown, label: string): WalletOutput {
  const record = asRecord(value, label)
  assertExactKeys(record, ['version', 'amount', 'data', 'commitment'], label)
  const version = decodeU8(record.version, `${label}.version`)
  if (
    typeof record.data !== 'string' ||
    typeof record.commitment !== 'string'
  ) {
    fail(`${label} hexadecimal fields are required`)
  }
  return {
    version,
    amount: parseU64(record.amount, `${label}.amount`),
    data: encodeWire(record.data, `${label}.data`, 32),
    commitment: encodeWire(record.commitment, `${label}.commitment`, 32),
  }
}
export function decodeOutput(value: unknown, label = 'output'): Output {
  const output = decodeOutputFields(value, label)
  if (output.version !== 1) fail(`${label}.version must be 1`)
  return { ...output, version: 1 }
}
export function decodeInput(value: unknown, label = 'input'): Input {
  const record = asRecord(value, label)
  assertExactKeys(
    record,
    ['output_id', 'public_key', 'witness', 'signature'],
    label,
  )
  if (
    typeof record.public_key !== 'string' ||
    typeof record.witness !== 'string' ||
    typeof record.signature !== 'string'
  ) {
    fail(`${label} hexadecimal fields are required`)
  }
  return {
    output_id: decodeOutputId(record.output_id, `${label}.output_id`),
    public_key: encodeWire(record.public_key, `${label}.public_key`, 32),
    witness: encodeWire(record.witness, `${label}.witness`, undefined, true),
    signature: encodeWire(record.signature, `${label}.signature`, 64),
  }
}
export function decodeWalletOutput(
  value: unknown,
  label = 'wallet output',
): WalletOutput {
  const output = decodeOutputFields(value, label)
  if (output.version === 0)
    fail(`${label}.version must be a nonzero unsigned byte`)
  return output
}
export function decodeWalletOutputEntry(
  value: unknown,
  label = 'wallet output entry',
): WalletOutputEntry {
  const record = asRecord(value, label)
  assertExactKeys(
    record,
    ['id', 'output', 'spent_in_mempool', 'pending'],
    label,
  )
  if (
    typeof record.spent_in_mempool !== 'boolean' ||
    typeof record.pending !== 'boolean'
  ) {
    fail(`${label} spend state must be boolean`)
  }
  return {
    id: decodeOutputId(record.id, `${label}.id`),
    output: decodeWalletOutput(record.output, `${label}.output`),
    spent_in_mempool: record.spent_in_mempool,
    pending: record.pending,
  }
}
export function decodeUtxoPage(value: unknown, label = 'utxo page'): UtxoPage {
  const record = asRecord(value, label)
  assertExactKeys(record, ['items', 'next_cursor'], label)
  if (!Array.isArray(record.items)) fail(`${label}.items must be an array`)
  const cursor = record.next_cursor
  if (
    cursor !== null &&
    (typeof cursor !== 'string' || !isValidUtxoCursor(cursor))
  ) {
    fail(`${label}.next_cursor must be a canonical output cursor`)
  }
  return {
    items: record.items.map((entry, i) =>
      decodeWalletOutputEntry(entry, `${label}.items[${i}]`),
    ),
    next_cursor: cursor,
  }
}
export const parseUtxoPage = (text: string): UtxoPage =>
  decodeUtxoPage(parseJson(text))

function decodeTransactionArrays(
  value: unknown,
  label: string,
  outputs: (output: unknown, label: string) => Output | WalletOutput,
) {
  const record = asRecord(value, label)
  assertExactKeys(record, ['inputs', 'outputs'], label)
  if (!Array.isArray(record.inputs) || !Array.isArray(record.outputs)) {
    fail(`${label} inputs and outputs must be arrays`)
  }
  return {
    inputs: record.inputs.map((input, i) =>
      decodeInput(input, `${label}.inputs[${i}]`),
    ),
    outputs: record.outputs.map((output, i) =>
      outputs(output, `${label}.outputs[${i}]`),
    ),
  }
}
export const decodeTransaction = (
  value: unknown,
  label = 'transaction',
): Transaction =>
  decodeTransactionArrays(value, label, decodeOutput) as Transaction
export const decodeOrdinaryTransaction = (
  value: unknown,
  label = 'transaction',
): OrdinaryTransaction =>
  decodeTransactionArrays(
    value,
    label,
    decodeWalletOutput,
  ) as OrdinaryTransaction
export function decodeMempoolEntry(
  value: unknown,
  label = 'mempool entry',
): MempoolEntry {
  const record = asRecord(value, label)
  assertExactKeys(record, ['transaction', 'fee'], label)
  return {
    transaction: decodeOrdinaryTransaction(
      record.transaction,
      `${label}.transaction`,
    ),
    fee: parseU64(record.fee, `${label}.fee`),
  }
}
export function parseMempoolEntries(text: string): MempoolEntry[] {
  const value = parseJson(text)
  if (!Array.isArray(value)) fail('mempool response must be an array')
  return value.map((entry, i) =>
    decodeMempoolEntry(entry, `mempool entry ${i}`),
  )
}
export const parseTransaction = (text: string): Transaction =>
  decodeTransaction(parseJson(text))

function encodeDomainId(value: unknown, label: string): OutputId {
  const record = asRecord(value, label)
  assertExactKeys(record, ['tx_hash', 'index'], label)
  return {
    tx_hash: encodeWire(record.tx_hash as string, `${label}.tx_hash`, 32),
    index: decodeDomainU8(record.index as number, `${label}.index`),
  }
}
function encodeDomainOutput(value: unknown, label: string): Output {
  const record = asRecord(value, label)
  assertExactKeys(record, ['version', 'amount', 'data', 'commitment'], label)
  if (record.version !== 1) fail(`${label}.version must be 1`)
  return {
    version: 1,
    amount: parseU64(record.amount, `${label}.amount`),
    data: encodeWire(record.data as string, `${label}.data`, 32),
    commitment: encodeWire(
      record.commitment as string,
      `${label}.commitment`,
      32,
    ),
  }
}
export function stringifyTransaction(value: Transaction): string {
  if (
    !isRecord(value) ||
    !Array.isArray(value.inputs) ||
    !Array.isArray(value.outputs)
  ) {
    fail('transaction must contain input and output arrays')
  }
  assertExactKeys(value, ['inputs', 'outputs'], 'transaction')
  return stringifyJson({
    inputs: value.inputs.map((input, index) => {
      const label = `inputs[${index}]`
      const record = asRecord(input, label)
      assertExactKeys(
        record,
        ['output_id', 'public_key', 'witness', 'signature'],
        label,
      )
      return {
        output_id: encodeDomainId(record.output_id, `${label}.output_id`),
        public_key: encodeWire(
          record.public_key as string,
          `${label}.public_key`,
          32,
        ),
        witness: encodeWire(
          record.witness as string,
          `${label}.witness`,
          undefined,
          true,
        ),
        signature: encodeWire(
          record.signature as string,
          `${label}.signature`,
          64,
        ),
      }
    }),
    outputs: value.outputs.map((output, i) =>
      encodeDomainOutput(output, `outputs[${i}]`),
    ),
  })
}
