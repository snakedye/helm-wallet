import { describe, expect, it } from 'vitest'
import { HelmIncompatibleResponseError } from '../../src/lib/helm/errors'
import {
  HELM_03_BINDING,
  decodeFeeEstimate,
  decodeRevisedNodeInfo,
  decodeTransactionStatus,
  parseFeeEstimate,
  parseNodeErrorEnvelope,
  parseRevisedNodeInfo,
  parseTransactionHashBytes,
  parseTransactionSettlement,
  parseTransactionStatus,
} from '../../src/lib/helm/schemas'
import {
  BLOCK_HASH,
  HELM_03_GENESIS,
  HELM_03_NETWORK,
  LARGE_WORK,
  MAX_U64,
  MAX_U128,
  TIP_HASH,
  canonicalSettlementCases,
  feeEstimateBase,
  invalidFeeEstimateCases,
  invalidNodeErrorCases,
  invalidRevisedInfoCases,
  invalidSettlementCases,
  invalidTransactionHashCases,
  invalidTransactionStatusCases,
  legacyInfoCases,
  pendingSettlement,
  revisedInfo,
  transactionHashBytes,
  zeroWorkSettlementCases,
} from '../fixtures/helmCodecScenario'

const rejects = (run: () => unknown) =>
  expect(run).toThrow(HelmIncompatibleResponseError)

describe('revised NodeInfo schema', () => {
  it.each(legacyInfoCases)(
    'rejects %s /info shapes without decoding them',
    (_name, info) => {
      rejects(() => decodeRevisedNodeInfo(info))
      rejects(() => parseRevisedNodeInfo(JSON.stringify(info)))
    },
  )
  it('decodes the published Helm 0.3 Genesis with no gossip namespace', () => {
    expect(parseRevisedNodeInfo(JSON.stringify(revisedInfo))).toEqual({
      ...revisedInfo,
      tip_height: 0n,
      initial_supply: 18446744073709551615n,
      cumulative_work: 0n,
      locked_supply: 18446744073709551615n,
      outside_pool: 0n,
      historical_available_supply: 0n,
    })
    expect(HELM_03_BINDING).toEqual({
      networkId: HELM_03_NETWORK,
      genesisHash: HELM_03_GENESIS,
    })
  })
  it('preserves exact u64 and u128 values and work above 256 bits', () => {
    const body = JSON.stringify({
      ...revisedInfo,
      initial_supply: MAX_U64,
      locked_supply: MAX_U64,
      historical_available_supply: MAX_U128,
      cumulative_work: LARGE_WORK,
    }).replace('"tip_height":0', `"tip_height":${MAX_U64}`)
    expect(parseRevisedNodeInfo(body)).toMatchObject({
      tip_height: BigInt(MAX_U64),
      initial_supply: BigInt(MAX_U64),
      locked_supply: BigInt(MAX_U64),
      historical_available_supply: BigInt(MAX_U128),
      cumulative_work: BigInt(LARGE_WORK),
    })
  })
  it.each(invalidRevisedInfoCases)(
    'rejects revised NodeInfo with %s',
    (_name, body) => {
      rejects(() => parseRevisedNodeInfo(body))
    },
  )
})

describe('transaction settlement schema', () => {
  it.each(zeroWorkSettlementCases)(
    'decodes %s settlement with zero work',
    (_name, wire) => {
      expect(parseTransactionSettlement(JSON.stringify(wire))).toEqual({
        ...wire,
        confirmations: 0n,
        credited_work: 0n,
      })
    },
  )
  it.each(canonicalSettlementCases)(
    'decodes canonical work at height %i including %s',
    (_name, height, work) => {
      const wire = {
        ...pendingSettlement,
        canonical: true,
        block_hash: BLOCK_HASH,
        confirmations: 1,
        credited_work: work,
        included_height: height,
      }
      expect(parseTransactionSettlement(JSON.stringify(wire))).toEqual({
        ...wire,
        confirmations: 1n,
        credited_work: BigInt(work),
      })
    },
  )
  it.each(invalidSettlementCases)(
    'rejects settlement with %s',
    (_name, wire) => {
      rejects(() => parseTransactionSettlement(JSON.stringify(wire)))
    },
  )
})

