import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blake2s } from '@noble/hashes/blake2.js'
import { concatBytes } from '@noble/hashes/utils.js'
import * as ed from '@noble/ed25519'
import { expect } from 'vitest'
import type {
  NodeProfile,
  OutputEntry,
  Transaction,
} from '../../src/lib/helm/types'
import type { PlanPaymentInput } from '../../src/lib/helm/payment'
import type { FingerprintPayload } from '../../src/lib/helm/fingerprint'
import { planPayment } from '../../src/lib/helm/payment'
import { createFingerprintPayload } from '../../src/lib/helm/fingerprint'
import {
  AddressError,
  SECRET_KEY_BYTES,
  ZERO_ADDRESS_DATA,
  accountFromSecretKey,
  assertSecretKey,
  deriveAddress,
  deriveAddressData,
  deriveAddressDataFromSeed,
  deriveAddressSeed,
  derivePublicKey,
  formatPaymentAddress,
  generateSecretKey,
  importAccountSecret,
  parsePaymentAddress,
} from '../../src/lib/helm/address'
import {
  HexError,
  assertHex,
  assertWireHex,
  toBytes,
  toHex,
  u64be,
} from '../../src/lib/helm/hex'
import {
  formatAmount,
  formatAmountInput,
  formatHelm,
  formatHelmInput,
  formatMicro,
  parseAmount,
  parseHelmAmount,
  parseMicroAmount,
} from '../../src/lib/helm/units'
import {
  HelmHttpError,
  HelmNodeRejectedError,
  HelmNodeUnavailableError,
  HelmRateLimitedError,
  isHelmNodeRejectedError,
  isNodeUnavailable,
  isRateLimited,
} from '../../src/lib/helm/errors'

export type ScenarioCase = readonly [string, () => void | Promise<void>]

export const TIP_HASH = 'ab'.repeat(32),
  BLOCK_HASH = 'cd'.repeat(32),
  PUBLIC_KEY = '56'.repeat(32)
export const HELM_03_GENESIS =
  '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'
export const HELM_03_NETWORK =
  '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
export const MAX_U64 = '18446744073709551615',
  OVER_U64 = '18446744073709551616'
export const MAX_U128 = '340282366920938463463374607431768211455',
  OVER_U128 = '340282366920938463463374607431768211456'
export const LARGE_WORK = (1n << 300n).toString()

export const revisedInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: HELM_03_GENESIS,
  tip_height: 0,
  network_name: '',
  network_id: HELM_03_NETWORK,
  genesis_hash: HELM_03_GENESIS,
  initial_supply: MAX_U64,
  cumulative_work: '0',
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: MAX_U64,
  outside_pool: '0',
  historical_available_supply: '0',
  public_key: PUBLIC_KEY,
  peers: [],
}
export const revisedBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...revisedInfo, ...overrides })
export const legacyInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: TIP_HASH,
  tip_height: 1,
  available_supply: '2',
  public_key: PUBLIC_KEY,
  peers: ['127.0.0.1:3333'],
  cummulative_difficulty: '7a'.repeat(32),
}
export const legacyInfoCases = [
  ['legacy', legacyInfo],
  ['legacy quarantined', { ...legacyInfo, status: 'quarantined' }],
] as const
export const invalidRevisedInfoCases: Array<[string, string]> = [
  ['legacy body', JSON.stringify(legacyInfo)],
  ['null network_name', revisedBody({ network_name: null })],
  [
    'missing network_name with legacy profile',
    revisedBody({ network_name: undefined, profile: 'helm-revised-pilot-v1' }),
  ],
  ['legacy available_supply', revisedBody({ available_supply: '2' })],
  ['missing genesis_hash', revisedBody({ genesis_hash: undefined })],
  [
    'prefixed genesis_hash',
    revisedBody({ genesis_hash: `0x${HELM_03_GENESIS}` }),
  ],
  ['quarantined status', revisedBody({ status: 'quarantined' })],
  [
    'uppercase network_id',
    revisedBody({ network_id: HELM_03_NETWORK.toUpperCase() }),
  ],
  ['numeric locked_supply', revisedBody({ locked_supply: 10 })],
  ['outside_pool above u64', revisedBody({ outside_pool: OVER_U64 })],
  ['non-canonical cumulative_work', revisedBody({ cumulative_work: '01' })],
  [
    'historical_available_supply above u128',
    revisedBody({ historical_available_supply: OVER_U128 }),
  ],
  [
    'cumulative_work above 128 hex digits',
    revisedBody({ cumulative_work: '1'.repeat(129) }),
  ],
  [
    'tip_solved_difficulty above u16',
    revisedBody({ tip_solved_difficulty: 65536 }),
  ],
  [
    'negative tip_announced_difficulty',
    revisedBody({ tip_announced_difficulty: -1 }),
  ],
  ['malformed JSON', '{'],
]

