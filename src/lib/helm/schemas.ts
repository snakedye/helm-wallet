import { isLosslessNumber } from 'lossless-json'

import {
  HelmIncompatibleResponseError,
  sanitizeNodeErrorText,
} from './errors'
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

/** Canonical operational status reported by the pinned node's `/info`. */
export type NodeStatus = 'ok' | 'quarantined'

export interface NodeInfo {
  status: NodeStatus
  syncing: boolean
  tip_hash: Hex32
  tip_height: bigint
  available_supply: bigint
  public_key: Hex32
  peers: string[]
  cummulative_difficulty: Hex32
}

export interface RevisedNodeInfo {
  status: 'ok'
  syncing: boolean
  tip_hash: Hex32
  tip_height: bigint
  profile: string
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

export const REVISED_PILOT_BINDING: Readonly<NetworkBinding> = Object.freeze({
  networkId: '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
  genesisHash: 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
})

type JsonRecord = Record<string, unknown>

const MAX_U16 = 65535n
const MAX_U32 = 4294967295n
const MAX_U128 = (1n << 128n) - 1n
const MAX_WORK_DIGITS = 128
const NODE_INFO_KEYS = [
  'status',
  'syncing',
  'tip_hash',
  'tip_height',
  'available_supply',
  'public_key',
  'peers',
  'cummulative_difficulty',
] as const
const REVISED_NODE_INFO_KEYS = [
  'status',
  'syncing',
  'tip_hash',
  'tip_height',
  'profile',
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
] as const
const TRANSACTION_SETTLEMENT_KEYS = [
  'tx_hash',
  'canonical',
  'block_hash',
  'confirmations',
  'credited_work',
  'included_height',
] as const
const TRANSACTION_STATUS_KEYS = [
  'tx_hash',
  'status',
  'confirmations',
  'block_hash',
  'height',
  'fee',
  'vsize',
] as const
const FEE_ESTIMATE_KEYS = [
  'mempool_size',
  'mempool_vsize',
  'min_fee_rate',
  'median_fee_rate',
  'max_fee_rate',
  'suggested_fee_rate',
  'suggested_fee',
] as const
const NODE_ERROR_KEYS = ['code', 'message', 'details', 'request_id'] as const
const TRANSACTION_STATUS_CODES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'orphaned',
  'unknown',
])

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertExactKeys(
  value: JsonRecord,
  keys: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw new HelmIncompatibleResponseError(
      `${label} has missing or unexpected fields`,
    )
  }
}

function incompatible(label: string, error: unknown): HelmIncompatibleResponseError {
  return new HelmIncompatibleResponseError(
    `${label} does not match the pinned Helm node API`,
    { cause: error },
  )
}

function decodeObject(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) {
    throw new HelmIncompatibleResponseError(`${label} must be an object`)
  }
  return value
}

function decodeHash(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string') {
    throw new HelmIncompatibleResponseError(
      `${label} must be a 32-byte hexadecimal value`,
    )
  }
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

function decodeBoundedInteger(
  value: unknown,
  label: string,
  maximum: bigint,
  description: string,
): number {
  let parsed: bigint
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new HelmIncompatibleResponseError(`${label} must be ${description}`)
    }
    parsed = BigInt(value)
  } else {
    parsed = decodeU64(value, label)
  }

  if (parsed < 0n || parsed > maximum) {
    throw new HelmIncompatibleResponseError(`${label} must be ${description}`)
  }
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
    throw new HelmIncompatibleResponseError(
      `${label} must be a canonical unsigned decimal string of at most ${maxDigits} digits`,
    )
  }

  const parsed = BigInt(value)
  if (maximum !== undefined && parsed > maximum) {
    throw new HelmIncompatibleResponseError(`${label} is out of range`)
  }
  return parsed
}

function decodeU16(value: unknown, label: string): number {
  return decodeBoundedInteger(value, label, MAX_U16, 'an unsigned 16-bit integer')
}

function decodeU32(value: unknown, label: string): number {
  return decodeBoundedInteger(
    value,
    label,
    MAX_U32,
    'an unsigned 32-bit integer',
  )
}

