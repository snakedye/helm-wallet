import { MAX_U64, assertHex } from './hex'
import {
  createFingerprintPayload,
  planFingerprintSync,
} from './fingerprint'
import {
  PaymentError,
  normalizeNodeProfile,
  type PaymentErrorCode,
} from './profile'
import {
  MAX_PAYMENT_INPUTS,
  ZERO32_HEX,
  computeSighash,
  createOutput,
} from './transaction'
import type {
  Amount,
  BoundNodeProfile,
  Hex32,
  NodeProfile,
  Output,
  OutputEntry,
  OutputId,
  TransactionPlan,
} from './types'

export { PaymentError }
export type { PaymentErrorCode }

export interface SenderAddress {
  address: Hex32
  data: Hex32
}

export interface PlanPaymentInput {
  accountId: string
  nodeProfile: NodeProfile
  senderAddress: Hex32
  /** Every address owned by the sender, used to validate the fetched UTXOs. */
  senderAddresses?: readonly SenderAddress[]
  recipient: Hex32
  /** Output data for a data-tagged recipient address. Defaults to zero. */
  recipientData?: Hex32
  amount: Amount
  fee?: Amount
  utxos: OutputEntry[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function planError(message: string, code: PaymentErrorCode): PaymentError {
  return new PaymentError(message, code)
}

function normalizeAddress(value: unknown, label: string): Hex32 {
  if (typeof value !== 'string') {
    throw planError(`${label} must be 32 bytes of hexadecimal`, 'INVALID_ADDRESS')
  }
  try {
    return assertHex(value, 32, label)
  } catch {
    throw planError(`${label} must be 32 bytes of hexadecimal`, 'INVALID_ADDRESS')
  }
}

function normalizeData(value: unknown, label: string): Hex32 {
  if (value === undefined) {
    return ZERO32_HEX
  }
  if (typeof value !== 'string') {
    throw planError(`${label} must be 32 bytes of hexadecimal`, 'INVALID_ADDRESS')
  }
  try {
    return assertHex(value, 32, label)
  } catch {
    throw planError(`${label} must be 32 bytes of hexadecimal`, 'INVALID_ADDRESS')
  }
}

function normalizeAccountId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw planError('account id must be a non-empty string', 'INVALID_ACCOUNT_ID')
  }
  return value
}

function normalizePaymentAmount(value: unknown): Amount {
  if (typeof value !== 'bigint' || value <= 0n || value > MAX_U64) {
    throw planError(
      'payment amount must be a positive unsigned 64-bit integer',
      'INVALID_AMOUNT',
    )
  }
  return value
}

function normalizeFee(value: unknown): Amount {
  if (value === undefined) {
    return 0n
  }
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw planError(
      'fee must be a non-negative unsigned 64-bit integer',
      'INVALID_AMOUNT',
    )
  }
  return value
}

function normalizeUtxoId(value: unknown, label: string): OutputId {
  if (!isRecord(value)) {
    throw planError(`${label} must be an object`, 'INVALID_UTXO')
  }

  let txHash: Hex32
  try {
    if (typeof value.tx_hash !== 'string') {
      throw new TypeError('tx hash must be a string')
    }
    txHash = assertHex(value.tx_hash, 32, `${label} tx hash`)
  } catch {
    throw planError(`${label} tx hash must be 32 bytes of hexadecimal`, 'INVALID_UTXO')
  }

  if (
    !Number.isInteger(value.index) ||
    (value.index as number) < 0 ||
    (value.index as number) > 255
  ) {
    throw planError(`${label} index must be an unsigned byte`, 'INVALID_UTXO')
  }

  return { tx_hash: txHash, index: value.index as number }
}

function normalizeUtxoOutput(value: unknown, label: string): Output {
  if (!isRecord(value)) {
    throw planError(`${label} must be an object`, 'INVALID_UTXO')
  }
  if (value.version !== 1) {
    throw planError(`${label} version must be 1`, 'UNSUPPORTED_OUTPUT_VERSION')
  }

  let output: Output
  try {
    output = createOutput(
      value.amount as Amount,
      value.commitment as Hex32,
      value.data as Hex32,
    )
  } catch {
    throw planError(
      `${label} amount, data, and commitment must be valid`,
      'INVALID_UTXO',
    )
  }

  return output
}

