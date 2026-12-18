import { describe, expect, it, vi } from 'vitest'
import {
  BROADCAST_PEER_CHECK_FAILED,
  BROADCAST_REJECTION_HEADER,
  NO_BROADCAST_PEERS,
} from '../../shared/helm-broadcast'
import {
  HelmAbortError,
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmNodeRejectedError,
  HelmNodeUnavailableError,
  HelmRateLimitedError,
  HelmRequestError,
  HelmSubmissionUnknownError,
  HelmTransportError,
  MAX_NODE_ERROR_TEXT,
} from '../../src/lib/helm/errors'
import { stringifyTransaction } from '../../src/lib/helm/json'
import type { Transaction } from '../../src/lib/helm/types'
import { HelmClient } from '../../src/lib/helm/client'

const NODE_URL = 'http://helm-node.test:3333',
  OTHER_NODE_URL = 'https://other-node.test/helm'
const TIP_HASH = 'ab'.repeat(32),
  BLOCK_HASH = 'cd'.repeat(32),
  PUBLIC_KEY = '56'.repeat(32)
const DIFFICULTY = '78'.repeat(32),
  ADDRESS = '9a'.repeat(32),
  ZERO_HASH = '00'.repeat(32)
const EXPECTED_HASH = '5a'.repeat(32),
  HASH = Array.from({ length: 32 }, () => 0x5a)
const LEGACY_INFO_BODY = `{"status":"ok","syncing":false,"tip_hash":"${TIP_HASH}","tip_height":9007199254740993,"available_supply":18446744073709551615,"public_key":"${PUBLIC_KEY}","peers":["127.0.0.1:3333"],"cummulative_difficulty":"${DIFFICULTY}"}`
const LEGACY_QUARANTINE_BODY = `{"status":"quarantined","syncing":false,"tip_hash":"${TIP_HASH}","tip_height":42,"available_supply":0,"public_key":"${PUBLIC_KEY}","peers":[],"cummulative_difficulty":"${DIFFICULTY}"}`
const PILOT_GENESIS =
    '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
  PILOT_NETWORK =
    '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
const REVISED_INFO_BODY = JSON.stringify({
  status: 'ok',
  syncing: false,
  tip_hash: TIP_HASH,
  tip_height: 0,
  network_name: 'helm-wallet',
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
  peers: ['127.0.0.1:3333'],
}).replace('"tip_height":0', '"tip_height":9007199254740993')
const EXPECTED_INFO = {
  status: 'ok',
  syncing: false,
  tip_hash: TIP_HASH,
  tip_height: 9007199254740993n,
  network_name: 'helm-wallet',
  network_id: PILOT_NETWORK,
  genesis_hash: PILOT_GENESIS,
  initial_supply: 1000000n,
  cumulative_work: 0n,
  tip_solved_difficulty: 0,
  tip_announced_difficulty: 4,
  locked_supply: 1000000n,
  outside_pool: 0n,
  historical_available_supply: 0n,
  public_key: PUBLIC_KEY,
  peers: ['127.0.0.1:3333'],
}
const SETTLEMENT_BODY = JSON.stringify({
  tx_hash: TIP_HASH,
  canonical: true,
  block_hash: BLOCK_HASH,
  confirmations: 6,
  credited_work: (1n << 300n).toString(),
  included_height: 12,
})
const EXPECTED_SETTLEMENT = {
  tx_hash: TIP_HASH,
  canonical: true,
  block_hash: BLOCK_HASH,
  confirmations: 6n,
  credited_work: 1n << 300n,
  included_height: 12,
}
const UTXO_PAGE_BODY = `{"items":[{"id":{"tx_hash":"${TIP_HASH}","index":0},"output":{"version":1,"amount":9007199254740993,"data":"${ZERO_HASH}","commitment":"${ADDRESS}"},"spent_in_mempool":false,"pending":false}],"next_cursor":"${TIP_HASH}:0"}`
const EXPECTED_UTXO_PAGE = {
  items: [
    {
      id: { tx_hash: TIP_HASH, index: 0 },
      output: {
        version: 1,
        amount: 9007199254740993n,
        data: ZERO_HASH,
        commitment: ADDRESS,
      },
      spent_in_mempool: false,
      pending: false,
    },
  ],
  next_cursor: `${TIP_HASH}:0`,
}
const STATUS_BODY = `{"tx_hash":"${TIP_HASH}","status":"confirmed","confirmations":6,"block_hash":"${BLOCK_HASH}","height":12,"fee":250,"vsize":250}`
const EXPECTED_STATUS = {
  tx_hash: TIP_HASH,
  status: 'confirmed',
  confirmations: 6n,
  block_hash: BLOCK_HASH,
  height: 12,
  fee: 250n,
  vsize: 250n,
}
const FEES_BODY =
  '{"mempool_size":1,"mempool_vsize":250,"min_fee_rate":0,"median_fee_rate":1,"max_fee_rate":2,"suggested_fee_rate":1,"suggested_fee":250}'