export type SettlementWire = Record<string, unknown>
export const pendingSettlement: SettlementWire = {
  tx_hash: TIP_HASH,
  canonical: false,
  block_hash: null,
  confirmations: 0,
  credited_work: '0',
  included_height: null,
}
export const zeroWorkSettlementCases: Array<[string, SettlementWire]> = [
  ['pending', pendingSettlement],
  [
    'orphaned with block detail',
    { ...pendingSettlement, block_hash: BLOCK_HASH, included_height: 1 },
  ],
]
export const canonicalSettlementCases = [
  ['Genesis zero work', 0, '0'],
  ['work above 256 bits', 1, LARGE_WORK],
] as const
export const invalidSettlementCases: Array<[string, unknown]> = [
  [
    'confirmations without canonical',
    { ...pendingSettlement, confirmations: 1 },
  ],
  [
    'credited work without canonical',
    { ...pendingSettlement, credited_work: '1' },
  ],
  ['non-canonical zero work', { ...pendingSettlement, credited_work: '00' }],
  ['numeric credited work', { ...pendingSettlement, credited_work: 0 }],
  ['height without block hash', { ...pendingSettlement, included_height: 1 }],
  [
    'block hash without height',
    { ...pendingSettlement, block_hash: BLOCK_HASH },
  ],
  [
    'height above u32',
    {
      ...pendingSettlement,
      block_hash: BLOCK_HASH,
      included_height: 4294967296,
    },
  ],
  [
    'canonical without block detail',
    { ...pendingSettlement, canonical: true, confirmations: 1 },
  ],
  [
    'canonical block without confirmations',
    {
      ...pendingSettlement,
      canonical: true,
      block_hash: BLOCK_HASH,
      included_height: 1,
    },
  ],
  ['string canonical flag', { ...pendingSettlement, canonical: 'false' }],
  [
    'uppercase tx_hash',
    { ...pendingSettlement, tx_hash: TIP_HASH.toUpperCase() },
  ],
  ['undefined block hash', { ...pendingSettlement, block_hash: undefined }],
  ['extra status field', { ...pendingSettlement, status: 'pending' }],
]

export const transactionHashBytes = Array.from(
  { length: 32 },
  (_, index) => index,
)
const shortHashBytes = transactionHashBytes.slice(0, 31)
export const invalidTransactionHashCases: Array<[string, string]> = [
  ['too short', JSON.stringify(shortHashBytes)],
  ['too long', JSON.stringify([...transactionHashBytes, 0])],
  ['value 256', JSON.stringify([...shortHashBytes, 256])],
  ['negative value', JSON.stringify([...shortHashBytes, -1])],
  ['fractional value', JSON.stringify([...shortHashBytes, 1.5])],
  ['string value', JSON.stringify([...shortHashBytes, '1'])],
  ['object body', '{"hash":[]}'],
  ['malformed JSON', 'not json'],
]

const validTransactionStatus = `{"tx_hash":"${TIP_HASH}","status":"pending","confirmations":0,"block_hash":null,"height":null,"fee":null,"vsize":null}`
export const invalidTransactionStatusCases: Array<[string, string]> = [
  [
    'unknown status',
    validTransactionStatus.replace('"status":"pending"', '"status":"dropped"'),
  ],
  [
    'uppercase tx_hash',
    validTransactionStatus.replace(TIP_HASH, TIP_HASH.toUpperCase()),
  ],
  [
    'negative height',
    validTransactionStatus.replace('"height":null', '"height":-1'),
  ],
  [
    'height above u32',
    validTransactionStatus.replace('"height":null', '"height":4294967296'),
  ],
  ['string fee', validTransactionStatus.replace('"fee":null', '"fee":"1"')],
  [
    'fractional vsize',
    validTransactionStatus.replace('"vsize":null', '"vsize":1.5'),
  ],
  [
    'negative confirmations',
    validTransactionStatus.replace('"confirmations":0', '"confirmations":-1'),
  ],
  [
    'short block_hash',
    validTransactionStatus.replace('"block_hash":null', '"block_hash":"00"'),
  ],
  ['extra field', validTransactionStatus.replace('}', ',"extra":1}')],
  ['truncated JSON', validTransactionStatus.slice(0, -1)],
]

export const feeEstimateBase = {
  mempool_size: 0,
  mempool_vsize: 0n,
  min_fee_rate: 0,
  median_fee_rate: 0,
  max_fee_rate: 0,
  suggested_fee_rate: 0,
  suggested_fee: null,
}
export const invalidFeeEstimateCases: Array<[string, unknown]> = [
  ['NaN min rate', { ...feeEstimateBase, min_fee_rate: Number.NaN }],
  [
    'infinite max rate',
    { ...feeEstimateBase, max_fee_rate: Number.POSITIVE_INFINITY },
  ],
  ['negative suggested rate', { ...feeEstimateBase, suggested_fee_rate: -1 }],
  ['negative mempool size', { ...feeEstimateBase, mempool_size: -1 }],
  ['fractional mempool size', { ...feeEstimateBase, mempool_size: 1.5 }],
  ['negative mempool vsize', { ...feeEstimateBase, mempool_vsize: -1n }],
  ['negative suggested fee', { ...feeEstimateBase, suggested_fee: -1n }],
  ['extra field', { ...feeEstimateBase, extra: true }],
]
export const invalidNodeErrorCases: Array<[string, string]> = [
  ['numeric code', '{"code":1,"message":"x"}'],
  ['missing message', '{"code":"x"}'],
  ['missing code', '{"message":"x"}'],
  ['extra field', '{"code":"x","message":"y","extra":1}'],
  ['array body', '[]'],
  ['null body', 'null'],
  ['malformed JSON', 'not json'],
]

export const SENDER =
  '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
