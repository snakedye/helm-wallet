import type { HelmClient } from '../helm/client'
import { MAX_U64 } from '../helm/hex'
import { accountAddresses, type AccountRecord } from '../storage/db'
import type { Amount, FeeEstimate, Hex32, NodeProfile } from '../helm/types'
import {
  nodeReadError,
  planWalletPayment,
  sweepBalance,
  readBoundNodeInfo,
  WalletWorkflowError,
} from './wallet'
import type { UtxoSweepCache } from './sweep-cache'
/** Local V1 size estimate; witnesses are fixed-size for the supported flow. */
export const V1_INPUT_VSIZE = 81
export const V1_OUTPUT_VSIZE = 73
export type FeeSource = 'node' | 'ceiling' | 'zero'
export interface AppliedFee {
  fee: Amount
  suggestedFeeRate: number
  vsize: bigint
  source: FeeSource
  inputCount: number
  outputCount: number
  /** Final estimate used for the suggested fee and rate tiers. */
  estimate: FeeEstimate
}
export type FeeClient = Pick<
  HelmClient,
  'getInfo' | 'getAddressUtxos' | 'getFeeEstimate'
>
export interface ApplySuggestedFeeOptions {
  account: Pick<AccountRecord, 'id' | 'address' | 'additionalAddresses'>
  nodeProfile: NodeProfile
  recipient: Hex32
  recipientData?: Hex32
  amount: Amount
  client: FeeClient
  signal?: AbortSignal
  /** Sweep shared with the review step of the same draft. */
  sweepCache?: UtxoSweepCache
}
export const estimateVsize = (
  inputCount: number,
  outputCount: number,
): bigint => BigInt(inputCount * V1_INPUT_VSIZE + outputCount * V1_OUTPUT_VSIZE)
function ceilRate(rate: number, vsize: bigint): bigint {
  if (rate <= 0) return 0n
  const scaled = Math.ceil(rate * Number(vsize))
  if (!Number.isFinite(scaled)) return MAX_U64
  if (scaled <= 0) return 0n
  const fee = BigInt(scaled)
  return fee > MAX_U64 ? MAX_U64 : fee
}
export const feeForRate = (rate: number, vsize: bigint): bigint =>
  ceilRate(rate, vsize)
/** Uses node `suggested_fee` when present, else the ceiling of the suggested rate. */
export function suggestedFeeFor(
  estimate: { suggested_fee: Amount | null; suggested_fee_rate: number },
  vsize: bigint,
): { fee: Amount; source: FeeSource } {
  if (estimate.suggested_fee !== null)
    return { fee: estimate.suggested_fee, source: 'node' }
  const fee = ceilRate(estimate.suggested_fee_rate, vsize)
  return { fee, source: fee === 0n ? 'zero' : 'ceiling' }
}
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true)
    throw new WalletWorkflowError(
      'The Helm node request was aborted.',
      'NODE_UNREACHABLE',
    )
}
const readEstimate = (
  client: FeeClient,
  vsize: bigint,
  signal: AbortSignal | undefined,
): Promise<FeeEstimate> =>
  signal === undefined
    ? client.getFeeEstimate(vsize)
    : client.getFeeEstimate(vsize, { signal })
/** Suggests a fee on fresh Spendable UTXOs; recomputes once if input count changes. */
export async function applySuggestedFee(
  options: ApplySuggestedFeeOptions,
): Promise<AppliedFee> {
  const { profile: nodeProfile } = await readBoundNodeInfo(
    options.client,
    options.nodeProfile,
    options.signal === undefined ? {} : { signal: options.signal },
  )
  throwIfAborted(options.signal)
  const addresses = accountAddresses(options.account)
  let breakdown
  try {
    breakdown = await sweepBalance(
      options,
      addresses,
      nodeProfile,
      nodeProfile.network,
    )
  } catch (error) {
    throw error instanceof WalletWorkflowError ? error : nodeReadError(error)
  }
  throwIfAborted(options.signal)
  if (breakdown.spendableUtxos.length === 0) {
    throw new WalletWorkflowError(
      'There are no spendable outputs to pay this fee from.',
      'INVALID_PAYMENT',
    )
  }
  const planAtFee = (fee: Amount) =>
    planWalletPayment({
      accountId: options.account.id,
      nodeProfile,
      senderAddress: options.account.address,
      senderAddresses: addresses,
      recipient: options.recipient,
      recipientData: options.recipientData,
      amount: options.amount,
      fee,
      utxos: breakdown.spendableUtxos,
    })
  let plan = planAtFee(0n)
  let vsize = estimateVsize(plan.selectedUtxos.length, plan.outputs.length)
  let estimate = await readEstimate(options.client, vsize, options.signal)
  throwIfAborted(options.signal)
  let { fee, source } = suggestedFeeFor(estimate, vsize)
  const firstInputCount = plan.selectedUtxos.length
  plan = planAtFee(fee)
  if (plan.selectedUtxos.length !== firstInputCount) {
    vsize = estimateVsize(plan.selectedUtxos.length, plan.outputs.length)
    estimate = await readEstimate(options.client, vsize, options.signal)
    throwIfAborted(options.signal)
    ;({ fee, source } = suggestedFeeFor(estimate, vsize))
  }
  return {
    fee,
    suggestedFeeRate: estimate.suggested_fee_rate,
    vsize,
    source,
    inputCount: plan.selectedUtxos.length,
    outputCount: plan.outputs.length,
    estimate,
  }
}