const ERROR_BODY =
  '{"code":"node_busy","message":"try later","details":{"reason":"busy"},"request_id":"req-1"}'
const TRANSACTION: Transaction = {
  inputs: [
    {
      output_id: { tx_hash: TIP_HASH, index: 7 },
      public_key: PUBLIC_KEY,
      witness: '',
      signature: '11'.repeat(64),
    },
  ],
  outputs: [{ version: 1, amount: 123n, data: ZERO_HASH, commitment: ADDRESS }],
}
const MEMPOOL_BODY = `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":18446744073709551615}]`
const GET_HEADERS = { 'X-Helm-Node-URL': NODE_URL }

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>
type ErrorType<T> = new (...args: never[]) => T
const json = (body: string, status = 200, headers?: HeadersInit) =>
  new Response(body, {
    status,
    headers: headers ?? { 'content-type': 'application/json' },
  })
const make = (configure: (mock: FetchMock) => void) => {
  const fetchMock = vi.fn<typeof fetch>()
  configure(fetchMock)
  return {
    fetchMock,
    client: new HelmClient({ nodeUrl: NODE_URL, fetch: fetchMock }),
  }
}
const clientWith = (result: Response | Error = json(REVISED_INFO_BODY)) =>
  make((mock) =>
    result instanceof Error
      ? mock.mockRejectedValue(result)
      : mock.mockResolvedValue(result),
  )
const initAt = (mock: FetchMock, index = 0): RequestInit => {
  const init = mock.mock.calls[index]?.[1]
  if (init === undefined) throw new Error('expected a fetch request')
  return init
}
const nodeError = (status: number, code: string, details: unknown = null) =>
  json(
    JSON.stringify({
      code,
      message: 'node said no',
      details,
      request_id: 'req-1',
    }),
    status,
  )
async function rejection<T>(
  promise: Promise<unknown>,
  type: ErrorType<T>,
): Promise<T> {
  const error = await promise.catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(type)
  return error as T
}
const abortingFetch =
  (onSignal?: (signal: AbortSignal | null | undefined) => void) =>
  (mock: FetchMock) => {
    mock.mockImplementation((_input, init) => {
      onSignal?.(init?.signal)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    })
  }
const expectUnknownBroadcast = async (result: Response | Error) => {
  const { fetchMock, client } = clientWith(result)
  const error = await rejection(
    client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    HelmSubmissionUnknownError,
  )
  expect(error.code).toBe('SUBMISSION_UNKNOWN')
  expect(fetchMock).toHaveBeenCalledTimes(1)
}