export const RECIPIENT =
  '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
export const ZERO32 = '00'.repeat(32)
export const HASH_A = '11'.repeat(32)
export const HASH_B = '22'.repeat(32)
export const PILOT_NETWORK =
  '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
export const PILOT_GENESIS =
  'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'
export const PROFILE: NodeProfile = {
  id: 'node-local',
  name: 'Café Node',
  baseUrl: 'https://node.example.test',
  networkLabel: 'Testnet',
  dedicated: true,
  network: { networkId: PILOT_NETWORK, genesisHash: PILOT_GENESIS },
}

interface FixtureInput {
  accountId: string
  senderAddress: string
  recipient: string
  amount: string
  nodeProfile: NodeProfile
  utxos: Array<{
    id: { tx_hash: string; index: number }
    output: { version: 1; amount: string; data: string; commitment: string }
  }>
}
interface FixtureVector {
  name: string
  description: string
  expectFingerprint: string
  input: FixtureInput
}
export const fingerprintFixture = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests/fixtures/plan-fingerprints.json'),
    'utf8',
  ),
) as { version: string; description: string; vectors: FixtureVector[] }

export function toPlanInput(value: FixtureInput): PlanPaymentInput {
  const utxos: OutputEntry[] = value.utxos.map((entry) => ({
    id: { tx_hash: entry.id.tx_hash, index: entry.id.index },
    output: {
      version: entry.output.version,
      amount: BigInt(entry.output.amount),
      data: entry.output.data,
      commitment: entry.output.commitment,
    },
  }))
  return {
    accountId: value.accountId,
    nodeProfile: value.nodeProfile,
    senderAddress: value.senderAddress,
    recipient: value.recipient,
    amount: BigInt(value.amount),
    utxos,
  }
}
export function basePlanInput(
  overrides: Partial<PlanPaymentInput> = {},
): PlanPaymentInput {
  return {
    accountId: 'acct-001',
    nodeProfile: PROFILE,
    senderAddress: SENDER,
    recipient: RECIPIENT,
    amount: 100000n,
    utxos: [
      {
        id: { tx_hash: HASH_A, index: 0 },
        output: {
          version: 1,
          amount: 60000n,
          data: ZERO32,
          commitment: SENDER,
        },
      },
      {
        id: { tx_hash: HASH_B, index: 1 },
        output: {
          version: 1,
          amount: 70000n,
          data: ZERO32,
          commitment: SENDER,
        },
      },
    ],
    ...overrides,
  }
}
export function fingerprintPayloadFor(
  value: PlanPaymentInput,
): FingerprintPayload {
  const plan = planPayment(value)
  return createFingerprintPayload({
    accountId: plan.accountId,
    senderAddress: value.senderAddress,
    nodeProfile: plan.nodeProfile,
    recipient: plan.recipient,
    amount: plan.amount,
    fee: plan.fee,
    selectedUtxos: plan.selectedUtxos,
    outputs: plan.outputs,
    sighash: plan.sighash,
  })
}
export const baseFingerprintPayload = fingerprintPayloadFor(basePlanInput())
export const invalidProfileCases: Array<[string, unknown]> = [
  ['non-object', 1],
  ['missing id', { ...PROFILE, id: undefined }],
  ['blank id', { ...PROFILE, id: '   ' }],
  ['blank name', { ...PROFILE, name: '   ' }],
  ['blank base URL', { ...PROFILE, baseUrl: ' / ' }],
  ['blank label', { ...PROFILE, networkLabel: '' }],
  ['non-boolean dedicated', { ...PROFILE, dedicated: 'true' }],
  ['non-object network', { ...PROFILE, network: 'pilot' }],
  [
    'missing networkId',
    { ...PROFILE, network: { genesisHash: PILOT_GENESIS } },
  ],
  [
    'extra network field',
    {
      ...PROFILE,
      network: {
        networkId: PILOT_NETWORK,
        genesisHash: PILOT_GENESIS,
        extra: true,
      },
    },
  ],
  [
    'uppercase networkId',
    {
      ...PROFILE,
      network: {
        networkId: PILOT_NETWORK.toUpperCase(),
        genesisHash: PILOT_GENESIS,
      },
    },
  ],
  [
    'short genesisHash',
    {
      ...PROFILE,
      network: {
        networkId: PILOT_NETWORK,
        genesisHash: PILOT_GENESIS.slice(2),
      },
    },
  ],
]
export const malformedFingerprintPayloadCases: Array<
  [string, FingerprintPayload]
> = [
  [
    'legacy version',
    { ...baseFingerprintPayload, version: 'v1' as 'helm-wallet-plan/v2' },
  ],
  ['non-canonical amount', { ...baseFingerprintPayload, amount: '01' }],
  ['non-canonical fee', { ...baseFingerprintPayload, fee: '01' }],
  ['negative fee', { ...baseFingerprintPayload, fee: '-1' }],
  ['short sighash', { ...baseFingerprintPayload, sighash: 'ab' }],
  [
    'unbound node profile',
    {
      ...baseFingerprintPayload,
      nodeProfile: {
        ...baseFingerprintPayload.nodeProfile,
        network: undefined,
      } as never,
    },
  ],
]
export const baselineFingerprintVector = fingerprintFixture.vectors.find(
  (vector) => vector.name === 'baseline',
)
export const identicalFingerprintVector = fingerprintFixture.vectors.find(
  (vector) => vector.name === 'identical-semantics',
)
export const distinctFingerprintVectors = fingerprintFixture.vectors.filter(
  (vector) =>
    vector.name !== 'baseline' && vector.name !== 'identical-semantics',
)

