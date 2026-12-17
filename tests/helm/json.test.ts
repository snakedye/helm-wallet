import { describe, expect, it } from 'vitest'

import {
  HelmJsonError,
  MAX_U64,
  decodeMempoolEntry,
  decodeTransaction,
  decodeUtxoPage,
  decodeWalletOutputEntry,
  parseJson,
  parseMempoolEntries,
  parseTransaction,
  parseU64,
  parseUtxoPage,
  stringifyJson,
  stringifyTransaction,
} from '../../src/lib/helm/json'
import type { Transaction } from '../../src/lib/helm/types'

const TX_HASH = '01ab'.repeat(16)
const DATA = '00'.repeat(32)
const COMMITMENT = '23cd'.repeat(16)
const PUBLIC_KEY = '45ef'.repeat(16)
const SIGNATURE = 'ab'.repeat(64)

function transaction(amount: bigint): Transaction {
  return {
    inputs: [
      {
        output_id: { tx_hash: TX_HASH, index: 7 },
        public_key: PUBLIC_KEY,
        witness: '',
        signature: SIGNATURE,
      },
    ],
    outputs: [
      {
        version: 1,
        amount,
        data: DATA,
        commitment: COMMITMENT,
      },
    ],
  }
}

function transactionJson(amountToken: string): string {
  return `{"inputs":[{"output_id":{"tx_hash":"${TX_HASH}","index":7},"public_key":"${PUBLIC_KEY}","witness":"","signature":"${SIGNATURE}"}],"outputs":[{"version":1,"amount":${amountToken},"data":"${DATA}","commitment":"${COMMITMENT}"}]}`
}

describe('lossless JSON numbers', () => {
  it('parses u64 tokens without passing through a JavaScript number', () => {
    expect(parseU64(parseJson('0'), 'amount')).toBe(0n)
    expect(parseU64(parseJson('9007199254740993'), 'amount')).toBe(9007199254740993n)
    expect(parseU64(parseJson('18446744073709551615'), 'amount')).toBe(MAX_U64)
    expect(parseU64(1n, 'amount')).toBe(1n)
    expect(() => parseU64(-1n, 'amount')).toThrow(HelmJsonError)
    expect(() => parseU64(MAX_U64 + 1n, 'amount')).toThrow(HelmJsonError)
  })

  it.each(['-1', '1.5', '1.0', '1e3', '1E3', '18446744073709551616'])(
    'rejects invalid u64 token %s',
    (token) => {
      expect(() => parseTransaction(transactionJson(token))).toThrow(HelmJsonError)
    },
  )

  it('rejects string, null, array, and object amounts', () => {
    for (const token of ['"1"', 'null', '[]', '{}', 'true']) {
      expect(() => parseTransaction(transactionJson(token))).toThrow(HelmJsonError)
    }
  })

  it('serializes bigint values through lossless-json', () => {
    expect(stringifyJson({ zero: 0n, aboveSafeInteger: 9007199254740993n, max: MAX_U64 })).toBe(
      '{"zero":0,"aboveSafeInteger":9007199254740993,"max":18446744073709551615}',
    )
  })

  it('rejects malformed JSON and non-string input with a codec error', () => {
    for (const json of ['', '{', '{"amount":1,}', '[1,]', '{"amount":01}']) {
      expect(() => parseJson(json)).toThrow(HelmJsonError)
    }
    expect(() => parseJson(null as unknown as string)).toThrow(HelmJsonError)
  })
})