describe('HelmClient.getInfo', () => {
  it('uses a per-call node URL without embedding a host in the request path', async () => {
    const { fetchMock, client } = clientWith()
    await client.getInfo({ nodeUrl: OTHER_NODE_URL })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/info')
    expect(initAt(fetchMock).headers).toEqual({
      'X-Helm-Node-URL': OTHER_NODE_URL,
    })
  })
  it('rejects legacy /info shapes and legacy structured 503 responses without decoding them', async () => {
    for (const [body, status, errorClass] of [
      [LEGACY_INFO_BODY, 200, HelmIncompatibleResponseError],
      [LEGACY_QUARANTINE_BODY, 200, HelmIncompatibleResponseError],
      [LEGACY_QUARANTINE_BODY, 503, HelmNodeUnavailableError],
      ['{"status":"ok"}', 200, HelmIncompatibleResponseError],
    ] as const) {
      const { fetchMock, client } = clientWith(json(body, status))
      await expect(client.getInfo()).rejects.toBeInstanceOf(errorClass)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })
  it('maps revised non-2xx responses through the HTTP error envelope', async () => {
    const { client } = clientWith(
      json(
        '{"code":"node_busy","message":"try later","details":null,"request_id":"req-1"}',
        503,
      ),
    )
    expect(
      (await rejection(client.getInfo(), HelmNodeUnavailableError)).apiCode,
    ).toBe('node_busy')
  })
  it('distinguishes an unreachable node from an incompatible response', async () => {
    const { fetchMock, client } = make((mock) => {
      mock.mockRejectedValue(new TypeError('fetch failed'))
    })
    expect((await rejection(client.getInfo(), HelmTransportError)).code).toBe(
      'TRANSPORT_ERROR',
    )
    fetchMock.mockResolvedValue(json('{"tip_hash":"bad"}'))
    expect(
      (await rejection(client.getInfo(), HelmIncompatibleResponseError)).code,
    ).toBe('SCHEMA_INCOMPATIBLE')
  })
  it('returns a bounded, sanitized HTTP error for a non-2xx GET response', async () => {
    const { client } = clientWith(
      json(`bad\nresponse\t\u0000 ${'x'.repeat(4000)}`, 502),
    )
    const error = await rejection(client.getInfo(), HelmHttpError)
    expect(error.code).toBe('HTTP_ERROR')
    expect(error.status).toBe(502)
    expect(error.message).not.toContain('\n')
    expect(error.message).not.toContain('\t')
    expect(error.message.length).toBeLessThan(MAX_NODE_ERROR_TEXT + 100)
  })
  it('forwards the caller abort signal and reports abort separately', async () => {
    let capturedSignal: AbortSignal | null | undefined
    const { fetchMock, client } = make(
      abortingFetch((signal) => {
        capturedSignal = signal
      }),
    )
    const controller = new AbortController()
    const pending = client.getInfo({ signal: controller.signal })
    expect(capturedSignal).toBe(controller.signal)
    controller.abort()
    expect(await rejection(pending, HelmAbortError)).toBeInstanceOf(
      HelmAbortError,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

const readCases: Array<
  [string, Response, string, (client: HelmClient) => Promise<unknown>, unknown]
> = [
  [
    'calls only the same-origin info route with the node URL header and strict revised decode',
    json(REVISED_INFO_BODY),
    '/api/helm/info',
    (c) => c.getInfo(),
    EXPECTED_INFO,
  ],
  [
    'pages address UTXOs with a canonical query and strict decode',
    json(UTXO_PAGE_BODY),
    `/api/helm/addresses/${ADDRESS}/utxos?limit=100&cursor=${TIP_HASH}:0`,
    (c) => c.getAddressUtxos(ADDRESS, { cursor: `${TIP_HASH}:0`, limit: 100 }),
    EXPECTED_UTXO_PAGE,
  ],
  [
    'omits the query when no page options are given',
    json('{"items":[],"next_cursor":null}'),
    `/api/helm/addresses/${ADDRESS}/utxos`,
    (c) => c.getAddressUtxos(ADDRESS),
    { items: [], next_cursor: null },
  ],
  [
    'gets canonical transaction status from the exact route',
    json(STATUS_BODY),
    `/api/helm/transactions/${TIP_HASH}/status`,
    (c) => c.getTransactionStatus(TIP_HASH),
    EXPECTED_STATUS,
  ],
  [
    'gets canonical settlement from the exact route and decodes exact work',
    json(SETTLEMENT_BODY),
    `/api/helm/transactions/${TIP_HASH}/settlement`,
    (c) => c.getTransactionSettlement(TIP_HASH),
    EXPECTED_SETTLEMENT,
  ],
  [
    'gets pending transactions and their fees from the exact path',
    json(MEMPOOL_BODY),
    '/api/helm/mempool',
    (c) => c.getMempool(),
    [{ transaction: TRANSACTION, fee: 18446744073709551615n }],
  ],
]
describe('HelmClient read routes', () => {
  it.each(readCases)('%s', async (_name, response, path, invoke, expected) => {
    const { fetchMock, client } = clientWith(response)
    await expect(invoke(client)).resolves.toEqual(expected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(path)
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: GET_HEADERS,
    })
    expect(initAt(fetchMock).body).toBeUndefined()
  })
  it('rejects a malformed UTXO page as an incompatible response', async () => {
    const { client } = clientWith(
      json('{"items":[{"id":null}],"next_cursor":null}'),
    )
    await rejection(
      client.getAddressUtxos(ADDRESS),
      HelmIncompatibleResponseError,
    )
  })
  it('treats any other transient 503 as node-unavailable', async () => {
    const { client } = clientWith(new Response('', { status: 503 }))
    expect(
      (await rejection(client.getInfo(), HelmNodeUnavailableError)).status,
    ).toBe(503)
  })
  it('gets fee estimates with and without a virtual size', async () => {
    for (const [vsize, path] of [
      [undefined, '/api/helm/fees'],
      [250n, '/api/helm/fees?tx_vsize=250'],
    ] as const) {
      const { fetchMock, client } = clientWith(json(FEES_BODY))
      const estimate = await client.getFeeEstimate(vsize)
      expect(fetchMock.mock.calls[0]?.[0]).toBe(path)
      expect(estimate.suggested_fee).toBe(250n)
      expect(estimate.suggested_fee_rate).toBe(1)
    }
  })
  it('maps a flat error envelope and Retry-After hint on 429', async () => {
    const { client } = clientWith(
      json(ERROR_BODY.replace('node_busy', 'rate_limited'), 429, {
        'retry-after': '12',
      }),
    )
    const error = await rejection(client.getFeeEstimate(), HelmRateLimitedError)
    expect(error.retryAfterSeconds).toBe(12)
    expect(error.apiCode).toBe('rate_limited')
    expect(error.details).toEqual({ reason: 'busy' })
    expect(error.requestId).toBe('req-1')
  })
  it('defaults a 429 retry hint to 60 seconds', async () => {
    const { client } = clientWith(
      json('{"code":"rate_limited","message":"slow"}', 429),
    )
    await expect(client.getFeeEstimate()).rejects.toMatchObject({
      retryAfterSeconds: 60,
      status: 429,
    })
  })
})

describe('HelmClient.broadcastTransaction', () => {
  it.each([NO_BROADCAST_PEERS, BROADCAST_PEER_CHECK_FAILED])(
    'treats a gateway-issued %s response as rejected',
    async (code) => {
      const message = 'The wallet stopped the payment before sending.'
      const body = JSON.stringify({ error: { code, message } })
      const { client } = clientWith(
        json(body, 503, { [BROADCAST_REJECTION_HEADER]: code }),
      )
      const error = await rejection(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
        HelmNodeRejectedError,
      )
      expect(error).toMatchObject({ apiCode: code, message })
      await expectUnknownBroadcast(json(body, 503))
    },
  )
  it('posts a canonical transaction and returns created on a matching 201', async () => {
    const { fetchMock, client } = clientWith(json(JSON.stringify(HASH), 201))
    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    ).resolves.toEqual({ hash: EXPECTED_HASH, duplicate: false })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/transactions')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: { ...GET_HEADERS, 'Content-Type': 'application/json' },
    })
    expect(initAt(fetchMock).body).toBe(stringifyTransaction(TRANSACTION))
  })
  it('treats a mismatched or malformed 201 response as submission unknown', async () => {
    for (const body of [
      JSON.stringify(Array.from({ length: 32 }, () => 0x11)),
      JSON.stringify(HASH.slice(0, 31)),
      JSON.stringify([...HASH.slice(0, 31), 256]),
      '{"hash":[]}',
      'not json',
      '',
    ])
      await expectUnknownBroadcast(json(body, 201))
  })
  it('accepts a pending duplicate only when it names the expected hash', async () => {
    const { client } = clientWith(
      nodeError(409, 'duplicate_transaction', { tx_hash: EXPECTED_HASH }),
    )
    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    ).resolves.toEqual({ hash: EXPECTED_HASH, duplicate: true })
    for (const details of [
      null,
      {},
      { tx_hash: '11'.repeat(32) },
      { tx_hash: EXPECTED_HASH.toUpperCase() },
    ])
      await expectUnknownBroadcast(
        nodeError(409, 'duplicate_transaction', details),
      )
  })
  it('treats a conflict as a definitive rejection naming the conflicting hash', async () => {
    const spentBy = '77'.repeat(32)
    const { client } = clientWith(
      nodeError(409, 'conflict', { spent_by: spentBy }),
    )
    const error = await rejection(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      HelmNodeRejectedError,
    )
    expect(error.status).toBe(409)
    expect(error.apiCode).toBe('conflict')
    expect(error.details).toEqual({ spent_by: spentBy })
    expect(error.message).toContain(spentBy)
  })
  it('treats 422, invalid-request 400, and invalid-path 400 as definitive rejections', async () => {
    for (const [status, code] of [
      [422, 'invalid_transaction'],
      [400, 'invalid_request'],
      [400, 'invalid_path'],
    ] as const) {
      const { fetchMock, client } = clientWith(nodeError(status, code))
      const error = await rejection(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
        HelmNodeRejectedError,
      )
      expect(error).toMatchObject({ status, apiCode: code })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })
  it('treats undocumented 400/422 codes and other 4xx as unknown', async () => {
    for (const [status, code] of [
      [400, 'output_spent'],
      [422, 'insufficient_funds'],
      [404, 'not_found'],
      [405, 'method_not_allowed'],
    ] as const)
      await expectUnknownBroadcast(nodeError(status, code))
  })
  it('stays unknown when a 500 body merely mentions duplicate or conflict', async () => {
    for (const body of [
      '{"code":"duplicate_transaction","message":"conflict"}',
      'duplicate_transaction conflict spent_by',
    ])
      await expectUnknownBroadcast(json(body, 500))
  })
  it('stays unknown when a non-201 body cannot be read', async () => {
    const unreadable = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('body failed'))
        },
      }),
      { status: 409 },
    )
    await expectUnknownBroadcast(unreadable)
  })
  it('sanitizes and bounds rejection text', async () => {
    const { client } = clientWith(
      json(
        JSON.stringify({
          code: 'invalid_request',
          message: `Rejected\n${'y'.repeat(4000)}`,
          details: null,
          request_id: '',
        }),
        400,
      ),
    )
    const error = await rejection(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      HelmNodeRejectedError,
    )
    expect(error.message).not.toContain('\n')
    expect(error.message.length).toBeLessThan(MAX_NODE_ERROR_TEXT + 100)
  })
  it('treats busy, rate limit, 5xx, transport, and timeout as unknown', async () => {
    for (const result of [
      nodeError(503, 'node_busy'),
      nodeError(503, 'node_requires_reindex'),
      json('{"code":"rate_limited","message":"slow"}', 429, {
        'retry-after': '12',
      }),
      json('upstream failed', 500),
      new TypeError('fetch failed'),
      new DOMException('The operation timed out.', 'TimeoutError'),
    ])
      await expectUnknownBroadcast(result)
  })
  it('treats an abort after the request as submission unknown', async () => {
    const { fetchMock, client } = make(abortingFetch())
    const controller = new AbortController()
    const pending = client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, {
      signal: controller.signal,
    })
    controller.abort()
    await rejection(pending, HelmSubmissionUnknownError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('rejects a settlement response for a different transaction hash', async () => {
    const { client } = clientWith(
      json(SETTLEMENT_BODY.replace(TIP_HASH, EXPECTED_HASH)),
    )
    await rejection(
      client.getTransactionSettlement(TIP_HASH),
      HelmIncompatibleResponseError,
    )
  })
  it('maps an unknown hash to the typed 404 transaction_not_found error', async () => {
    const { client } = clientWith(
      json(
        JSON.stringify({
          code: 'transaction_not_found',
          message: 'transaction not found',
          details: null,
          request_id: 'req-1',
        }),
        404,
      ),
    )
    const error = await rejection(
      client.getTransactionSettlement(TIP_HASH),
      HelmHttpError,
    )
    expect(error.status).toBe(404)
    expect(error.apiCode).toBe('transaction_not_found')
  })
  it('rejects a malformed settlement body as incompatible', async () => {
    for (const body of [
      '{"tx_hash":"' + TIP_HASH + '"}',
      SETTLEMENT_BODY.replace('"confirmations":6', '"confirmations":"6"'),
      SETTLEMENT_BODY.replace('"canonical":true', '"canonical":false'),
      'not json',
    ]) {
      const { client } = clientWith(json(body))
      await rejection(
        client.getTransactionSettlement(TIP_HASH),
        HelmIncompatibleResponseError,
      )
    }
  })
  it('maps an abort while reading a GET body to HelmAbortError', async () => {
    const { client } = clientWith(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new DOMException('Aborted', 'AbortError'))
          },
        }),
      ),
    )
    const controller = new AbortController()
    await expect(
      client.getInfo({ signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' })
  })
  it('rejects a malformed mempool response as incompatible', async () => {
    for (const body of [
      'null',
      '{}',
      '[{"transaction":{"inputs":[],"outputs":[]}}]',
      `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":-1}]`,
      `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":1,"extra":true}]`,
    ]) {
      const { client } = clientWith(json(body))
      await rejection(client.getMempool(), HelmIncompatibleResponseError)
    }
  })
  it('returns a typed HTTP error for a non-2xx mempool response', async () => {
    const { client } = clientWith(json('mempool unavailable', 503))
    await expect(client.getMempool()).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 503,
    })
  })
})