export const TX_HASH = '01ab'.repeat(16)
export const DATA = '00'.repeat(32)
export const COMMITMENT = '23cd'.repeat(16)
export const PUBLIC_KEY_JSON = '45ef'.repeat(16)
export const SIGNATURE = 'ab'.repeat(64)
export function transaction(amount: bigint): Transaction {
  return {
    inputs: [
      {
        output_id: { tx_hash: TX_HASH, index: 7 },
        public_key: PUBLIC_KEY_JSON,
        witness: '',
        signature: SIGNATURE,
      },
    ],
    outputs: [{ version: 1, amount, data: DATA, commitment: COMMITMENT }],
  }
}
export function transactionJson(amountToken: string): string {
  return `{"inputs":[{"output_id":{"tx_hash":"${TX_HASH}","index":7},"public_key":"${PUBLIC_KEY_JSON}","witness":"","signature":"${SIGNATURE}"}],"outputs":[{"version":1,"amount":${amountToken},"data":"${DATA}","commitment":"${COMMITMENT}"}]}`
}
export function walletEntryJson(
  version = 1,
  spentInMempool = false,
  pending = false,
): string {
  return `{"id":{"tx_hash":"${TX_HASH}","index":7},"output":{"version":${version},"amount":9007199254740993,"data":"${DATA}","commitment":"${COMMITMENT}"},"spent_in_mempool":${spentInMempool},"pending":${pending}}`
}
export function pageJson(
  items: string,
  nextCursor: string | null = null,
): string {
  return `{"items":[${items}],"next_cursor":${nextCursor === null ? 'null' : `"${nextCursor}"`}}`
}

export const invalidU64Tokens = [
  '-1',
  '1.5',
  '1.0',
  '1e3',
  '1E3',
  '18446744073709551616',
]
export const nonNumericAmountTokens = ['"1"', 'null', '[]', '{}', 'true']
export const malformedJsonCases: Array<[string, unknown]> = [
  ['empty', ''],
  ['unfinished object', '{'],
  ['trailing comma object', '{"amount":1,}'],
  ['trailing comma array', '[1,]'],
  ['leading zero', '{"amount":01}'],
  ['non-string input', null],
]
export const invalidMempoolJsonCases: Array<[string, string]> = [
  ['empty object response', '[{}]'],
  ['null response', '[null]'],
  [
    'trailing text entry',
    `[{"transaction":${transactionJson('1')},"fee":1} extra]`,
  ],
  ['missing fee', `[{"transaction":${transactionJson('1')}}]`],
  ['string fee', `[{"transaction":${transactionJson('1')},"fee":"1"}]`],
  ['negative fee', `[{"transaction":${transactionJson('1')},"fee":-1}]`],
  [
    'extra entry field',
    `[{"transaction":${transactionJson('1')},"fee":1,"extra":true}]`,
  ],
  ['malformed transaction', '[{"transaction":{"inputs":[]},"fee":1}]'],
  [
    'non-array object response',
    `{"transaction":${transactionJson('1')},"fee":1}`,
  ],
]
export const validMempoolJson = `[{"transaction":${transactionJson('1')},"fee":18446744073709551615}]`
export const nonzeroMempoolVersions = [2, 3, 4, 255]
export const v0MempoolJson = `[{"transaction":${transactionJson('1').replace('"version":1', '"version":0')},"fee":1}]`

export const invalidTransactionDecodeCases: Array<[string, unknown]> = [
  ['missing inputs', { outputs: transaction(1n).outputs }],
  ['object inputs', { ...transaction(1n), inputs: {} }],
  ['object outputs', { ...transaction(1n), outputs: {} }],
  ['extra top-level field', { ...transaction(1n), extra: null }],
  ['null input', { ...transaction(1n), inputs: [null] }],
]
const validTransactionExcel = transactionJson('1')
export const invalidTransactionTextCases: Array<[string, string]> = [
  [
    'short public key',
    validTransactionExcel.replace(PUBLIC_KEY_JSON, PUBLIC_KEY_JSON.slice(2)),
  ],
  [
    'uppercase public key',
    validTransactionExcel.replace(
      PUBLIC_KEY_JSON,
      PUBLIC_KEY_JSON.toUpperCase(),
    ),
  ],
  [
    'odd witness',
    validTransactionExcel.replace('"witness":""', '"witness":"0"'),
  ],
  [
    'prefixed witness',
    validTransactionExcel.replace('"witness":""', '"witness":"0x00"'),
  ],
  [
    'short signature',
    validTransactionExcel.replace(SIGNATURE, SIGNATURE.slice(2)),
  ],
  [
    'uppercase signature',
    validTransactionExcel.replace(SIGNATURE, SIGNATURE.toUpperCase()),
  ],
]
const wrongAmountType = transaction(1n) as unknown as {
  outputs: Array<{ amount: unknown }>
}
wrongAmountType.outputs[0].amount = 1
export const invalidTransactionSerializeCases: Array<[string, Transaction]> = [
  ['negative amount', transaction(-1n)],
  ['overflow amount', transaction(18446744073709551616n)],
  ['numeric amount', wrongAmountType as unknown as Transaction],
  [
    'null input',
    { ...transaction(1n), inputs: [null] } as unknown as Transaction,
  ],
  [
    'null output',
    { ...transaction(1n), outputs: [null] } as unknown as Transaction,
  ],
  [
    'extra top-level field',
    { ...transaction(1n), extra: true } as unknown as Transaction,
  ],
  [
    'extra output field',
    {
      ...transaction(1n),
      outputs: [{ ...transaction(1n).outputs[0], extra: true }],
    } as unknown as Transaction,
  ],
]

