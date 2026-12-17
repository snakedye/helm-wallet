import { canonicalize } from 'json-canonicalize'
import { sha256 } from '@noble/hashes/sha2.js'

import { MAX_U64, assertHex, toHex } from './hex'
import {
  PaymentError,
  normalizeNodeProfile,
} from './profile'
import type {
  Amount,
  BoundNodeProfile,
  Hex32,
  NodeProfile,
  Output,
  OutputEntry,
  OutputId,
} from './types'

export const PLAN_FINGERPRINT_VERSION = 'helm-wallet-plan/v2'

export interface FingerprintOutput {
  version: 1
  amount: string
  data: Hex32
  commitment: Hex32
}

export interface FingerprintInput {
  id: OutputId
  output: FingerprintOutput
}

export interface FingerprintPayload {
  version: typeof PLAN_FINGERPRINT_VERSION
  accountId: string
  senderAddress: Hex32
  nodeProfile: BoundNodeProfile
  recipient: Hex32
  amount: string
  fee: string
  inputs: FingerprintInput[]
  outputs: FingerprintOutput[]
  sighash: Hex32
}

export interface FingerprintPlanComponents {
  accountId: string
  senderAddress: Hex32
  nodeProfile: NodeProfile
  recipient: Hex32
  amount: Amount
  fee?: Amount
  selectedUtxos: readonly OutputEntry[]
  outputs: readonly Output[]
  sighash: Uint8Array | Hex32
}

const DECIMAL_U64 = /^(0|[1-9][0-9]*)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fingerprintError(message: string): PaymentError {
  return new PaymentError(message, 'INVALID_FINGERPRINT')
}

function normalizeHex32(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string') {
    throw fingerprintError(`${label} must be 32 bytes of hexadecimal`)
  }
  try {
    return assertHex(value, 32, label)
  } catch {
    throw fingerprintError(`${label} must be 32 bytes of hexadecimal`)
  }
}

function normalizeDecimal(
  value: unknown,
  label: string,
  allowZero: boolean,
): string {
  if (typeof value !== 'string' || !DECIMAL_U64.test(value)) {
    throw fingerprintError(`${label} must be a decimal unsigned 64-bit integer`)
  }
  const amount = BigInt(value)
  if (amount > MAX_U64 || (!allowZero && amount === 0n)) {
    throw fingerprintError(`${label} is outside the allowed range`)
  }
  return value
}

function normalizeIndex(value: unknown, label: string): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 255) {
    throw fingerprintError(`${label} must be an unsigned byte`)
  }
  return value as number
}

function normalizeOutputId(value: unknown, label: string): OutputId {
  if (!isRecord(value)) {
    throw fingerprintError(`${label} must be an object`)
  }
  return {
    tx_hash: normalizeHex32(value.tx_hash, `${label}.tx_hash`),
    index: normalizeIndex(value.index, `${label}.index`),
  }
}

function normalizeFingerprintOutput(value: unknown, label: string): FingerprintOutput {
  if (!isRecord(value)) {
    throw fingerprintError(`${label} must be an object`)
  }
  if (value.version !== 1) {
    throw fingerprintError(`${label}.version must be 1`)
  }
  return {
    version: 1,
    amount: normalizeDecimal(value.amount, `${label}.amount`, true),
    data: normalizeHex32(value.data, `${label}.data`),
    commitment: normalizeHex32(value.commitment, `${label}.commitment`),
  }
}

function normalizeFingerprintInput(value: unknown, label: string): FingerprintInput {
  if (!isRecord(value)) {
    throw fingerprintError(`${label} must be an object`)
  }
  return {
    id: normalizeOutputId(value.id, `${label}.id`),
    output: normalizeFingerprintOutput(value.output, `${label}.output`),
  }
}

function normalizeBoundProfile(value: unknown): BoundNodeProfile {
  const profile = normalizeNodeProfile(value as NodeProfile)
  const network = profile.network
  if (network === undefined) {
    throw fingerprintError(
      'fingerprint node profile must include a confirmed network binding',
    )
  }
  return { ...profile, network }
}

