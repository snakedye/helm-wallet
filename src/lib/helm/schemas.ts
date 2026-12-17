import { exactKeys, isRecord } from '../isRecord'
import { isLosslessNumber } from 'lossless-json'

import { HelmIncompatibleResponseError, sanitizeNodeErrorText } from './errors'
import { MAX_U64, assertWireHex, toHex } from './hex'
import { parseJson, parseU64 } from './json'
import type {
  FeeEstimate,
  Hex32,
  NetworkBinding,
  TransactionSettlement,
  TransactionStatus,
  TransactionStatusCode,
} from './types'

export interface RevisedNodeInfo {
  status: 'ok'
  syncing: boolean
  tip_hash: Hex32
  tip_height: bigint
  network_name: string
  network_id: Hex32
  genesis_hash: Hex32
  initial_supply: bigint
  cumulative_work: bigint
  tip_solved_difficulty: number
  tip_announced_difficulty: number
  locked_supply: bigint
  outside_pool: bigint
  historical_available_supply: bigint
  public_key: Hex32
  peers: string[]
}
export const HELM_03_BINDING: Readonly<NetworkBinding> = Object.freeze({
  networkId: '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
  genesisHash:
    '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
})

type JsonRecord = Record<string, unknown>
type Decoder = (value: unknown, label: string) => unknown
const MAX_U16 = 65535n,
  MAX_U32 = 4294967295n
const MAX_U128 = (1n << 128n) - 1n,
  MAX_WORK_DIGITS = 128
const KEYS = {
  info: [
    'status',
    'syncing',
    'tip_hash',
    'tip_height',
    'network_name',
    'network_id',
    'genesis_hash',
    'initial_supply',
    'cumulative_work',
    'tip_solved_difficulty',
    'tip_announced_difficulty',
    'locked_supply',
    'outside_pool',
    'historical_available_supply',
    'public_key',
    'peers',
  ],
  settlement: [
    'tx_hash',
    'canonical',
    'block_hash',
    'confirmations',
    'credited_work',
    'included_height',
  ],
  status: [
    'tx_hash',
    'status',
    'confirmations',
    'block_hash',
    'height',
    'fee',
    'vsize',
  ],
  fee: [
    'mempool_size',
    'mempool_vsize',
    'min_fee_rate',
    'median_fee_rate',
    'max_fee_rate',
    'suggested_fee_rate',
    'suggested_fee',
  ],
  nodeError: ['code', 'message', 'details', 'request_id'],
} as const
const NODE_ERROR_KEYS: ReadonlySet<string> = new Set(KEYS.nodeError)
const STATUS_CODES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'orphaned',
  'unknown',
])
function fail(message: string): never {
  throw new HelmIncompatibleResponseError(message)
}
const incompatible = (
  label: string,
  error: unknown,
): HelmIncompatibleResponseError =>
  new HelmIncompatibleResponseError(
    `${label} does not match the pinned Helm node API`,
    { cause: error },
  )

function responseParser<T>(label: string, decode: (value: unknown) => T) {
  return (text: string): T => {
    try {
      return decode(parseJson(text))
    } catch (error) {
      throw error instanceof HelmIncompatibleResponseError
        ? error
        : incompatible(label, error)
    }
  }
}
function decodeRecord(
  value: unknown,
  label: string,
  keys: readonly string[],
): JsonRecord {
  if (!isRecord(value)) fail(`${label} must be an object`)
  if (!exactKeys(value, keys)) fail(`${label} has missing or unexpected fields`)
  return value
}
function decodeHash(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string')
    fail(`${label} must be a 32-byte hexadecimal value`)
  try {
    return assertWireHex(value, 32, label)
  } catch (error) {
    throw incompatible(
      `${label} must be exactly 64 lowercase hexadecimal characters`,
      error,
    )
  }
}
function decodeU64(value: unknown, label: string): bigint {
  try {
    return parseU64(value, label)
  } catch (error) {
    throw incompatible(`${label} must be an unsigned 64-bit integer`, error)
  }
}
function decodeBounded(
  value: unknown,
  label: string,
  maximum: bigint,
  description: string,
): number {
  let parsed: bigint
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0)
      fail(`${label} must be ${description}`)
    parsed = BigInt(value)
  } else {
    parsed = decodeU64(value, label)
  }
  if (parsed < 0n || parsed > maximum) fail(`${label} must be ${description}`)
  return Number(parsed)
}
function decodeDecimal(
  value: unknown,
  label: string,
  maxDigits: number,
  maximum?: bigint,
): bigint {
  if (
    typeof value !== 'string' ||
    value.length > maxDigits ||
    !/^(0|[1-9][0-9]*)$/u.test(value)
  ) {
    fail(
      `${label} must be a canonical unsigned decimal string of at most ${maxDigits} digits`,
    )
  }
  const parsed = BigInt(value)
  if (maximum !== undefined && parsed > maximum)
    fail(`${label} is out of range`)
  return parsed
}