const localCases: Array<
  [string, (client: HelmClient) => Array<() => Promise<unknown>>]
> = [
  [
    'validates address, limit, and cursor locally',
    (c) => [
      ...[ADDRESS.toUpperCase(), `0x${ADDRESS}`, ADDRESS.slice(2)].map(
        (address) => () => c.getAddressUtxos(address),
      ),
      ...[0, 1001, 1.5, Number.NaN].map(
        (limit) => () => c.getAddressUtxos(ADDRESS, { limit }),
      ),
      ...[`${TIP_HASH}:256`, `${TIP_HASH}:01`, 'nope'].map(
        (cursor) => () => c.getAddressUtxos(ADDRESS, { cursor }),
      ),
    ],
  ],
  [
    'rejects a malformed transaction hash before any request',
    (c) =>
      [TIP_HASH.toUpperCase(), `0x${TIP_HASH}`, TIP_HASH.slice(2)].map(
        (hash) => () => c.getTransactionStatus(hash),
      ),
  ],
  [
    'rejects an out-of-range fee vsize locally',
    (c) =>
      [-1n, 18446744073709551616n].map(
        (vsize) => () => c.getFeeEstimate(vsize),
      ),
  ],
  [
    'validates the requested hash locally before fetching',
    (c) =>
      [TIP_HASH.toUpperCase(), `0x${TIP_HASH}`, TIP_HASH.slice(2)].map(
        (hash) => () => c.getTransactionSettlement(hash),
      ),
  ],
  [
    'rejects a malformed expected hash locally without broadcasting',
    (c) => [
      () => c.broadcastTransaction(TRANSACTION, EXPECTED_HASH.toUpperCase()),
    ],
  ],
  [
    'rejects invalid per-call node URLs before broadcasting',
    (c) =>
      [
        '',
        'http://node.test\nheader: value',
        `https://node.test/${'a'.repeat(2_040)}`,
      ].map(
        (nodeUrl) => () =>
          c.broadcastTransaction(TRANSACTION, EXPECTED_HASH, { nodeUrl }),
      ),
  ],
]