export const walletOutputVersions = [1, 2, 3, 4, 255] as const
export const invalidWalletOutputVersionCases = [
  ['V0', 0],
  ['negative', -1],
  ['fractional', 1.5],
  ['above u8', 256],
] as const
const validWalletEntry = walletEntryJson()
export const invalidWalletEntryCases: Array<[string, string]> = [
  [
    'numeric pending',
    validWalletEntry.replace('"pending":false', '"pending":0'),
  ],
  [
    'null spent flag',
    validWalletEntry.replace(
      '"spent_in_mempool":false',
      '"spent_in_mempool":null',
    ),
  ],
  ['missing pending', validWalletEntry.replace(',"pending":false', '')],
  [
    'extra field',
    validWalletEntry.replace('"pending":false', '"pending":false,"extra":1'),
  ],
  [
    'uppercase tx_hash',
    validWalletEntry.replace(TX_HASH, TX_HASH.toUpperCase()),
  ],
  ['prefixed data', validWalletEntry.replace(DATA, `0x${DATA}`)],
  [
    'string amount',
    validWalletEntry.replace('"amount":9007199254740993', '"amount":"1"'),
  ],
  [
    'overflow amount',
    validWalletEntry.replace(
      '"amount":9007199254740993',
      '"amount":18446744073709551616',
    ),
  ],
]
export const invalidPageCases: Array<[string, string]> = [
  ['cursor index above u8', pageJson('', `${TX_HASH}:256`)],
  ['non-canonical cursor index', pageJson('', `${TX_HASH}:01`)],
  ['cursor missing index', pageJson('', `${TX_HASH}`)],
  ['prefixed cursor hash', pageJson('', `0x${TX_HASH}:1`)],
  ['malformed cursor', pageJson('', 'not a cursor')],
  ['extra page field', '{"items":[],"next_cursor":null,"extra":1}'],
  ['object items', '{"items":{}}'],
  ['missing next_cursor', '{"items":[]}'],
  ['array body', '[]'],
  ['null body', 'null'],
]
export function expectedWalletEntry(version: number) {
  return {
    id: { tx_hash: TX_HASH, index: 7 },
    output: {
      version,
      amount: 9007199254740993n,
      data: DATA,
      commitment: COMMITMENT,
    },
    spent_in_mempool: true,
    pending: true,
  }
}
export function maxTransactionJson(): string {
  return transactionJson('18446744073709551615')
    .replace('"witness":""', '"witness":"00ff"')
    .replace(
      ']}',
      `,{"version":1,"amount":9007199254740993,"data":"${DATA}","commitment":"${COMMITMENT}"}]}`,
    )
}

const SECRET_A =
  '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
const PUBLIC_A =
  '03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8'
const ADDRESS_A =
  '4c90483fcf4168c6b9716a3d4e50745883efaaeb52eef9e33105eac0353f9862'
const PUBLIC_B =
  '76a1592044a6e4f511265bca73a604d90b0529d1df602be30a19a9257660d1f5'
const ADDRESS_B =
  '3d1a7e2116dd25f2c44fb4bb4845cb016ed53a9c6a90962c59f663dedaa123eb'
const nonzeroAddressData = '00'.repeat(31) + '01'
const hexBytes = (hex: string) =>
  Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
const addressSeed = deriveAddressSeed(hexBytes(SECRET_A))