function decodePeers(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((peer) => typeof peer !== 'string')) {
    throw new HelmIncompatibleResponseError('peers must be an array of strings')
  }
  return [...value]
}

function decodeBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new HelmIncompatibleResponseError(`${label} must be a boolean`)
  }
  return value
}

function decodeOptionalHash(value: unknown, label: string): Hex32 | null {
  return value === null ? null : decodeHash(value, label)
}

function decodeOptionalU32(value: unknown, label: string): number | null {
  return value === null ? null : decodeU32(value, label)
}

function decodeOptionalU64(value: unknown, label: string): bigint | null {
  return value === null ? null : decodeU64(value, label)
}

function decodeUsize(value: unknown, label: string): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new HelmIncompatibleResponseError(
        `${label} must be a non-negative integer`,
      )
    }
    return value
  }
  const parsed = decodeU64(value, label)
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new HelmIncompatibleResponseError(
      `${label} must be a non-negative safe integer`,
    )
  }
  return Number(parsed)
}

function decodeRate(value: unknown, label: string): number {
  let parsed: number
  if (isLosslessNumber(value)) {
    const token = value.toString()
    if (
      !/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/u.test(token)
    ) {
      throw new HelmIncompatibleResponseError(
        `${label} must be a non-negative finite number`,
      )
    }
    parsed = Number(token)
  } else if (typeof value === 'number') {
    parsed = value
  } else {
    throw new HelmIncompatibleResponseError(
      `${label} must be a non-negative finite number`,
    )
  }

  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new HelmIncompatibleResponseError(
      `${label} must be a non-negative finite number`,
    )
  }
  return parsed
}

function decodeByte(value: unknown, index: number): number {
  if (isLosslessNumber(value)) {
    const token = value.toString()
    if (token.length > 3 || !/^(0|[1-9][0-9]*)$/.test(token)) {
      throw new HelmIncompatibleResponseError(
        `transaction hash byte ${index} must be an unsigned byte`,
      )
    }
    const parsed = Number(token)
    if (parsed > 255) {
      throw new HelmIncompatibleResponseError(
        `transaction hash byte ${index} must be an unsigned byte`,
      )
    }
    return parsed
  }

  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255) {
    return value
  }

  throw new HelmIncompatibleResponseError(
    `transaction hash byte ${index} must be an unsigned byte`,
  )
}

function decodeNodeStatus(value: unknown): NodeStatus {
  if (value !== 'ok' && value !== 'quarantined') {
    throw new HelmIncompatibleResponseError(
      'NodeInfo.status must be ok or quarantined',
    )
  }
  return value
}

export function decodeNodeInfo(value: unknown): NodeInfo {
  const record = decodeObject(value, 'NodeInfo')
  assertExactKeys(record, NODE_INFO_KEYS, 'NodeInfo')
  return {
    status: decodeNodeStatus(record.status),
    syncing: decodeBoolean(record.syncing, 'NodeInfo.syncing'),
    tip_hash: decodeHash(record.tip_hash, 'NodeInfo.tip_hash'),
    tip_height: decodeU64(record.tip_height, 'NodeInfo.tip_height'),
    available_supply: decodeU64(
      record.available_supply,
      'NodeInfo.available_supply',
    ),
    public_key: decodeHash(record.public_key, 'NodeInfo.public_key'),
    peers: decodePeers(record.peers),
    cummulative_difficulty: decodeHash(
      record.cummulative_difficulty,
      'NodeInfo.cummulative_difficulty',
    ),
  }
}