describe('HelmClient local request validation', () => {
  it('does not expose the retired read methods', () => {
    const { client } = clientWith()
    expect('searchOutputs' in client).toBe(false)
    expect('getConfirmations' in client).toBe(false)
    expect('getBlock' in client).toBe(false)
    expect('getNodeInfo' in client).toBe(false)
  })
  it.each(localCases)('%s', async (_name, attempts) => {
    const { fetchMock, client } = clientWith()
    for (const attempt of attempts(client))
      await rejection(attempt(), HelmRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects an already-aborted broadcast before sending', async () => {
    const { fetchMock, client } = clientWith()
    const controller = new AbortController()
    controller.abort()
    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('enforces the exact 2048-character node URL boundary', async () => {
    const { fetchMock, client } = clientWith()
    const atLimit = `http://${'a'.repeat(2_041)}`
    expect(atLimit).toHaveLength(2_048)
    await expect(client.getInfo({ nodeUrl: atLimit })).resolves.toBeTruthy()
    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, {
        nodeUrl: `${atLimit}a`,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('does not expose bidirectional formatting characters from node errors', async () => {
    const invisible = '\u061c\u200b\u200e\u200f\u202e\u2066\ufeff'
    const { client } = clientWith(json(`plain text ${invisible} hidden`, 400))
    const error = await rejection(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      Error,
    )
    for (const character of invisible)
      expect(error.message).not.toContain(character)
  })
})
