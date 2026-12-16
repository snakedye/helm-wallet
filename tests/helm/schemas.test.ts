import { describe, expect, it } from 'vitest'

import { HelmIncompatibleResponseError } from '../../src/lib/helm/errors'
import {
  REVISED_PILOT_BINDING,
  decodeFeeEstimate,
  decodeNodeInfo,
  decodeTransactionStatus,
  parseFeeEstimate,
  parseNodeErrorEnvelope,
  parseNodeInfo,
  parseRevisedNodeInfo,
  parseTransactionHashBytes,
  parseTransactionSettlement,
  parseTransactionStatus,
} from '../../src/lib/helm/schemas'

const TIP_HASH = 'ab'.repeat(32)
const BLOCK_HASH = 'cd'.repeat(32)
const PUBLIC_KEY = '56'.repeat(32)
const DIFFICULTY = '7a'.repeat(32)

function objectBody(fields: Record<string, string>): string {
  return `{${Object.entries(fields)
    .map(([key, value]) => `"${key}":${value}`)
    .join(',')}}`
}

function infoFields(overrides: Record<string, string> = {}, omit: string[] = []): Record<string, string> {
  const fields: Record<string, string> = {
    status: '"ok"',
    syncing: 'false',
    tip_hash: `"${TIP_HASH}"`,
    tip_height: '1',
    available_supply: '2',
    public_key: `"${PUBLIC_KEY}"`,
    peers: '["127.0.0.1:3333"]',
    cummulative_difficulty: `"${DIFFICULTY}"`,
    ...overrides,
  }
  for (const key of omit) {
    delete fields[key]
  }
  return fields
}

describe('NodeInfo schema', () => {
  it('decodes every required field and preserves full u64 values as bigint', () => {
    const info = parseNodeInfo(
      objectBody(
        infoFields({
          tip_height: '9007199254740993',
          available_supply: '18446744073709551615',
        }),
      ),
    )

    expect(info).toEqual({
      status: 'ok',
      syncing: false,
      tip_hash: TIP_HASH,
      tip_height: 9007199254740993n,
      available_supply: 18446744073709551615n,
      public_key: PUBLIC_KEY,
      peers: ['127.0.0.1:3333'],
      cummulative_difficulty: DIFFICULTY,
    })
  })

  it('accepts a direct decoded value including the quarantined status', () => {
    const info = decodeNodeInfo({
      status: 'quarantined',
      syncing: true,
      tip_hash: TIP_HASH,
      tip_height: 3n,
      available_supply: 4n,
      public_key: PUBLIC_KEY,
      peers: [],
      cummulative_difficulty: DIFFICULTY,
    })

    expect(info.status).toBe('quarantined')
    expect(info.syncing).toBe(true)
    expect(info.tip_height).toBe(3n)
    expect(info.available_supply).toBe(4n)
    expect(info.peers).toEqual([])
  })

  it('rejects unknown status values and non-boolean sync flags', () => {
    for (const fields of [
      infoFields({ status: '"reindex_required"' }),
      infoFields({ status: '"degraded"' }),
      infoFields({ syncing: '1' }),
    ]) {
      expect(() => parseNodeInfo(objectBody(fields))).toThrow(
        HelmIncompatibleResponseError,
      )
    }
  })

  it('rejects missing and extra fields', () => {
    expect(() => parseNodeInfo(objectBody(infoFields({}, ['peers'])))).toThrow(
      HelmIncompatibleResponseError,
    )
    expect(() => parseNodeInfo(objectBody(infoFields({ extra: '1' })))).toThrow(
      HelmIncompatibleResponseError,
    )
  })

  it('rejects malformed hashes and public keys', () => {
    const cases = [
      infoFields({ tip_hash: `"${TIP_HASH.toUpperCase()}"` }),
      infoFields({ tip_hash: `"0x${TIP_HASH}"` }),
      infoFields({ tip_hash: `"${TIP_HASH.slice(2)}"` }),
      infoFields({ public_key: `"${PUBLIC_KEY.slice(2)}"` }),
      infoFields({ cummulative_difficulty: `"${DIFFICULTY.toUpperCase()}"` }),
    ]

    for (const fields of cases) {
      expect(() => parseNodeInfo(objectBody(fields))).toThrow(HelmIncompatibleResponseError)
    }
  })

  it('rejects invalid u64 values without precision loss', () => {
    const cases = [
      infoFields({ tip_height: '"1"' }),
      infoFields({ tip_height: '-1' }),
      infoFields({ tip_height: '1.5' }),
      infoFields({ tip_height: '18446744073709551616' }),
      infoFields({ available_supply: '9007199254740993.5' }),
    ]

    for (const fields of cases) {
      expect(() => parseNodeInfo(objectBody(fields))).toThrow(HelmIncompatibleResponseError)
    }
  })

  it('requires peers to be an array of strings', () => {
    expect(() => parseNodeInfo(objectBody(infoFields({ peers: '"[]"' })))).toThrow(
      HelmIncompatibleResponseError,
    )
    expect(() => parseNodeInfo(objectBody(infoFields({ peers: '[1]' })))).toThrow(
      HelmIncompatibleResponseError,
    )
  })

  it('rejects invalid JSON as an incompatible response', () => {
    expect(() => parseNodeInfo('{')).toThrow(HelmIncompatibleResponseError)
    expect(() => parseNodeInfo('null')).toThrow(HelmIncompatibleResponseError)
  })
})

const PILOT_GENESIS = 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'
const PILOT_NETWORK = '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
const MAX_U64 = '18446744073709551615'
const MAX_U128 = '340282366920938463463374607431768211455'
const LARGE_WORK = (1n << 300n).toString()

const revisedInfo = {
  status: 'ok',
  syncing: false,
  tip_hash: PILOT_GENESIS,
  tip_height: 0,
  profile: 'helm-revised-pilot-v1',
  network_id: PILOT_NETWORK,
  genesis_hash: PILOT_GENESIS,
  initial_supply: '1000000',
  cumulative_work: '0',
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: '1000000',
  outside_pool: '0',
  historical_available_supply: '0',
  public_key: PUBLIC_KEY,
  peers: [],
}

describe('revised NodeInfo schema', () => {
  it('decodes the published pilot Genesis and exposes its binding', () => {
    const info = parseRevisedNodeInfo(JSON.stringify(revisedInfo))
    expect(info).toEqual({
      ...revisedInfo,
      tip_height: 0n,
      initial_supply: 1000000n,
      cumulative_work: 0n,
      locked_supply: 1000000n,
      outside_pool: 0n,
      historical_available_supply: 0n,
    })
    expect(REVISED_PILOT_BINDING).toEqual({
      networkId: PILOT_NETWORK,
      genesisHash: PILOT_GENESIS,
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
      objectBody(infoFields()),
      JSON.stringify({ ...revisedInfo, available_supply: '2' }),
      JSON.stringify({ ...revisedInfo, genesis_hash: undefined }),
      JSON.stringify({ ...revisedInfo, genesis_hash: `0x${PILOT_GENESIS}` }),
      JSON.stringify({ ...revisedInfo, network_id: PILOT_NETWORK.toUpperCase() }),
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