export function parseNodeInfo(text: string): NodeInfo {
  try {
    return decodeNodeInfo(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('NodeInfo response', error)
  }
}

export function decodeRevisedNodeInfo(value: unknown): RevisedNodeInfo {
  const record = decodeObject(value, 'RevisedNodeInfo')
  assertExactKeys(record, REVISED_NODE_INFO_KEYS, 'RevisedNodeInfo')
  if (record.status !== 'ok') {
    throw new HelmIncompatibleResponseError('RevisedNodeInfo.status must be ok')
  }
  if (typeof record.profile !== 'string' || record.profile.length === 0) {
    throw new HelmIncompatibleResponseError('RevisedNodeInfo.profile must be a nonempty string')
  }

  return {
    status: record.status,
    syncing: decodeBoolean(record.syncing, 'RevisedNodeInfo.syncing'),
    tip_hash: decodeHash(record.tip_hash, 'RevisedNodeInfo.tip_hash'),
    tip_height: decodeU64(record.tip_height, 'RevisedNodeInfo.tip_height'),
    profile: record.profile,
    network_id: decodeHash(record.network_id, 'RevisedNodeInfo.network_id'),
    genesis_hash: decodeHash(record.genesis_hash, 'RevisedNodeInfo.genesis_hash'),
    initial_supply: decodeDecimal(record.initial_supply, 'RevisedNodeInfo.initial_supply', 20, MAX_U64),
    cumulative_work: decodeDecimal(record.cumulative_work, 'RevisedNodeInfo.cumulative_work', MAX_WORK_DIGITS),
    tip_solved_difficulty: decodeU16(record.tip_solved_difficulty, 'RevisedNodeInfo.tip_solved_difficulty'),
    tip_announced_difficulty: decodeU16(record.tip_announced_difficulty, 'RevisedNodeInfo.tip_announced_difficulty'),
    locked_supply: decodeDecimal(record.locked_supply, 'RevisedNodeInfo.locked_supply', 20, MAX_U64),
    outside_pool: decodeDecimal(record.outside_pool, 'RevisedNodeInfo.outside_pool', 20, MAX_U64),
    historical_available_supply: decodeDecimal(
      record.historical_available_supply,
      'RevisedNodeInfo.historical_available_supply',
      39,
      MAX_U128,
    ),
    public_key: decodeHash(record.public_key, 'RevisedNodeInfo.public_key'),
    peers: decodePeers(record.peers),
  }
}

export function parseRevisedNodeInfo(text: string): RevisedNodeInfo {
  try {
    return decodeRevisedNodeInfo(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('RevisedNodeInfo response', error)
  }
}

export function decodeTransactionSettlement(value: unknown): TransactionSettlement {
  const record = decodeObject(value, 'TransactionSettlement')
  assertExactKeys(record, TRANSACTION_SETTLEMENT_KEYS, 'TransactionSettlement')

  const settlement: TransactionSettlement = {
    tx_hash: decodeHash(record.tx_hash, 'TransactionSettlement.tx_hash'),
    canonical: decodeBoolean(record.canonical, 'TransactionSettlement.canonical'),
    block_hash: decodeOptionalHash(record.block_hash, 'TransactionSettlement.block_hash'),
    confirmations: decodeU64(record.confirmations, 'TransactionSettlement.confirmations'),
    credited_work: decodeDecimal(record.credited_work, 'TransactionSettlement.credited_work', MAX_WORK_DIGITS),
    included_height: decodeOptionalU32(record.included_height, 'TransactionSettlement.included_height'),
  }

  const hasBlock = settlement.block_hash !== null
  if (hasBlock !== (settlement.included_height !== null)) {
    throw new HelmIncompatibleResponseError(
      'TransactionSettlement must include both block hash and height or neither',
    )
  }
  if (settlement.canonical && (!hasBlock || settlement.confirmations === 0n)) {
    throw new HelmIncompatibleResponseError(
      'Canonical settlement requires a block and at least one confirmation',
    )
  }
  if (!settlement.canonical && (settlement.confirmations !== 0n || settlement.credited_work !== 0n)) {
    throw new HelmIncompatibleResponseError(
      'Noncanonical settlement must have zero confirmations and credited work',
    )
  }

  return settlement
}

export function parseTransactionSettlement(text: string): TransactionSettlement {
  try {
    return decodeTransactionSettlement(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('TransactionSettlement response', error)
  }
}

/**
 * Decodes the pinned node's transaction-submission success body: exactly 32
 * JSON byte values. Amounts never appear in this response.
 */
export function parseTransactionHashBytes(text: string): Hex32 {
  try {
    const value = parseJson(text)
    if (!Array.isArray(value) || value.length !== 32) {
      throw new HelmIncompatibleResponseError(
        'transaction acceptance response must contain exactly 32 bytes',
      )
    }
    const bytes = Uint8Array.from(value.map(decodeByte))
    return toHex(bytes)
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('transaction acceptance response', error)
  }
}

export function decodeTransactionStatus(value: unknown): TransactionStatus {
  const record = decodeObject(value, 'TransactionStatus')
  assertExactKeys(record, TRANSACTION_STATUS_KEYS, 'TransactionStatus')
  if (
    typeof record.status !== 'string' ||
    !TRANSACTION_STATUS_CODES.has(record.status)
  ) {
    throw new HelmIncompatibleResponseError(
      'TransactionStatus.status is not a canonical status',
    )
  }
  return {
    tx_hash: decodeHash(record.tx_hash, 'TransactionStatus.tx_hash'),
    status: record.status as TransactionStatusCode,
    confirmations: decodeU64(
      record.confirmations,
      'TransactionStatus.confirmations',
    ),
    block_hash: decodeOptionalHash(
      record.block_hash,
      'TransactionStatus.block_hash',
    ),
    height: decodeOptionalU32(record.height, 'TransactionStatus.height'),
    fee: decodeOptionalU64(record.fee, 'TransactionStatus.fee'),
    vsize: decodeOptionalU64(record.vsize, 'TransactionStatus.vsize'),
  }
}

export function parseTransactionStatus(text: string): TransactionStatus {
  try {
    return decodeTransactionStatus(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('TransactionStatus response', error)
  }
}

export function decodeFeeEstimate(value: unknown): FeeEstimate {
  const record = decodeObject(value, 'FeeEstimate')
  assertExactKeys(record, FEE_ESTIMATE_KEYS, 'FeeEstimate')
  return {
    mempool_size: decodeUsize(record.mempool_size, 'FeeEstimate.mempool_size'),
    mempool_vsize: decodeU64(
      record.mempool_vsize,
      'FeeEstimate.mempool_vsize',
    ),
    min_fee_rate: decodeRate(record.min_fee_rate, 'FeeEstimate.min_fee_rate'),
    median_fee_rate: decodeRate(
      record.median_fee_rate,
      'FeeEstimate.median_fee_rate',
    ),
    max_fee_rate: decodeRate(record.max_fee_rate, 'FeeEstimate.max_fee_rate'),
    suggested_fee_rate: decodeRate(
      record.suggested_fee_rate,
      'FeeEstimate.suggested_fee_rate',
    ),
    suggested_fee: decodeOptionalU64(
      record.suggested_fee,
      'FeeEstimate.suggested_fee',
    ),
  }
}

export function parseFeeEstimate(text: string): FeeEstimate {
  try {
    return decodeFeeEstimate(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('FeeEstimate response', error)
  }
}

/** The flat error body returned by every failed node request. */
export interface NodeErrorEnvelope {
  code: string
  message: string
  details: unknown
  requestId: string
}

export function decodeNodeErrorEnvelope(value: unknown): NodeErrorEnvelope {
  const record = decodeObject(value, 'node error')
  const allowed = new Set<string>(NODE_ERROR_KEYS)
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new HelmIncompatibleResponseError(
        'node error has missing or unexpected fields',
      )
    }
  }
  if (
    typeof record.code !== 'string' ||
    record.code.length === 0 ||
    record.code.length > 128
  ) {
    throw new HelmIncompatibleResponseError(
      'node error.code must be a bounded string',
    )
  }
  if (typeof record.message !== 'string') {
    throw new HelmIncompatibleResponseError('node error.message must be a string')
  }
  const requestId = record.request_id ?? ''
  if (typeof requestId !== 'string' || requestId.length > 256) {
    throw new HelmIncompatibleResponseError(
      'node error.request_id must be a bounded string',
    )
  }
  return {
    code: record.code,
    message: sanitizeNodeErrorText(record.message),
    details: record.details ?? null,
    requestId,
  }
}

export function parseNodeErrorEnvelope(text: string): NodeErrorEnvelope {
  try {
    return decodeNodeErrorEnvelope(parseJson(text))
  } catch (error) {
    throw error instanceof HelmIncompatibleResponseError
      ? error
      : incompatible('node error response', error)
  }
}