const dBoolean: Decoder = (value, label) => {
  if (typeof value !== 'boolean') fail(`${label} must be a boolean`)
  return value
}
const dU16: Decoder = (v, l) =>
  decodeBounded(v, l, MAX_U16, 'an unsigned 16-bit integer')
const dU32: Decoder = (v, l) =>
  decodeBounded(v, l, MAX_U32, 'an unsigned 32-bit integer')
const dDecimal =
  (maxDigits: number, maximum?: bigint): Decoder =>
  (v, l) =>
    decodeDecimal(v, l, maxDigits, maximum)
const dOptional =
  (decode: Decoder): Decoder =>
  (v, l) =>
    v === null ? null : decode(v, l)
const dPeers: Decoder = (value) => {
  if (!Array.isArray(value) || value.some((peer) => typeof peer !== 'string'))
    fail('peers must be an array of strings')
  return [...value]
}
const dUsize: Decoder = (value, label) => {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0)
      fail(`${label} must be a non-negative integer`)
    return value
  }
  const parsed = decodeU64(value, label)
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER))
    fail(`${label} must be a non-negative safe integer`)
  return Number(parsed)
}
const dRate: Decoder = (value, label) => {
  const invalid = `${label} must be a non-negative finite number`
  let parsed: number
  if (isLosslessNumber(value)) {
    const token = value.toString()
    if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/u.test(token))
      fail(invalid)
    parsed = Number(token)
  } else if (typeof value === 'number') {
    parsed = value
  } else {
    fail(invalid)
  }
  if (!Number.isFinite(parsed) || parsed < 0) fail(invalid)
  return parsed
}
const decodeFields = (
  record: JsonRecord,
  label: string,
  fields: Record<string, Decoder>,
): JsonRecord =>
  Object.fromEntries(
    Object.entries(fields).map(([key, decode]) => [
      key,
      decode(record[key], `${label}.${key}`),
    ]),
  )
function decodeByte(value: unknown, index: number): number {
  const invalid = `transaction hash byte ${index} must be an unsigned byte`
  if (isLosslessNumber(value)) {
    const token = value.toString()
    if (token.length > 3 || !/^(0|[1-9][0-9]*)$/.test(token)) fail(invalid)
    const parsed = Number(token)
    if (parsed > 255) fail(invalid)
    return parsed
  }
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
  )
    return value
  fail(invalid)
}

export function decodeRevisedNodeInfo(value: unknown): RevisedNodeInfo {
  const label = 'RevisedNodeInfo'
  const record = decodeRecord(value, label, KEYS.info)
  if (record.status !== 'ok') fail(`${label}.status must be ok`)
  if (typeof record.network_name !== 'string')
    fail(`${label}.network_name must be a string`)
  return {
    status: 'ok',
    network_name: record.network_name,
    ...decodeFields(record, label, {
      syncing: dBoolean,
      tip_hash: decodeHash,
      tip_height: decodeU64,
      network_id: decodeHash,
      genesis_hash: decodeHash,
      initial_supply: dDecimal(20, MAX_U64),
      cumulative_work: dDecimal(MAX_WORK_DIGITS),
      tip_solved_difficulty: dU16,
      tip_announced_difficulty: dU16,
      locked_supply: dDecimal(20, MAX_U64),
      outside_pool: dDecimal(20, MAX_U64),
      historical_available_supply: dDecimal(39, MAX_U128),
      public_key: decodeHash,
      peers: dPeers,
    }),
  } as unknown as RevisedNodeInfo
}
export const parseRevisedNodeInfo = responseParser(
  'RevisedNodeInfo response',
  decodeRevisedNodeInfo,
)

