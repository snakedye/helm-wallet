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

const TIP_HASH = 'ab'.repeat(32)
const BLOCK_HASH = 'cd'.repeat(32)
const PUBLIC_KEY = '56'.repeat(32)

const HELM_03_GENESIS = '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'
const HELM_03_NETWORK = '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
const MAX_U64 = '18446744073709551615'
const MAX_U128 = '340282366920938463463374607431768211455'
const LARGE_WORK = (1n << 300n).toString()

const revisedInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: HELM_03_GENESIS,
  tip_height: 0,
  network_name: '',
  network_id: HELM_03_NETWORK,
  genesis_hash: HELM_03_GENESIS,
  initial_supply: '18446744073709551615',
  cumulative_work: '0',
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: '18446744073709551615',
  outside_pool: '0',
  historical_available_supply: '0',
  public_key: PUBLIC_KEY,
  peers: [],
}

const legacyInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: TIP_HASH,
  tip_height: 1,
  available_supply: '2',
  public_key: PUBLIC_KEY,
  peers: ['127.0.0.1:3333'],
  cummulative_difficulty: '7a'.repeat(32),
}

const legacyQuarantineInfo = {
  ...legacyInfo,
  status: 'quarantined',
}

describe('revised NodeInfo schema', () => {
  it('rejects legacy /info shapes without decoding them', () => {
    for (const info of [legacyInfo, legacyQuarantineInfo]) {
      expect(() => decodeRevisedNodeInfo(info)).toThrow(
        HelmIncompatibleResponseError,
      )
      expect(() => parseRevisedNodeInfo(JSON.stringify(info))).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })

  it('decodes the published Helm 0.3 Genesis with no gossip namespace', () => {
    const info = parseRevisedNodeInfo(JSON.stringify(revisedInfo))
    expect(info).toEqual({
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

  it('requires the revised shape, canonical IDs, and valid unsigned fields', () => {
    for (const body of [
      JSON.stringify(legacyInfo),
      JSON.stringify({ ...revisedInfo, network_name: undefined, profile: 'helm-revised-pilot-v1' }),
      JSON.stringify({ ...revisedInfo, network_name: null }),
      JSON.stringify({ ...revisedInfo, available_supply: '2' }),
      JSON.stringify({ ...revisedInfo, genesis_hash: undefined }),
      JSON.stringify({ ...revisedInfo, genesis_hash: `0x${HELM_03_GENESIS}` }),
      JSON.stringify({ ...revisedInfo, network_id: HELM_03_NETWORK.toUpperCase() }),
      JSON.stringify({ ...revisedInfo, status: 'quarantined' }),
      JSON.stringify({ ...revisedInfo, locked_supply: 10 }),
      JSON.stringify({ ...revisedInfo, outside_pool: '18446744073709551616' }),
      JSON.stringify({ ...revisedInfo, historical_available_supply: '340282366920938463463374607431768211456' }),
      JSON.stringify({ ...revisedInfo, cumulative_work: '01' }),
      JSON.stringify({ ...revisedInfo, cumulative_work: '1'.repeat(129) }),
      JSON.stringify({ ...revisedInfo, tip_solved_difficulty: 65536 }),
      JSON.stringify({ ...revisedInfo, tip_announced_difficulty: -1 }),
      '{',
    ]) {
      expect(() => parseRevisedNodeInfo(body)).toThrow(HelmIncompatibleResponseError)
    }
  })
})

describe('transaction settlement schema', () => {
  const pending = {
    tx_hash: TIP_HASH,
    canonical: false,
    block_hash: null,
    confirmations: 0,
    credited_work: '0',
    included_height: null,
  }

  it('decodes pending and orphaned settlement with zero work', () => {
    for (const wire of [
      pending,
      { ...pending, block_hash: BLOCK_HASH, included_height: 1 },
    ]) {
      expect(parseTransactionSettlement(JSON.stringify(wire))).toEqual({
        ...wire,
        confirmations: 0n,
        credited_work: 0n,
      })
    }
  })

  it('decodes canonical work including zero at Genesis and values above 256 bits', () => {
    for (const [height, work] of [[0, '0'], [1, LARGE_WORK]] as const) {
      const wire = {
        ...pending,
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
    }
  })

  it('rejects inconsistent lifecycle combinations and malformed values', () => {
    for (const wire of [
      { ...pending, confirmations: 1 },
      { ...pending, credited_work: '1' },
      { ...pending, credited_work: '00' },
      { ...pending, credited_work: 0 },
      { ...pending, included_height: 1 },
      { ...pending, block_hash: BLOCK_HASH },
      { ...pending, block_hash: BLOCK_HASH, included_height: 4294967296 },
      { ...pending, canonical: true, confirmations: 1 },
      { ...pending, canonical: true, block_hash: BLOCK_HASH, included_height: 1 },
      { ...pending, canonical: 'false' },
      { ...pending, tx_hash: TIP_HASH.toUpperCase() },
      { ...pending, block_hash: undefined },
      { ...pending, status: 'pending' },
    ]) {
      expect(() => parseTransactionSettlement(JSON.stringify(wire))).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })
})

describe('transaction hash byte array schema', () => {
  const bytes = Array.from({ length: 32 }, (_, index) => index)

  it('normalizes a 32-element byte array to lowercase hexadecimal', () => {
    expect(parseTransactionHashBytes(JSON.stringify(bytes))).toBe(
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    )
  })

  it('requires exactly 32 byte values in the unsigned byte range', () => {
    for (const body of [
      JSON.stringify(bytes.slice(0, 31)),
      JSON.stringify([...bytes, 0]),
      JSON.stringify([...bytes.slice(0, 31), 256]),
      JSON.stringify([...bytes.slice(0, 31), -1]),
      JSON.stringify([...bytes.slice(0, 31), 1.5]),
      JSON.stringify([...bytes.slice(0, 31), '1']),
      '{"hash":[]}',
      'not json',
    ]) {
      expect(() => parseTransactionHashBytes(body)).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })
})

describe('TransactionStatus schema', () => {
  it('decodes every canonical status with confirmations and block detail', () => {
    for (const status of ['pending', 'confirmed', 'orphaned', 'unknown']) {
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
    }
  })

  it('accepts null block detail for an unmined transaction', () => {
    expect(
      decodeTransactionStatus({
        tx_hash: TIP_HASH,
        status: 'pending',
        confirmations: 0n,
        block_hash: null,
        height: null,
        fee: null,
        vsize: null,
      }),
    ).toEqual({
      tx_hash: TIP_HASH,
      status: 'pending',
      confirmations: 0n,
      block_hash: null,
      height: null,
      fee: null,
      vsize: null,
    })
  })

  it('rejects unknown statuses, bad hashes, and mis-typed optional fields', () => {
    const valid = `{"tx_hash":"${TIP_HASH}","status":"pending","confirmations":0,"block_hash":null,"height":null,"fee":null,"vsize":null}`
    for (const json of [
      valid.replace('"status":"pending"', '"status":"dropped"'),
      valid.replace(TIP_HASH, TIP_HASH.toUpperCase()),
      valid.replace('"height":null', '"height":-1'),
      valid.replace('"height":null', '"height":4294967296'),
      valid.replace('"fee":null', '"fee":"1"'),
      valid.replace('"vsize":null', '"vsize":1.5'),
      valid.replace('"confirmations":0', '"confirmations":-1'),
      valid.replace('"block_hash":null', '"block_hash":"00"'),
      valid.replace('}', ',"extra":1}'),
      valid.slice(0, -1),
    ]) {
      expect(() => parseTransactionStatus(json)).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })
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
    expect(
      decodeFeeEstimate({
        mempool_size: 0,
        mempool_vsize: 0n,
        min_fee_rate: 0,
        median_fee_rate: 0,
        max_fee_rate: 0,
        suggested_fee_rate: 0,
        suggested_fee: null,
      }).suggested_fee,
    ).toBeNull()
  })

  it('rejects non-finite or negative rates and mis-typed sizes', () => {
    const base = {
      mempool_size: 0,
      mempool_vsize: 0n,
      min_fee_rate: 0,
      median_fee_rate: 0,
      max_fee_rate: 0,
      suggested_fee_rate: 0,
      suggested_fee: null,
    }
    for (const value of [
      { ...base, min_fee_rate: Number.NaN },
      { ...base, max_fee_rate: Number.POSITIVE_INFINITY },
      { ...base, suggested_fee_rate: -1 },
      { ...base, mempool_size: -1 },
      { ...base, mempool_size: 1.5 },
      { ...base, mempool_vsize: -1n },
      { ...base, suggested_fee: -1n },
      { ...base, extra: true },
    ]) {
      expect(() => decodeFeeEstimate(value)).toThrow(HelmIncompatibleResponseError)
    }
  })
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
    const message = `bad\u0000node\nresponse ${'x'.repeat(900)}`
    const envelope = parseNodeErrorEnvelope(
      JSON.stringify({
        code: 'invalid_transaction',
        message,
        details: null,
        request_id: '',
      }),
    )
    expect(envelope.message).not.toContain('\u0000')
    expect(envelope.message.length).toBeLessThanOrEqual(512)
    expect(envelope.details).toBeNull()
  })

  it('accepts absent details and request id but rejects unknown or malformed fields', () => {
    expect(parseNodeErrorEnvelope('{"code":"conflict","message":"spent"}')).toEqual({
      code: 'conflict',
      message: 'spent',
      details: null,
      requestId: '',
    })
    for (const json of [
      '{"code":1,"message":"x"}',
      '{"code":"x"}',
      '{"message":"x"}',
      '{"code":"x","message":"y","extra":1}',
      '[]',
      'null',
      'not json',
    ]) {
      expect(() => parseNodeErrorEnvelope(json)).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })
})