function normalizeFingerprintPayload(value: FingerprintPayload): FingerprintPayload {
  const raw: unknown = value
  if (!isRecord(raw)) {
    throw fingerprintError('fingerprint payload must be an object')
  }
  if (raw.version !== PLAN_FINGERPRINT_VERSION) {
    throw fingerprintError(`fingerprint version must be ${PLAN_FINGERPRINT_VERSION}`)
  }
  if (typeof raw.accountId !== 'string' || raw.accountId.trim().length === 0) {
    throw fingerprintError('fingerprint account id must be a non-empty string')
  }
  if (!Array.isArray(raw.inputs) || !Array.isArray(raw.outputs)) {
    throw fingerprintError('fingerprint inputs and outputs must be arrays')
  }

  return {
    version: PLAN_FINGERPRINT_VERSION,
    accountId: raw.accountId,
    senderAddress: normalizeHex32(raw.senderAddress, 'sender address'),
    nodeProfile: normalizeBoundProfile(raw.nodeProfile),
    recipient: normalizeHex32(raw.recipient, 'recipient'),
    amount: normalizeDecimal(raw.amount, 'payment amount', false),
    fee: normalizeDecimal(raw.fee, 'fee', true),
    inputs: raw.inputs.map((input, index) =>
      normalizeFingerprintInput(input, `inputs[${index}]`),
    ),
    outputs: raw.outputs.map((output, index) =>
      normalizeFingerprintOutput(output, `outputs[${index}]`),
    ),
    sighash: normalizeHex32(raw.sighash, 'sighash'),
  }
}

function domainAmount(value: unknown, label: string): string {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw fingerprintError(`${label} must be an unsigned 64-bit integer`)
  }
  return value.toString()
}

function domainOutput(value: unknown, label: string): FingerprintOutput {
  if (!isRecord(value)) {
    throw fingerprintError(`${label} must be an object`)
  }
  if (value.version !== 1) {
    throw fingerprintError(`${label}.version must be 1`)
  }
  return {
    version: 1,
    amount: domainAmount(value.amount, `${label}.amount`),
    data: normalizeHex32(value.data, `${label}.data`),
    commitment: normalizeHex32(value.commitment, `${label}.commitment`),
  }
}

/**
 * Builds the exact ch. 6.1 payload from already-planned values. Every
 * hexadecimal field is normalized to lowercase without a 0x prefix.
 */
export function createFingerprintPayload(
  components: FingerprintPlanComponents,
): FingerprintPayload {
  const raw: unknown = components
  if (!isRecord(raw)) {
    throw fingerprintError('fingerprint components must be an object')
  }
  if (!Array.isArray(raw.selectedUtxos) || !Array.isArray(raw.outputs)) {
    throw fingerprintError('fingerprint components must contain UTXO and output arrays')
  }

  const sighash =
    components.sighash instanceof Uint8Array
      ? toHex(components.sighash)
      : components.sighash

  const nodeProfile = normalizeBoundProfile(components.nodeProfile)
  const payload: FingerprintPayload = {
    version: PLAN_FINGERPRINT_VERSION,
    accountId: components.accountId,
    senderAddress: components.senderAddress,
    nodeProfile,
    recipient: components.recipient,
    amount: domainAmount(components.amount, 'payment amount'),
    fee: domainAmount(components.fee ?? 0n, 'fee'),
    inputs: components.selectedUtxos.map((entry, index) => {
      if (!isRecord(entry)) {
        throw fingerprintError(`inputs[${index}] must be an object`)
      }
      return {
        id: normalizeOutputId(entry.id, `inputs[${index}].id`),
        output: domainOutput(entry.output, `inputs[${index}].output`),
      }
    }),
    outputs: components.outputs.map((output, index) =>
      domainOutput(output, `outputs[${index}]`),
    ),
    sighash,
  }

  return normalizeFingerprintPayload(payload)
}

function canonicalFingerprintJson(payload: FingerprintPayload): string {
  const normalized = normalizeFingerprintPayload(payload)
  try {
    return canonicalize(normalized)
  } catch {
    throw fingerprintError('fingerprint payload could not be canonicalized')
  }
}

/**
 * Synchronous SHA-256 companion used by `planPayment`, which must return a
 * completed `TransactionPlan`. It hashes the same RFC 8785 canonical bytes as
 * `planFingerprint`.
 */
export function planFingerprintSync(payload: FingerprintPayload): Hex32 {
  const bytes = new TextEncoder().encode(canonicalFingerprintJson(payload))
  return toHex(sha256(bytes))
}

/** SHA-256 over the UTF-8 RFC 8785 canonical fingerprint payload. */
export async function planFingerprint(payload: FingerprintPayload): Promise<Hex32> {
  const canonical = canonicalFingerprintJson(payload)
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new PaymentError('Web Crypto SHA-256 is unavailable', 'CRYPTO_UNAVAILABLE')
  }

  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  return toHex(new Uint8Array(digest))
}