export const addressKeyMaterialCases: ScenarioCase[] = [
  [
    'configures deterministic SHA-512 hashing for Noble Ed25519',
    () =>
      expect([typeof ed.hashes.sha512, typeof ed.hashes.sha512Async]).toEqual([
        'function',
        'function',
      ]),
  ],
  [
    'derives the frozen Ed25519 public key and standard zero-data address',
    async () => {
      const account = await accountFromSecretKey(hexBytes(SECRET_A))
      expect([
        account.publicKey,
        account.publicKeyHex,
        account.address,
        account.secretKey,
        deriveAddress(account.publicKey),
      ]).toEqual([
        hexBytes(PUBLIC_A),
        PUBLIC_A,
        ADDRESS_A,
        hexBytes(SECRET_A),
        ADDRESS_A,
      ])
    },
  ],
  [
    'matches BLAKE2s-256(publicKey || 32 zero bytes) and emits lowercase hex',
    () => {
      const publicKey = hexBytes(PUBLIC_B)
      const expected = toHex(
        blake2s(concatBytes(publicKey, new Uint8Array(32)), { dkLen: 32 }),
      )
      expect([
        deriveAddress(publicKey),
        expected,
        /^[0-9a-f]{64}$/.test(deriveAddress(publicKey)),
      ]).toEqual([ADDRESS_B, ADDRESS_B, true])
    },
  ],
  [
    'imports a secret with an optional 0x prefix and uppercase digits',
    async () => {
      const imported = await importAccountSecret(`0X${SECRET_A.toUpperCase()}`)
      expect([
        imported.publicKeyHex,
        imported.address,
        imported.secretKey,
      ]).toEqual([PUBLIC_A, ADDRESS_A, hexBytes(SECRET_A)])
    },
  ],
  [
    'derives deterministic accounts for the same secret',
    async () => {
      const first = await accountFromSecretKey(hexBytes(SECRET_A))
      const second = await derivePublicKey(hexBytes(SECRET_A))
      expect([first.publicKey, first.address]).toEqual([second, ADDRESS_A])
    },
  ],
  [
    'derives a different address from the same key with non-zero data',
    () => {
      const publicKey = hexBytes(PUBLIC_A),
        data = hexBytes(nonzeroAddressData)
      const expected = toHex(
        blake2s(concatBytes(publicKey, data), { dkLen: 32 }),
      )
      expect([
        deriveAddress(publicKey, data),
        deriveAddressData(PUBLIC_A, toHex(data)),
        deriveAddress(publicKey, data) !== ADDRESS_A,
      ]).toEqual([expected, expected, true])
    },
  ],
  [
    'derives stable, distinct address data from the account seed and index',
    () => {
      const first = deriveAddressDataFromSeed(addressSeed, 1),
        second = deriveAddressDataFromSeed(addressSeed, 2)
      expect([
        /^[0-9a-f]{64}$/.test(addressSeed),
        first === deriveAddressDataFromSeed(addressSeed, 1),
        first !== second,
        first !== ZERO_ADDRESS_DATA,
      ]).toEqual([true, true, true, true])
    },
  ],
  [
    'rejects seed index zero',
    () =>
      expect(() => deriveAddressDataFromSeed(addressSeed, 0)).toThrow(
        AddressError,
      ),
  ],
  [
    'rejects fractional seed index',
    () =>
      expect(() => deriveAddressDataFromSeed(addressSeed, 1.5)).toThrow(
        AddressError,
      ),
  ],
  [
    'rejects short seed hex',
    () =>
      expect(() => deriveAddressDataFromSeed('ab', 1)).toThrow(AddressError),
  ],
]
export const paymentAddressPayloadCases: ScenarioCase[] = [
  [
    'treats a 64-character address as zero-data',
    () =>
      expect(parsePaymentAddress(ADDRESS_A)).toEqual({
        data: ZERO_ADDRESS_DATA,
        address: ADDRESS_A,
      }),
  ],
  [
    'round-trips a 128-character data-tagged address',
    () => {
      const data = '01'.repeat(32),
        address = 'ab'.repeat(32),
        payload = `${data}${address}`
      expect([
        parsePaymentAddress(payload),
        formatPaymentAddress({ data, address }),
        formatPaymentAddress({ data: ZERO_ADDRESS_DATA, address }),
      ]).toEqual([{ data, address }, payload, address])
    },
  ],
  [
    'accepts 0x and uppercase manual entry',
    () =>
      expect(parsePaymentAddress(`0X${'AB'.repeat(64)}`)).toEqual({
        data: 'ab'.repeat(32),
        address: 'ab'.repeat(32),
      }),
  ],
  ...['', '0x', 'ab'.repeat(31), 'ab'.repeat(65)].map((value): ScenarioCase => [
    `rejects malformed payment address length ${value.length}`,
    () => expect(() => parsePaymentAddress(value)).toThrow(AddressError),
  ]),
]
export const secretGenerationCases: ScenarioCase[] = [
  [
    'generates independent 32-byte secrets with Web Crypto',
    async () => {
      const first = generateSecretKey(),
        second = generateSecretKey(),
        account = await accountFromSecretKey(first)
      assertSecretKey(first)
      expect([
        first instanceof Uint8Array,
        first.length === SECRET_KEY_BYTES,
        second.length === SECRET_KEY_BYTES,
        first !== second,
        /^[0-9a-f]{64}$/.test(account.publicKeyHex),
        /^[0-9a-f]{64}$/.test(account.address),
      ]).toEqual([true, true, true, true, true, true])
    },
  ],
]
export const addressValidationCases: ScenarioCase[] = [
  ...[0, 1, 31, 33, 64].map((length): ScenarioCase => [
    `rejects a ${length}-byte secret`,
    async () => {
      const secret = new Uint8Array(length)
      expect(() => assertSecretKey(secret)).toThrow(AddressError)
      await expect(derivePublicKey(secret)).rejects.toBeInstanceOf(AddressError)
      await expect(accountFromSecretKey(secret)).rejects.toBeInstanceOf(
        AddressError,
      )
    },
  ]),
  ...['', '0x', 'ab', '0xzz', '00'.repeat(31), '00'.repeat(33)].map(
    (value): ScenarioCase => [
      `rejects malformed imported secret hex (${JSON.stringify(value)})`,
      () =>
        expect(importAccountSecret(value)).rejects.toBeInstanceOf(AddressError),
    ],
  ),
  ...[0, 31, 33, 64].map((length): ScenarioCase => [
    `rejects a ${length}-byte public key`,
    () =>
      expect(() => deriveAddress(new Uint8Array(length))).toThrow(AddressError),
  ]),
  [
    'does not include secret material in error messages',
    async () => {
      const errors: unknown[] = []
      try {
        await accountFromSecretKey(new Uint8Array(33).fill(0xab))
      } catch (error) {
        errors.push(error)
      }
      expect(errors).toHaveLength(1)
      expect(String((errors[0] as Error).message)).not.toContain('ababab')
    },
  ],
]

