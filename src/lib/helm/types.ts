export type Hex32 = string
export type Amount = bigint

export interface NetworkBinding {
  networkId: Hex32
  genesisHash: Hex32
}

export interface NodeProfile {
  id: string
  name: string
  baseUrl: string
  networkLabel: string
  dedicated: boolean
  network?: NetworkBinding
}

export interface OutputId {
  tx_hash: Hex32
  index: number
}

export interface Output {
  version: 1
  amount: Amount
  data: Hex32
  commitment: Hex32
}

export interface OutputEntry {
  id: OutputId
  output: Output
}

/** Output versions the node can return from wallet listings. */
export type OutputVersion = 1 | 2 | 3

/** A wallet-listing output; transaction construction still requires V1. */
export interface WalletOutput {
  version: OutputVersion
  amount: Amount
  data: Hex32
  commitment: Hex32
}

export interface WalletOutputEntry {
  id: OutputId
  output: WalletOutput
  spent_in_mempool: boolean
  pending: boolean
}

export interface UtxoPage {
  items: WalletOutputEntry[]
  next_cursor: string | null
}

export type TransactionStatusCode =
  | 'pending'
  | 'confirmed'
  | 'orphaned'
  | 'unknown'

export interface TransactionStatus {
  tx_hash: Hex32
  status: TransactionStatusCode
  confirmations: bigint
  block_hash: Hex32 | null
  height: number | null
  fee: Amount | null
  vsize: bigint | null
}

export interface TransactionSettlement {
  tx_hash: Hex32
  canonical: boolean
  block_hash: Hex32 | null
  confirmations: bigint
  credited_work: bigint
  included_height: number | null
}

export interface FeeEstimate {
  mempool_size: number
  mempool_vsize: bigint
  min_fee_rate: number
  median_fee_rate: number
  max_fee_rate: number
  suggested_fee_rate: number
  suggested_fee: Amount | null
}

export interface BroadcastOutcome {
  hash: Hex32
  duplicate: boolean
}

export interface Input {
  output_id: OutputId
  public_key: Hex32
  witness: string
  signature: string
}

export interface Transaction {
  inputs: Input[]
  outputs: Output[]
}

/** A transaction waiting in the node mempool and the fee it pays. */
export interface MempoolEntry {
  transaction: Transaction
  fee: Amount
}

export interface TransactionPlan {
  accountId: string
  nodeProfile: NodeProfile
  recipient: Hex32
  /** Output data for a data-tagged recipient. */
  recipientData?: Hex32
  amount: Amount
  fee: Amount
  selectedUtxos: OutputEntry[]
  outputs: Output[]
  sighash: Uint8Array
  fingerprint: Hex32
}

export interface SignedTransaction {
  hash: Hex32
  payload: Transaction
}