describe('mempool entry codec', () => {
  it('decodes a pending transaction together with its fee', () => {
    const json = `[{"transaction":${transactionJson('1')},"fee":18446744073709551615}]`

    expect(parseMempoolEntries(json)).toEqual([
      { transaction: transaction(1n), fee: MAX_U64 },
    ])
    expect(
      decodeMempoolEntry(parseJson(json.slice(1, -1))),
    ).toEqual({ transaction: transaction(1n), fee: MAX_U64 })
  })

  it('decodes ordinary mempool transactions with nonzero output versions', () => {
    for (const version of [2, 3, 4, 255]) {
      const json = `[{"transaction":${transactionJson('1').replace(
        '"version":1',
        `"version":${version}`,
      )},"fee":1}]`
      expect(parseMempoolEntries(json)).toEqual([
        {
          transaction: {
            ...transaction(1n),
            outputs: [{ ...transaction(1n).outputs[0], version }],
          },
          fee: 1n,
        },
      ])
    }
  })

  it('rejects V0 in mempool transactions and keeps broadcast stringify V1-only', () => {
    const v0 = `[{"transaction":${transactionJson('1').replace(
      '"version":1',
      '"version":0',
    )},"fee":1}]`
    expect(() => parseMempoolEntries(v0)).toThrow(HelmJsonError)
    expect(() =>
      stringifyTransaction({
        ...transaction(1n),
        outputs: [{ ...transaction(1n).outputs[0], version: 4 } as never],
      }),
    ).toThrow(HelmJsonError)
  })

  it('accepts an empty mempool', () => {
    expect(parseMempoolEntries('[]')).toEqual([])
  })

  it('rejects malformed entries and non-array responses', () => {
    const entry = `{"transaction":${transactionJson('1')},"fee":1}`
    for (const json of [
      '{}',
      'null',
      `${entry} extra`,
      `{"transaction":${transactionJson('1')}}`,
      `{"transaction":${transactionJson('1')},"fee":"1"}`,
      `{"transaction":${transactionJson('1')},"fee":-1}`,
      `{"transaction":${transactionJson('1')},"fee":1,"extra":true}`,
      `{"transaction":{"inputs":[]},"fee":1}`,
    ]) {
      expect(() => parseMempoolEntries(`[${json}]`)).toThrow(HelmJsonError)
    }
    expect(() => parseMempoolEntries(entry)).toThrow(HelmJsonError)
  })
})

describe('Transaction wire codec', () => {
  it('round-trips inputs, outputs, public keys, witnesses, and signatures', () => {
    const value = transaction(MAX_U64)
    value.inputs[0].witness = '00ff'
    value.outputs.push({ ...value.outputs[0], amount: 9007199254740993n })

    const json = stringifyTransaction(value)

    expect(json).toBe(
      transactionJson(MAX_U64.toString())
        .replace('"witness":""', '"witness":"00ff"')
        .replace(']}', `,{"version":1,"amount":9007199254740993,"data":"${DATA}","commitment":"${COMMITMENT}"}]}`),
    )
    expect(parseTransaction(json)).toEqual(value)
    expect(decodeTransaction(parseJson(json))).toEqual(value)
  })

  it('rejects wrong transaction arrays and missing or additional fields', () => {
    const value = transaction(1n)

    expect(() => decodeTransaction({ outputs: value.outputs })).toThrow(HelmJsonError)
    expect(() => decodeTransaction({ ...value, inputs: {} })).toThrow(HelmJsonError)
    expect(() => decodeTransaction({ ...value, outputs: {} })).toThrow(HelmJsonError)
    expect(() => decodeTransaction({ ...value, extra: null })).toThrow(HelmJsonError)
    expect(() => decodeTransaction({ ...value, inputs: [null] })).toThrow(HelmJsonError)
  })

  it('rejects malformed public keys, witnesses, and signatures', () => {
    const valid = transactionJson('1')
    const mutations = [
      valid.replace(PUBLIC_KEY, PUBLIC_KEY.slice(2)),
      valid.replace(PUBLIC_KEY, PUBLIC_KEY.toUpperCase()),
      valid.replace('"witness":""', '"witness":"0"'),
      valid.replace('"witness":""', '"witness":"0x00"'),
      valid.replace(SIGNATURE, SIGNATURE.slice(2)),
      valid.replace(SIGNATURE, SIGNATURE.toUpperCase()),
    ]

    for (const json of mutations) {
      expect(() => parseTransaction(json)).toThrow(HelmJsonError)
    }
  })

  it('rejects invalid domain values instead of emitting lossy or malformed JSON', () => {
    const negative = transaction(-1n)
    const overflow = transaction(MAX_U64 + 1n)
    const wrongAmountType = transaction(1n) as unknown as { outputs: Array<{ amount: unknown }> }
    wrongAmountType.outputs[0].amount = 1
    const nullInput = { ...transaction(1n), inputs: [null] } as unknown as Transaction
    const nullOutput = { ...transaction(1n), outputs: [null] } as unknown as Transaction

    expect(() => stringifyTransaction(negative)).toThrow(HelmJsonError)
    expect(() => stringifyTransaction(overflow)).toThrow(HelmJsonError)
    expect(() => stringifyTransaction(wrongAmountType as unknown as Transaction)).toThrow(HelmJsonError)
    expect(() => stringifyTransaction(nullInput)).toThrow(HelmJsonError)
    expect(() => stringifyTransaction(nullOutput)).toThrow(HelmJsonError)
    expect(() =>
      stringifyTransaction({ ...transaction(1n), extra: true } as unknown as Transaction),
    ).toThrow(HelmJsonError)
    expect(() =>
      stringifyTransaction({
        ...transaction(1n),
        outputs: [{ ...transaction(1n).outputs[0], extra: true }],
      } as unknown as Transaction),
    ).toThrow(HelmJsonError)
  })
})