export const unitsDisplayCases: ScenarioCase[] = [
  [
    'formats the node integer as ɛ with up to six decimals',
    () =>
      expect(
        ['1235789', '1500000', '1000000', '10', '0'].map(formatHelm),
      ).toEqual(['1.235789', '1.50', '1.00', '0.00001', '0.00']),
  ],
  [
    'trims trailing zeros but always keeps two decimals',
    () =>
      expect(['1250000', '10'].map(formatHelm)).toEqual(['1.25', '0.00001']),
  ],
  [
    'groups the whole part for reading and strips it for inputs',
    () =>
      expect([
        formatHelm('1234567890123'),
        formatHelmInput('1234567890123'),
      ]).toEqual(['1,234,567.890123', '1234567.890123']),
  ],
  [
    'does not invent a balance for null or malformed input',
    () =>
      expect([formatHelm(null), formatHelm('not-a-number')]).toEqual([
        '—',
        '—',
      ]),
  ],
  [
    'shows the raw micro-helm integer with grouping and no decimals',
    () =>
      expect(['1235789', '1000000', '10', '0', null].map(formatMicro)).toEqual([
        '1,235,789',
        '1,000,000',
        '10',
        '0',
        '—',
      ]),
  ],
  [
    'uses the selected unit for display and Max values',
    () =>
      expect([
        formatAmount('1500000', 'helm'),
        formatAmount('1500000', 'micro'),
        formatAmountInput('1500000', 'helm'),
        formatAmountInput('1500000', 'micro'),
      ]).toEqual(['1.50', '1,500,000', '1.50', '1500000']),
  ],
  [
    'accepts whole micro-helm and rejects decimals with a specific fix',
    () => {
      expect(parseAmount('1500000', 'micro')).toEqual({
        ok: true,
        micro: 1500000n,
        normalized: '1500000',
      })
      expect([
        parseAmount('1,500,000', 'micro'),
        parseMicroAmount('1.5'),
        parseMicroAmount('0'),
        parseMicroAmount('abc'),
      ]).toMatchObject([
        { ok: true, micro: 1500000n },
        {
          ok: false,
          code: 'WHOLE_ONLY',
          message:
            'Micro-helm uses whole numbers. Switch to helm for decimals.',
        },
        { ok: false, code: 'ZERO' },
        { ok: false, code: 'INVALID' },
      ])
    },
  ],
  [
    'accepts up to six decimals using integer math',
    () => {
      expect(parseHelmAmount('1.235789')).toEqual({
        ok: true,
        micro: 1235789n,
        normalized: '1.235789',
      })
      expect([parseHelmAmount('.5'), parseHelmAmount('1,234.5')]).toMatchObject(
        [
          { ok: true, micro: 500000n, normalized: '0.50' },
          { ok: true, micro: 1234500000n },
        ],
      )
    },
  ],
  [
    'rejects a seventh decimal with the specific fix',
    () => {
      const result = parseHelmAmount('0.0000001')
      expect(result.ok).toBe(false)
      if (!result.ok)
        expect([result.code, result.message]).toEqual([
          'TOO_MANY_DECIMALS',
          'Use up to 6 decimals.',
        ])
    },
  ],
  [
    'rejects negative, zero, empty, and malformed amounts',
    () =>
      expect([
        parseHelmAmount('-1'),
        parseHelmAmount('0'),
        parseHelmAmount('0.00'),
        parseHelmAmount(''),
        parseHelmAmount('abc'),
      ]).toMatchObject([
        { ok: false, code: 'NEGATIVE' },
        { ok: false, code: 'ZERO' },
        { ok: false, code: 'ZERO' },
        { ok: false, code: 'EMPTY' },
        { ok: false, code: 'INVALID' },
      ]),
  ],
  [
    'keeps the maximum inside the unsigned 64-bit range',
    () =>
      expect([
        parseHelmAmount('18446744073709.551615'),
        parseHelmAmount('18446744073709.551616'),
      ]).toMatchObject([
        { ok: true, micro: 18446744073709551615n },
        { ok: false, code: 'TOO_LARGE' },
      ]),
  ],
]

