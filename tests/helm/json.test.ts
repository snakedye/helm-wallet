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
import {
  TX_HASH,
  expectedWalletEntry,
  invalidMempoolJsonCases,
  invalidPageCases,
  invalidTransactionDecodeCases,
  invalidTransactionSerializeCases,
  invalidTransactionTextCases,
  invalidU64Tokens,
  invalidWalletEntryCases,
  invalidWalletOutputVersionCases,
  malformedJsonCases,
  maxTransactionJson,
  nonNumericAmountTokens,
  nonzeroMempoolVersions,
  pageJson,
  transaction,
  transactionJson,
  v0MempoolJson,
  validMempoolJson,
  walletEntryJson,
  walletOutputVersions,
} from '../fixtures/helmCodecScenario'

const rejectsJson = (run: () => unknown) => expect(run).toThrow(HelmJsonError)

describe('lossless JSON numbers', () => {
  it('parses u64 tokens without passing through a JavaScript number', () => {
    expect([
      parseU64(parseJson('0'), 'amount'),
      parseU64(parseJson('9007199254740993'), 'amount'),
      parseU64(parseJson('18446744073709551615'), 'amount'),
      parseU64(1n, 'amount'),
    ]).toEqual([0n, 9007199254740993n, MAX_U64, 1n])
    rejectsJson(() => parseU64(-1n, 'amount'))
    rejectsJson(() => parseU64(MAX_U64 + 1n, 'amount'))
  })
  it.each(invalidU64Tokens)('rejects invalid u64 token %s', (token) =>
    rejectsJson(() => parseTransaction(transactionJson(token))),
  )
  it.each(nonNumericAmountTokens)(
    'rejects non-numeric amount token %s',
    (token) => rejectsJson(() => parseTransaction(transactionJson(token))),
  )
  it('serializes bigint values through lossless-json', () =>
    expect(
      stringifyJson({
        zero: 0n,
        aboveSafeInteger: 9007199254740993n,
        max: MAX_U64,
      }),
    ).toBe(
      '{"zero":0,"aboveSafeInteger":9007199254740993,"max":18446744073709551615}',
    ))
  it.each(malformedJsonCases)(
    'rejects malformed JSON input with %s',
    (_name, text) => rejectsJson(() => parseJson(text as string)),
  )
})

describe('mempool entry codec', () => {
  it('decodes a pending transaction together with its fee', () => {
    const expected = [{ transaction: transaction(1n), fee: MAX_U64 }]
    expect(parseMempoolEntries(validMempoolJson)).toEqual(expected)
    expect(
      decodeMempoolEntry(parseJson(validMempoolJson.slice(1, -1))),
    ).toEqual(expected[0])
  })
  it.each(nonzeroMempoolVersions)(
    'decodes ordinary mempool transactions with V%i output',
    (version) => {
      const json = `[{"transaction":${transactionJson('1').replace('"version":1', `"version":${version}`)},"fee":1}]`
      expect(parseMempoolEntries(json)).toEqual([
        {
          transaction: {
            ...transaction(1n),
            outputs: [{ ...transaction(1n).outputs[0], version }],
          },
          fee: 1n,
        },
      ])
    },
  )
  it('rejects V0 in mempool transactions and keeps broadcast stringify V1-only', () => {
    rejectsJson(() => parseMempoolEntries(v0MempoolJson))
    rejectsJson(() =>
      stringifyTransaction({
        ...transaction(1n),
        outputs: [{ ...transaction(1n).outputs[0], version: 4 } as never],
      }),
    )
  })
  it('accepts an empty mempool', () =>
    expect(parseMempoolEntries('[]')).toEqual([]))
  it.each(invalidMempoolJsonCases)(
    'rejects malformed mempool response with %s',
    (_name, json) => rejectsJson(() => parseMempoolEntries(json)),
  )
})

describe('Transaction wire codec', () => {
  it('round-trips inputs, outputs, public keys, witnesses, and signatures', () => {
    const value = transaction(MAX_U64)
    value.inputs[0].witness = '00ff'
    value.outputs.push({ ...value.outputs[0], amount: 9007199254740993n })
    const json = stringifyTransaction(value)
    expect(json).toBe(maxTransactionJson())
    expect([
      parseTransaction(json),
      decodeTransaction(parseJson(json)),
    ]).toEqual([value, value])
  })
  it.each(invalidTransactionDecodeCases)(
    'rejects transaction wire value with %s',
    (_name, value) => rejectsJson(() => decodeTransaction(value)),
  )
  it.each(invalidTransactionTextCases)(
    'rejects malformed transaction field: %s',
    (_name, json) => rejectsJson(() => parseTransaction(json)),
  )
  it.each(invalidTransactionSerializeCases)(
    'rejects invalid domain value before stringify: %s',
    (_name, value) => rejectsJson(() => stringifyTransaction(value)),
  )
})

describe('wallet output listing codec', () => {
  it.each(walletOutputVersions)(
    'decodes V%i output version with its spend state',
    (version) =>
      expect(
        decodeWalletOutputEntry(
          parseJson(walletEntryJson(version, true, true)),
        ),
      ).toEqual(expectedWalletEntry(version)),
  )
  it('decodes an empty page and a cursor-terminated page', () => {
    expect(parseUtxoPage(pageJson(''))).toEqual({
      items: [],
      next_cursor: null,
    })
    const cursor = `${TX_HASH}:7`,
      page = parseUtxoPage(pageJson(walletEntryJson(), cursor))
    expect([page.next_cursor, page.items.length]).toEqual([cursor, 1])
  })
  it.each(invalidWalletOutputVersionCases)(
    'rejects %s output version',
    (_name, version) =>
      rejectsJson(() =>
        decodeWalletOutputEntry(parseJson(walletEntryJson(version))),
      ),
  )
  it.each(invalidWalletEntryCases)(
    'rejects wallet entry with %s',
    (_name, json) =>
      rejectsJson(() => decodeWalletOutputEntry(parseJson(json))),
  )
  it.each(invalidPageCases)(
    'rejects malformed UTXO page with %s',
    (_name, json) => rejectsJson(() => parseUtxoPage(json)),
  )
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
    expect([
      page.items.map((entry) => entry.output.version),
      page.items.map((entry) => entry.spent_in_mempool),
    ]).toEqual([
      [2, 3, 4, 255],
      [false, true, false, true],
    ])
  })
  it('accepts the largest byte index in a cursor', () =>
    expect(
      decodeUtxoPage(parseJson(pageJson('', `${TX_HASH}:255`))).next_cursor,
    ).toBe(`${TX_HASH}:255`))
})