function walletEntryJson(
  version = 1,
  spentInMempool = false,
  pending = false,
): string {
  return `{"id":{"tx_hash":"${TX_HASH}","index":7},"output":{"version":${version},"amount":9007199254740993,"data":"${DATA}","commitment":"${COMMITMENT}"},"spent_in_mempool":${spentInMempool},"pending":${pending}}`
}

function pageJson(items: string, nextCursor: string | null = null): string {
  return `{"items":[${items}],"next_cursor":${nextCursor === null ? 'null' : `"${nextCursor}"`}}`
}

describe('wallet output listing codec', () => {
  it('decodes every nonzero output version with its spend state', () => {
    for (const version of [1, 2, 3, 4, 255] as const) {
      const entry = decodeWalletOutputEntry(
        parseJson(walletEntryJson(version, true, true)),
      )
      expect(entry).toEqual({
        id: { tx_hash: TX_HASH, index: 7 },
        output: {
          version,
          amount: 9007199254740993n,
          data: DATA,
          commitment: COMMITMENT,
        },
        spent_in_mempool: true,
        pending: true,
      })
    }
  })

  it('decodes an empty page and a cursor-terminated page', () => {
    expect(parseUtxoPage(pageJson(''))).toEqual({ items: [], next_cursor: null })

    const cursor = `${TX_HASH}:7`
    const page = parseUtxoPage(pageJson(walletEntryJson(), cursor))
    expect(page.next_cursor).toBe(cursor)
    expect(page.items).toHaveLength(1)
  })

  it('rejects V0 and invalid output versions', () => {
    for (const version of [0, -1, 1.5, 256]) {
      expect(() => decodeWalletOutputEntry(parseJson(walletEntryJson(version)))).toThrow(
        HelmJsonError,
      )
    }
  })

  it('requires exact keys, booleans, and canonical hashes', () => {
    const valid = walletEntryJson()
    for (const json of [
      valid.replace('"pending":false', '"pending":0'),
      valid.replace('"spent_in_mempool":false', '"spent_in_mempool":null'),
      valid.replace(',"pending":false', ''),
      valid.replace('"pending":false', '"pending":false,"extra":1'),
      valid.replace(TX_HASH, TX_HASH.toUpperCase()),
      valid.replace(DATA, `0x${DATA}`),
      valid.replace('"amount":9007199254740993', '"amount":"1"'),
      valid.replace('"amount":9007199254740993', '"amount":18446744073709551616'),
    ]) {
      expect(() => decodeWalletOutputEntry(parseJson(json))).toThrow(HelmJsonError)
    }
  })

  it('rejects malformed cursors, unknown page fields, and non-object bodies', () => {
    for (const json of [
      pageJson('', `${TX_HASH}:256`),
      pageJson('', `${TX_HASH}:01`),
      pageJson('', `${TX_HASH}`),
      pageJson('', `0x${TX_HASH}:1`),
      pageJson('', 'not a cursor'),
      '{"items":[],"next_cursor":null,"extra":1}',
      '{"items":{}}',
      '{"items":[]}',
      '[]',
      'null',
    ]) {
      expect(() => parseUtxoPage(json)).toThrow(HelmJsonError)
    }
  })

  it('decodes a page containing V2, V3, V4, and V255 outputs', () => {
    const page = parseUtxoPage(
      pageJson(
        [
          walletEntryJson(2, false, false),
          walletEntryJson(3, true, false),
          walletEntryJson(4, false, false),
          walletEntryJson(255, true, false),
        ].join(','),
      ),
    )
    expect(page.items.map((entry) => entry.output.version)).toEqual([
      2, 3, 4, 255,
    ])
    expect(page.items.map((entry) => entry.spent_in_mempool)).toEqual([
      false,
      true,
      false,
      true,
    ])
  })

  it('accepts the largest byte index in a cursor', () => {
    expect(decodeUtxoPage(parseJson(pageJson('', `${TX_HASH}:255`))).next_cursor).toBe(
      `${TX_HASH}:255`,
    )
  })
})