function normalizeUtxos(
  value: unknown,
  senderAddresses: readonly SenderAddress[],
): OutputEntry[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw planError('at least one UTXO is required', 'INVALID_UTXOS')
  }

  const owned = new Map(
    senderAddresses.map((address) => [address.address, address.data]),
  )
  const seen = new Set<string>()
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw planError(`UTXO ${index} must be an object`, 'INVALID_UTXO')
    }

    const id = normalizeUtxoId(entry.id, `UTXO ${index} id`)
    const key = `${id.tx_hash}:${id.index}`
    if (seen.has(key)) {
      throw planError('duplicate UTXOs are not allowed', 'DUPLICATE_UTXO')
    }
    seen.add(key)

    const output = normalizeUtxoOutput(entry.output, `UTXO ${index} output`)
    const expectedData = owned.get(output.commitment)
    if (expectedData === undefined || output.data !== expectedData) {
      throw planError(
        `UTXO ${index} commitment and data do not match a sender address`,
        'NON_OWNED_UTXO',
      )
    }

    return { id, output }
  })
}

/**
 * Builds a validated V1 payment plan. UTXOs are selected strictly in
 * node-returned order until the amount and optional fee are covered; zero
 * change is omitted.
 */
export function planPayment(input: PlanPaymentInput): TransactionPlan {
  const raw: unknown = input
  if (!isRecord(raw)) {
    throw planError('payment plan input must be an object', 'INVALID_PLAN')
  }

  const accountId = normalizeAccountId(input.accountId)
  const normalizedProfile = normalizeNodeProfile(input.nodeProfile)
  const network = normalizedProfile.network
  if (network === undefined) {
    throw planError(
      'node profile must include a confirmed network binding',
      'INVALID_PROFILE',
    )
  }
  const nodeProfile: BoundNodeProfile = { ...normalizedProfile, network }
  const senderAddress = normalizeAddress(input.senderAddress, 'sender address')
  const recipient = normalizeAddress(input.recipient, 'recipient')
  const recipientData = normalizeData(input.recipientData, 'recipient data')
  let senderAddresses: SenderAddress[]
  if (input.senderAddresses === undefined) {
    senderAddresses = [{ address: senderAddress, data: ZERO32_HEX }]
  } else {
    if (!Array.isArray(input.senderAddresses) || input.senderAddresses.length === 0) {
      throw planError('sender addresses must not be empty', 'INVALID_ADDRESS')
    }
    senderAddresses = input.senderAddresses.map((entry, index) => ({
      address: normalizeAddress(entry.address, `sender address ${index}`),
      data: normalizeData(entry.data, `sender address ${index} data`),
    }))
    if (!senderAddresses.some((entry) => entry.address === senderAddress)) {
      throw planError('sender addresses must include the primary address', 'INVALID_ADDRESS')
    }
  }
  const amount = normalizePaymentAmount(input.amount)
  const fee = normalizeFee(input.fee)
  const spend = amount + fee
  if (spend > MAX_U64) {
    throw planError(
      'payment amount plus fee exceeds the unsigned 64-bit range',
      'AGGREGATE_OVERFLOW',
    )
  }
  const utxos = normalizeUtxos(input.utxos, senderAddresses)

  const selectedUtxos: OutputEntry[] = []
  let selectedTotal = 0n

  for (const utxo of utxos) {
    if (selectedUtxos.length >= MAX_PAYMENT_INPUTS) {
      throw planError(
        `payments may spend at most ${MAX_PAYMENT_INPUTS} inputs`,
        'TOO_MANY_INPUTS',
      )
    }

    selectedUtxos.push(utxo)
    selectedTotal += utxo.output.amount
    if (selectedTotal > MAX_U64) {
      throw planError(
        'selected input total exceeds the unsigned 64-bit range',
        'AGGREGATE_OVERFLOW',
      )
    }

    if (selectedTotal >= spend) {
      break
    }
  }

  if (selectedTotal < spend) {
    throw planError(
      'insufficient funds for the payment amount and fee',
      'INSUFFICIENT_FUNDS',
    )
  }

  const outputs: Output[] = [createOutput(amount, recipient, recipientData)]
  const change = selectedTotal - spend
  if (change > 0n) {
    outputs.push(createOutput(change, senderAddress, ZERO32_HEX))
  }

  const sighash = computeSighash(
    selectedUtxos.map((entry) => entry.id),
    outputs,
  )
  const fingerprint = planFingerprintSync(
    createFingerprintPayload({
      accountId,
      senderAddress,
      nodeProfile,
      recipient,
      amount,
      fee,
      selectedUtxos,
      outputs,
      sighash,
    }),
  )

  return {
    accountId,
    nodeProfile,
    recipient,
    recipientData,
    amount,
    fee,
    selectedUtxos,
    outputs,
    sighash,
    fingerprint,
  }
}
