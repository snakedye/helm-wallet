import { isRecord } from '../isRecord'
import { canonicalize } from 'json-canonicalize'
import { sha256 } from '@noble/hashes/sha2.js'

import { MAX_U64, assertHex, toHex } from './hex'
import { PaymentError, normalizeNodeProfile } from './profile'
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
function fail(message: string): never {
  throw new PaymentError(message, 'INVALID_FINGERPRINT')
}
function normalizeHex32(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string')
    fail(`${label} must be 32 bytes of hexadecimal`)
  try {
    return assertHex(value, 32, label)
  } catch {
    fail(`${label} must be 32 bytes of hexadecimal`)
  }
}
function normalizeDecimal(
  value: unknown,
  label: string,
  allowZero: boolean,
): string {
  if (typeof value !== 'string' || !DECIMAL_U64.test(value)) {
    fail(`${label} must be a decimal unsigned 64-bit integer`)
  }
  const amount = BigInt(value)
  if (amount > MAX_U64 || (!allowZero && amount === 0n))
    fail(`${label} is outside the allowed range`)
  return value
}
function normalizeOutputId(value: unknown, label: string): OutputId {
  if (!isRecord(value)) fail(`${label} must be an object`)
  const index = value.index
  if (
    !Number.isInteger(index) ||
    (index as number) < 0 ||
    (index as number) > 255
  ) {
    fail(`${label}.index must be an unsigned byte`)
  }
  return {
    tx_hash: normalizeHex32(value.tx_hash, `${label}.tx_hash`),
    index: index as number,
  }
}
function normalizeFingerprintOutput(
  value: unknown,
  label: string,
  amount: (value: unknown, label: string) => string,
): FingerprintOutput {
  if (!isRecord(value)) fail(`${label} must be an object`)
  if (value.version !== 1) fail(`${label}.version must be 1`)
  return {
    version: 1,
    amount: amount(value.amount, `${label}.amount`),
    data: normalizeHex32(value.data, `${label}.data`),
    commitment: normalizeHex32(value.commitment, `${label}.commitment`),
  }
}
function normalizeBoundProfile(value: unknown): BoundNodeProfile {
  const profile = normalizeNodeProfile(value as NodeProfile)
  if (profile.network === undefined)
    fail('fingerprint node profile must include a confirmed network binding')
  return { ...profile, network: profile.network }
}
function normalizeFingerprintPayload(
  value: FingerprintPayload,
): FingerprintPayload {
  const raw: unknown = value
  if (!isRecord(raw)) fail('fingerprint payload must be an object')
  if (raw.version !== PLAN_FINGERPRINT_VERSION)
    fail(`fingerprint version must be ${PLAN_FINGERPRINT_VERSION}`)
  if (typeof raw.accountId !== 'string' || raw.accountId.trim().length === 0) {
    fail('fingerprint account id must be a non-empty string')
  }
  if (!Array.isArray(raw.inputs) || !Array.isArray(raw.outputs))
    fail('fingerprint inputs and outputs must be arrays')
  return {
    version: PLAN_FINGERPRINT_VERSION,
    accountId: raw.accountId,
    senderAddress: normalizeHex32(raw.senderAddress, 'sender address'),
    nodeProfile: normalizeBoundProfile(raw.nodeProfile),
    recipient: normalizeHex32(raw.recipient, 'recipient'),
    amount: normalizeDecimal(raw.amount, 'payment amount', false),
    fee: normalizeDecimal(raw.fee, 'fee', true),
    inputs: raw.inputs.map((input, i) => {
      const label = `inputs[${i}]`
      if (!isRecord(input)) fail(`${label} must be an object`)
      return {
        id: normalizeOutputId(input.id, `${label}.id`),
        output: normalizeFingerprintOutput(
          input.output,
          `${label}.output`,
          (v, at) => normalizeDecimal(v, at, true),
        ),
      }
    }),
    outputs: raw.outputs.map((output, i) =>
      normalizeFingerprintOutput(output, `outputs[${i}]`, (v, at) =>
        normalizeDecimal(v, at, true),
      ),
    ),
    sighash: normalizeHex32(raw.sighash, 'sighash'),
  }
}
function domainAmount(value: unknown, label: string): string {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64)
    fail(`${label} must be an unsigned 64-bit integer`)
  return value.toString()
}

/**
 * Builds the exact ch. 6.1 payload from already-planned values. Every
 * hexadecimal field is normalized to lowercase without a 0x prefix.
 */
export function createFingerprintPayload(
  components: FingerprintPlanComponents,
): FingerprintPayload {
  const raw: unknown = components
  if (!isRecord(raw)) fail('fingerprint components must be an object')
  if (!Array.isArray(raw.selectedUtxos) || !Array.isArray(raw.outputs)) {
    fail('fingerprint components must contain UTXO and output arrays')
  }
  const sighash =
    components.sighash instanceof Uint8Array
      ? toHex(components.sighash)
      : components.sighash
  return normalizeFingerprintPayload({
    version: PLAN_FINGERPRINT_VERSION,
    accountId: components.accountId,
    senderAddress: components.senderAddress,
    nodeProfile: normalizeBoundProfile(components.nodeProfile),
    recipient: components.recipient,
    amount: domainAmount(components.amount, 'payment amount'),
    fee: domainAmount(components.fee ?? 0n, 'fee'),
    inputs: components.selectedUtxos.map((entry, i) => {
      if (!isRecord(entry)) fail(`inputs[${i}] must be an object`)
      return {
        id: normalizeOutputId(entry.id, `inputs[${i}].id`),
        output: normalizeFingerprintOutput(
          entry.output,
          `inputs[${i}].output`,
          domainAmount,
        ),
      }
    }),
    outputs: components.outputs.map((output, i) =>
      normalizeFingerprintOutput(output, `outputs[${i}]`, domainAmount),
    ),
    sighash,
  })
}
function canonicalFingerprintJson(payload: FingerprintPayload): string {
  const normalized = normalizeFingerprintPayload(payload)
  try {
    return canonicalize(normalized)
  } catch {
    fail('fingerprint payload could not be canonicalized')
  }
}
/**
 * Synchronous SHA-256 companion used by `planPayment`, which must return a
 * completed `TransactionPlan`. It hashes the same RFC 8785 canonical bytes as
 * `planFingerprint`.
 */
export const planFingerprintSync = (payload: FingerprintPayload): Hex32 =>
  toHex(sha256(new TextEncoder().encode(canonicalFingerprintJson(payload))))
/** SHA-256 over the UTF-8 RFC 8785 canonical fingerprint payload. */
export async function planFingerprint(
  payload: FingerprintPayload,
): Promise<Hex32> {
  const canonical = canonicalFingerprintJson(payload)
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new PaymentError(
      'Web Crypto SHA-256 is unavailable',
      'CRYPTO_UNAVAILABLE',
    )
  }
  return toHex(
    new Uint8Array(
      await subtle.digest('SHA-256', new TextEncoder().encode(canonical)),
    ),
  )
}