export function decodeTransactionSettlement(
  value: unknown,
): TransactionSettlement {
  const label = 'TransactionSettlement'
  const record = decodeRecord(value, label, KEYS.settlement)
  const settlement = decodeFields(record, label, {
    tx_hash: decodeHash,
    canonical: dBoolean,
    block_hash: dOptional(decodeHash),
    confirmations: decodeU64,
    credited_work: dDecimal(MAX_WORK_DIGITS),
    included_height: dOptional(dU32),
  }) as unknown as TransactionSettlement
  const hasBlock = settlement.block_hash !== null
  if (hasBlock !== (settlement.included_height !== null)) {
    fail(
      'TransactionSettlement must include both block hash and height or neither',
    )
  }
  if (settlement.canonical && (!hasBlock || settlement.confirmations === 0n)) {
    fail('Canonical settlement requires a block and at least one confirmation')
  }
  if (
    !settlement.canonical &&
    (settlement.confirmations !== 0n || settlement.credited_work !== 0n)
  ) {
    fail(
      'Noncanonical settlement must have zero confirmations and credited work',
    )
  }
  return settlement
}
export const parseTransactionSettlement = responseParser(
  'TransactionSettlement response',
  decodeTransactionSettlement,
)

/**
 * Decodes the pinned node's transaction-submission success body: exactly 32
 * JSON byte values. Amounts never appear in this response.
 */
export function parseTransactionHashBytes(text: string): Hex32 {
  try {
    const value = parseJson(text)
    if (!Array.isArray(value) || value.length !== 32)
      fail('transaction acceptance response must contain exactly 32 bytes')
    return toHex(Uint8Array.from(value.map(decodeByte)))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('transaction acceptance response', error)
  }
}

export function decodeTransactionStatus(value: unknown): TransactionStatus {
  const label = 'TransactionStatus'
  const record = decodeRecord(value, label, KEYS.status)
  if (typeof record.status !== 'string' || !STATUS_CODES.has(record.status))
    fail(`${label}.status is not a canonical status`)
  return {
    status: record.status as TransactionStatusCode,
    ...decodeFields(record, label, {
      tx_hash: decodeHash,
      confirmations: decodeU64,
      block_hash: dOptional(decodeHash),
      height: dOptional(dU32),
      fee: dOptional(decodeU64),
      vsize: dOptional(decodeU64),
    }),
  } as TransactionStatus
}
export const parseTransactionStatus = responseParser(
  'TransactionStatus response',
  decodeTransactionStatus,
)

export function decodeFeeEstimate(value: unknown): FeeEstimate {
  const label = 'FeeEstimate'
  const record = decodeRecord(value, label, KEYS.fee)
  return decodeFields(record, label, {
    mempool_size: dUsize,
    mempool_vsize: decodeU64,
    min_fee_rate: dRate,
    median_fee_rate: dRate,
    max_fee_rate: dRate,
    suggested_fee_rate: dRate,
    suggested_fee: dOptional(decodeU64),
  }) as unknown as FeeEstimate
}
export const parseFeeEstimate = responseParser(
  'FeeEstimate response',
  decodeFeeEstimate,
)

/** The flat error body returned by every failed node request. */
export interface NodeErrorEnvelope {
  code: string
  message: string
  details: unknown
  requestId: string
}

export function decodeNodeErrorEnvelope(value: unknown): NodeErrorEnvelope {
  if (!isRecord(value)) fail('node error must be an object')
  for (const key of Object.keys(value)) {
    if (!NODE_ERROR_KEYS.has(key))
      fail('node error has missing or unexpected fields')
  }
  if (
    typeof value.code !== 'string' ||
    value.code.length === 0 ||
    value.code.length > 128
  ) {
    fail('node error.code must be a bounded string')
  }
  if (typeof value.message !== 'string')
    fail('node error.message must be a string')
  const requestId = value.request_id ?? ''
  if (typeof requestId !== 'string' || requestId.length > 256)
    fail('node error.request_id must be a bounded string')
  return {
    code: value.code,
    message: sanitizeNodeErrorText(value.message),
    details: value.details ?? null,
    requestId,
  }
}
export const parseNodeErrorEnvelope = responseParser(
  'node error response',
  decodeNodeErrorEnvelope,
)