describe('transaction hash byte array schema', () => {
  it('normalizes a 32-element byte array to lowercase hexadecimal', () => {
    expect(
      parseTransactionHashBytes(JSON.stringify(transactionHashBytes)),
    ).toBe('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
  })
  it.each(invalidTransactionHashCases)(
    'rejects transaction hash bytes with %s',
    (_name, body) => {
      rejects(() => parseTransactionHashBytes(body))
    },
  )
})

describe('TransactionStatus schema', () => {
  it.each(['pending', 'confirmed', 'orphaned', 'unknown'])(
    'decodes %s status with confirmations and block detail',
    (status) => {
      expect(
        parseTransactionStatus(
          `{"tx_hash":"${TIP_HASH}","status":"${status}","confirmations":6,"block_hash":"${BLOCK_HASH}","height":12,"fee":18446744073709551615,"vsize":250}`,
        ),
      ).toEqual({
        tx_hash: TIP_HASH,
        status,
        confirmations: 6n,
        block_hash: BLOCK_HASH,
        height: 12,
        fee: 18446744073709551615n,
        vsize: 250n,
      })
    },
  )
  it('accepts null block detail for an unmined transaction', () => {
    const status = {
      tx_hash: TIP_HASH,
      status: 'pending' as const,
      confirmations: 0n,
      block_hash: null,
      height: null,
      fee: null,
      vsize: null,
    }
    expect(decodeTransactionStatus(status)).toEqual(status)
  })
  it.each(invalidTransactionStatusCases)(
    'rejects TransactionStatus with %s',
    (_name, json) => {
      rejects(() => parseTransactionStatus(json))
    },
  )
})

describe('FeeEstimate schema', () => {
  it('decodes rates, u64 sizes, and a suggested absolute fee', () => {
    expect(
      parseFeeEstimate(
        '{"mempool_size":2,"mempool_vsize":18446744073709551615,"min_fee_rate":0,"median_fee_rate":1.5,"max_fee_rate":2,"suggested_fee_rate":1.5,"suggested_fee":375}',
      ),
    ).toEqual({
      mempool_size: 2,
      mempool_vsize: 18446744073709551615n,
      min_fee_rate: 0,
      median_fee_rate: 1.5,
      max_fee_rate: 2,
      suggested_fee_rate: 1.5,
      suggested_fee: 375n,
    })
  })
  it('keeps a missing suggested fee as null', () => {
    expect(decodeFeeEstimate(feeEstimateBase).suggested_fee).toBeNull()
  })
  it.each(invalidFeeEstimateCases)(
    'rejects FeeEstimate with %s',
    (_name, value) => {
      rejects(() => decodeFeeEstimate(value))
    },
  )
})

describe('flat node error envelope', () => {
  it('decodes code, message, details, and request id', () => {
    expect(
      parseNodeErrorEnvelope(
        '{"code":"duplicate_transaction","message":"already pending","details":{"tx_hash":"ab"},"request_id":"req-1"}',
      ),
    ).toEqual({
      code: 'duplicate_transaction',
      message: 'already pending',
      details: { tx_hash: 'ab' },
      requestId: 'req-1',
    })
  })
  it('sanitizes and bounds the message', () => {
    const envelope = parseNodeErrorEnvelope(
      JSON.stringify({
        code: 'invalid_transaction',
        message: `bad\u0000node\nresponse ${'x'.repeat(900)}`,
        details: null,
        request_id: '',
      }),
    )
    expect([
      envelope.message.includes('\u0000'),
      envelope.message.length <= 512,
      envelope.details,
    ]).toEqual([false, true, null])
  })
  it('accepts absent details and request id', () => {
    expect(
      parseNodeErrorEnvelope('{"code":"conflict","message":"spent"}'),
    ).toEqual({
      code: 'conflict',
      message: 'spent',
      details: null,
      requestId: '',
    })
  })
  it.each(invalidNodeErrorCases)(
    'rejects node error envelope with %s',
    (_name, json) => {
      rejects(() => parseNodeErrorEnvelope(json))
    },
  )
})