export const errorClassCases: ScenarioCase[] = [
  [
    'carries the flat error envelope fields on read errors',
    () => {
      const error = new HelmHttpError(422, 'node said no', {
        apiCode: 'invalid_transaction',
        details: { output_id: 'ab:1' },
        requestId: 'req-1',
        retryAfterSeconds: 30,
      })
      expect([
        error.status,
        error.apiCode,
        error.details,
        error.requestId,
        error.retryAfterSeconds,
      ]).toEqual([
        422,
        'invalid_transaction',
        { output_id: 'ab:1' },
        'req-1',
        30,
      ])
    },
  ],
  [
    'defaults missing envelope fields to null',
    () => {
      const error = new HelmHttpError(500, 'boom')
      expect([
        error.apiCode,
        error.details,
        error.requestId,
        error.retryAfterSeconds,
      ]).toEqual([null, null, null, null])
    },
  ],
  [
    'bounds Retry-After hints to the documented window',
    () =>
      expect(
        [0, 3601, 12].map(
          (seconds) =>
            new HelmHttpError(429, 'slow down', { retryAfterSeconds: seconds })
              .retryAfterSeconds,
        ),
      ).toEqual([null, null, 12]),
  ],
  [
    'guarantees a retry hint on rate limits',
    () =>
      expect(
        [12, 0, 99_999, 12].map(
          (seconds) => new HelmRateLimitedError('slow down', seconds),
        ),
      ).toMatchObject([
        { retryAfterSeconds: 12 },
        { retryAfterSeconds: 60 },
        { retryAfterSeconds: 60 },
        { retryAfterSeconds: 12, status: 429 },
      ]),
  ],
  [
    'classifies transient node unavailability without calling it a rejection',
    () => {
      const error = new HelmNodeUnavailableError('node is busy', {
        apiCode: 'node_busy',
      })
      expect([
        error.status,
        error.apiCode,
        isNodeUnavailable(error),
        isHelmNodeRejectedError(error),
      ]).toEqual([503, 'node_busy', true, false])
    },
  ],
  ...(
    [
      [400, 'invalid_request'],
      [409, 'conflict'],
      [422, 'invalid_transaction'],
    ] as const
  ).map(([status, apiCode]): ScenarioCase => [
    `covers definitive broadcast rejection ${status} ${apiCode}`,
    () => {
      const error = new HelmNodeRejectedError(status, 'rejected', { apiCode })
      expect([
        isHelmNodeRejectedError(error),
        error.status,
        error.apiCode,
      ]).toEqual([true, status, apiCode])
    },
  ]),
  [
    'detects rate limits without message text',
    () =>
      expect([
        isRateLimited(new HelmRateLimitedError('slow', 5)),
        isRateLimited(new HelmHttpError(429, 'slow')),
      ]).toEqual([true, false]),
  ],
]

const HEX_HASH_LOWER = 'ab'.repeat(32)
export const hexCodecCases: ScenarioCase[] = [
  [
    'normalizes an optional prefix and uppercase digits to lowercase',
    () =>
      expect([
        assertHex(`0X${'AB'.repeat(32)}`, 32, 'address'),
        assertHex(HEX_HASH_LOWER.toUpperCase(), 32),
      ]).toEqual([HEX_HASH_LOWER, HEX_HASH_LOWER]),
  ],
  [
    'requires canonical lowercase, unprefixed hex on the wire',
    () => {
      expect(assertWireHex(HEX_HASH_LOWER, 32, 'hash')).toBe(HEX_HASH_LOWER)
      const runs = [
        () => assertWireHex(HEX_HASH_LOWER.toUpperCase(), 32, 'hash'),
        () => assertWireHex(`0x${HEX_HASH_LOWER}`, 32, 'hash'),
        () => assertWireHex(` ${HEX_HASH_LOWER}`, 32, 'hash'),
        () => assertWireHex(''),
        () => assertWireHex('abc'),
      ]
      for (const run of runs) expect(run).toThrow(HexError)
    },
  ],
  ...[
    '',
    '0x',
    '0x0',
    'xyz1',
    '0x0g',
    HEX_HASH_LOWER.slice(2),
    `${HEX_HASH_LOWER}00`,
  ].map((value): ScenarioCase => [
    `rejects malformed hex value ${JSON.stringify(value)}`,
    () => expect(() => assertHex(value, 32, 'hash')).toThrow(HexError),
  ]),
  [
    'rejects odd-length and empty byte conversions',
    () => {
      expect(() => toBytes('abc', undefined, 'witness')).toThrow(HexError)
      expect(() => toBytes('', 32, 'hash')).toThrow(HexError)
    },
  ],
  [
    'converts between bytes and normalized hex',
    () =>
      expect({
        bytes: toBytes('0x00Ff80', undefined, 'bytes'),
        hex: toHex(new Uint8Array([0, 15, 16, 255])),
      }).toEqual({ bytes: new Uint8Array([0, 255, 128]), hex: '000f10ff' }),
  ],
  [
    'allows an empty byte string for the standard empty witness',
    () =>
      expect({
        bytes: toBytes('', undefined, 'witness'),
        hex: toHex(new Uint8Array()),
      }).toEqual({ bytes: new Uint8Array(), hex: '' }),
  ],
  [
    'encodes zero and the maximum u64 as exactly eight bytes',
    () =>
      expect([
        u64be(0n),
        u64be(18446744073709551615n),
        u64be(9007199254740993n),
      ]).toEqual([
        new Uint8Array(8),
        new Uint8Array(8).fill(255),
        new Uint8Array([0, 32, 0, 0, 0, 0, 0, 1]),
      ]),
  ],
  [
    'rejects u64 values outside the unsigned 64-bit range',
    () => {
      expect(() => u64be(-1n)).toThrow(HexError)
      expect(() => u64be(18446744073709551616n)).toThrow(HexError)
    },
  ],
  [
    'encodes fixed-width count vectors without a host-width helper',
    () =>
      expect([u64be(1n), toHex(u64be(256n))]).toEqual([
        new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]),
        '0000000000000100',
      ]),
  ],
]
