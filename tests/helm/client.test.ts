import { describe, expect, it, vi } from 'vitest'

import { HelmClient } from '../../src/lib/helm/client'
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
  isNodeRequiresReindex,
  MAX_NODE_ERROR_TEXT,
} from '../../src/lib/helm/errors'
import { stringifyTransaction } from '../../src/lib/helm/json'
import type { Transaction } from '../../src/lib/helm/types'
const NODE_URL = 'http://helm-node.test:3333'
const OTHER_NODE_URL = 'https://other-node.test/helm'

const TIP_HASH = 'ab'.repeat(32)
const BLOCK_HASH = 'cd'.repeat(32)
const PUBLIC_KEY = '56'.repeat(32)
const DIFFICULTY = '78'.repeat(32)
const ADDRESS = '9a'.repeat(32)
const ZERO_HASH = '00'.repeat(32)
const EXPECTED_HASH = '5a'.repeat(32)

const INFO_BODY = `{"status":"ok","syncing":false,"tip_hash":"${TIP_HASH}","tip_height":9007199254740993,"available_supply":18446744073709551615,"public_key":"${PUBLIC_KEY}","peers":["127.0.0.1:3333"],"cummulative_difficulty":"${DIFFICULTY}"}`

const PILOT_GENESIS = 'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc'
const PILOT_NETWORK = '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296'
const REVISED_INFO_BODY = JSON.stringify({
  status: 'ok',
  syncing: false,
  tip_hash: TIP_HASH,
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
  peers: ['127.0.0.1:3333'],
}).replace('"tip_height":0', '"tip_height":9007199254740993')

const SETTLEMENT_BODY = JSON.stringify({
  tx_hash: TIP_HASH,
  canonical: true,
  block_hash: BLOCK_HASH,
  confirmations: 6,
  credited_work: (1n << 300n).toString(),
  included_height: 12,
})

const UTXO_PAGE_BODY = `{"items":[{"id":{"tx_hash":"${TIP_HASH}","index":0},"output":{"version":1,"amount":9007199254740993,"data":"${ZERO_HASH}","commitment":"${ADDRESS}"},"spent_in_mempool":false,"pending":false}],"next_cursor":"${TIP_HASH}:0"}`

const QUARANTINE_BODY = `{"status":"quarantined","syncing":false,"tip_hash":"${TIP_HASH}","tip_height":42,"available_supply":0,"public_key":"${PUBLIC_KEY}","peers":[],"cummulative_difficulty":"${DIFFICULTY}"}`

const STATUS_BODY = `{"tx_hash":"${TIP_HASH}","status":"confirmed","confirmations":6,"block_hash":"${BLOCK_HASH}","height":12,"fee":250,"vsize":250}`

const FEES_BODY = '{"mempool_size":1,"mempool_vsize":250,"min_fee_rate":0,"median_fee_rate":1,"max_fee_rate":2,"suggested_fee_rate":1,"suggested_fee":250}'

const ERROR_BODY =
  '{"code":"node_requires_reindex","message":"index is stale","details":{"reason":"pruned"},"request_id":"req-1"}'

const TRANSACTION: Transaction = {
  inputs: [
    {
      output_id: { tx_hash: TIP_HASH, index: 7 },
      public_key: PUBLIC_KEY,
      witness: '',
      signature: '11'.repeat(64),
    },
  ],
  outputs: [
    {
      version: 1,
      amount: 123n,
      data: ZERO_HASH,
      commitment: ADDRESS,
    },
  ],
}

const HASH_BYTES = Array.from({ length: 32 }, () => 0x5a)

const MEMPOOL_BODY = `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":18446744073709551615}]`

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createClient(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): HelmClient {
  return new HelmClient({ nodeUrl: NODE_URL, fetch: fetchMock })
}

function initAt(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, index = 0): RequestInit {
  const init = fetchMock.mock.calls[index]?.[1]
  if (init === undefined) {
    throw new Error('expected a fetch request')
  }
  return init
}

describe('HelmClient.getInfo', () => {
  it('calls only the same-origin info route with the node URL header and strict decode', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(INFO_BODY))
    const client = createClient(fetchMock)

    const info = await client.getInfo()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/info')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
    expect(initAt(fetchMock).body).toBeUndefined()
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

  it('uses a per-call node URL without embedding a host in the request path', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(INFO_BODY))
    const client = createClient(fetchMock)

    await client.getInfo({ nodeUrl: OTHER_NODE_URL })

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/info')
    expect(initAt(fetchMock).headers).toEqual({ 'X-Helm-Node-URL': OTHER_NODE_URL })
  })

  it('distinguishes an unreachable node from an incompatible response', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const client = createClient(fetchMock)

    const error = await client.getInfo().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HelmTransportError)
    expect((error as HelmTransportError).code).toBe('TRANSPORT_ERROR')

    fetchMock.mockResolvedValue(jsonResponse('{"tip_hash":"bad"}'))
    const incompatible = await client.getInfo().catch((reason: unknown) => reason)
    expect(incompatible).toBeInstanceOf(HelmIncompatibleResponseError)
    expect((incompatible as HelmIncompatibleResponseError).code).toBe(
      'SCHEMA_INCOMPATIBLE',
    )
  })

  it('returns a bounded, sanitized HTTP error for a non-2xx GET response', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const noisyBody = `bad\nresponse\t\u0000 ${'x'.repeat(4000)}`
    fetchMock.mockResolvedValue(jsonResponse(noisyBody, 502))
    const client = createClient(fetchMock)

    const error = (await client.getInfo().catch((reason: unknown) => reason)) as HelmHttpError

    expect(error).toBeInstanceOf(HelmHttpError)
    expect(error.code).toBe('HTTP_ERROR')
    expect(error.status).toBe(502)
    expect(error.message).not.toContain('\n')
    expect(error.message).not.toContain('\t')
    expect(error.message.length).toBeLessThan(MAX_NODE_ERROR_TEXT + 100)
  })

  it('forwards the caller abort signal and reports abort separately', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    let capturedSignal: AbortSignal | null | undefined
    fetchMock.mockImplementation((_input, init) => {
      capturedSignal = init?.signal
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    })
    const client = createClient(fetchMock)
    const controller = new AbortController()

    const pending = client.getInfo({ signal: controller.signal })
    expect(capturedSignal).toBe(controller.signal)
    controller.abort()

    await expect(pending).rejects.toBeInstanceOf(HelmAbortError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('HelmClient.getNodeInfo', () => {
  it('decodes only the strict revised /info response', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(REVISED_INFO_BODY))
    const client = createClient(fetchMock)

    const info = await client.getNodeInfo()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/info')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
    expect(info).toEqual({
      status: 'ok',
      syncing: false,
      tip_hash: TIP_HASH,
      tip_height: 9007199254740993n,
      profile: 'helm-revised-pilot-v1',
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
    })
  })

  it('rejects legacy /info shapes and legacy structured 503 responses', async () => {
    for (const [body, status, errorClass] of [
      [INFO_BODY, 200, HelmIncompatibleResponseError],
      [QUARANTINE_BODY, 200, HelmIncompatibleResponseError],
      [QUARANTINE_BODY, 503, HelmNodeUnavailableError],
      ['{"status":"ok"}', 200, HelmIncompatibleResponseError],
    ] as const) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(body, status))
      const client = createClient(fetchMock)

      await expect(client.getNodeInfo()).rejects.toBeInstanceOf(errorClass)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('maps revised non-2xx responses through the HTTP error envelope', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse(
        '{"code":"node_busy","message":"try later","details":null,"request_id":"req-1"}',
        503,
      ),
    )
    const client = createClient(fetchMock)

    const error = await client.getNodeInfo().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HelmNodeUnavailableError)
    expect((error as HelmNodeUnavailableError).apiCode).toBe('node_busy')
  })
})

describe('HelmClient getNodeInfo read route compatibility', () => {
  it('resolves a quarantined 503 info body instead of a generic error', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(QUARANTINE_BODY, 503))
    const client = createClient(fetchMock)

    await expect(client.getInfo()).resolves.toMatchObject({
      status: 'quarantined',
      tip_height: 42n,
    })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/info')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
  })

  it('keeps a 503 without a quarantine body as an HTTP error', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse(
        ERROR_BODY.replace('node_requires_reindex', 'node_busy'),
        503,
      ),
    )
    const client = createClient(fetchMock)

    const error = await client.getInfo().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HelmNodeUnavailableError)
    expect((error as HelmHttpError).status).toBe(503)
  })

  it('pages address UTXOs with a canonical query and strict decode', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(UTXO_PAGE_BODY))
    const client = createClient(fetchMock)

    const page = await client.getAddressUtxos(ADDRESS, {
      cursor: `${TIP_HASH}:0`,
      limit: 100,
    })

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/helm/addresses/${ADDRESS}/utxos?limit=100&cursor=${TIP_HASH}:0`,
    )
    expect(page.items).toEqual([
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
    ])
    expect(page.next_cursor).toBe(`${TIP_HASH}:0`)
  })

  it('omits the query when no page options are given', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('{"items":[],"next_cursor":null}'))
    const client = createClient(fetchMock)

    await expect(client.getAddressUtxos(ADDRESS)).resolves.toEqual({
      items: [],
      next_cursor: null,
    })
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/helm/addresses/${ADDRESS}/utxos`,
    )
  })

  it('validates address, limit, and cursor locally', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    for (const address of [
      ADDRESS.toUpperCase(),
      `0x${ADDRESS}`,
      ADDRESS.slice(2),
    ]) {
      await expect(client.getAddressUtxos(address)).rejects.toBeInstanceOf(
        HelmRequestError,
      )
    }
    for (const limit of [0, 1001, 1.5, Number.NaN]) {
      await expect(
        client.getAddressUtxos(ADDRESS, { limit }),
      ).rejects.toBeInstanceOf(HelmRequestError)
    }
    for (const cursor of [`${TIP_HASH}:256`, `${TIP_HASH}:01`, 'nope']) {
      await expect(
        client.getAddressUtxos(ADDRESS, { cursor }),
      ).rejects.toBeInstanceOf(HelmRequestError)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed UTXO page as an incompatible response', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse('{"items":[{"id":null}],"next_cursor":null}'),
    )
    const client = createClient(fetchMock)

    await expect(client.getAddressUtxos(ADDRESS)).rejects.toBeInstanceOf(
      HelmIncompatibleResponseError,
    )
  })

  it('treats any other transient 503 as node-unavailable', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(new Response('', { status: 503 }))
    const client = createClient(fetchMock)

    const error = await client.getInfo().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HelmNodeUnavailableError)
    expect((error as HelmHttpError).status).toBe(503)
  })

  it('gets canonical transaction status from the exact route', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(STATUS_BODY))
    const client = createClient(fetchMock)

    await expect(client.getTransactionStatus(TIP_HASH)).resolves.toEqual({
      tx_hash: TIP_HASH,
      status: 'confirmed',
      confirmations: 6n,
      block_hash: BLOCK_HASH,
      height: 12,
      fee: 250n,
      vsize: 250n,
    })
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/helm/transactions/${TIP_HASH}/status`,
    )
  })

  it('rejects a malformed transaction hash before any request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    for (const hash of [
      TIP_HASH.toUpperCase(),
      `0x${TIP_HASH}`,
      TIP_HASH.slice(2),
    ]) {
      await expect(client.getTransactionStatus(hash)).rejects.toBeInstanceOf(
        HelmRequestError,
      )
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('gets fee estimates with and without a virtual size', async () => {
    for (const [vsize, path] of [
      [undefined, '/api/helm/fees'],
      [250n, '/api/helm/fees?tx_vsize=250'],
    ] as const) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(FEES_BODY))
      const client = createClient(fetchMock)

      const estimate = await client.getFeeEstimate(vsize)
      expect(fetchMock.mock.calls[0]?.[0]).toBe(path)
      expect(estimate.suggested_fee).toBe(250n)
      expect(estimate.suggested_fee_rate).toBe(1)
    }
  })

  it('rejects an out-of-range fee vsize locally', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    for (const vsize of [-1n, 18446744073709551616n]) {
      await expect(client.getFeeEstimate(vsize)).rejects.toBeInstanceOf(
        HelmRequestError,
      )
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a flat error envelope and Retry-After hint on 429', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response(
        ERROR_BODY.replace('node_requires_reindex', 'rate_limited'),
        {
          status: 429,
          headers: { 'retry-after': '12' },
        },
      ),
    )
    const client = createClient(fetchMock)

    const error = (await client
      .getFeeEstimate()
      .catch((reason: unknown) => reason)) as HelmRateLimitedError
    expect(error).toBeInstanceOf(HelmRateLimitedError)
    expect(error.retryAfterSeconds).toBe(12)
    expect(error.apiCode).toBe('rate_limited')
    expect(error.details).toEqual({ reason: 'pruned' })
    expect(error.requestId).toBe('req-1')
  })

  it('defaults a 429 retry hint to 60 seconds', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse('{"code":"rate_limited","message":"slow"}', 429),
    )
    const client = createClient(fetchMock)

    await expect(client.getFeeEstimate()).rejects.toMatchObject({
      retryAfterSeconds: 60,
      status: 429,
    })
  })

  it('keeps a read-route reindex failure typed without calling it a rejection', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(ERROR_BODY, 503))
    const client = createClient(fetchMock)

    const error = await client
      .getAddressUtxos(ADDRESS)
      .catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HelmHttpError)
    expect(error).not.toBeInstanceOf(HelmNodeRejectedError)
    expect((error as HelmHttpError).apiCode).toBe('node_requires_reindex')
    expect(isNodeRequiresReindex(error)).toBe(true)
  })
})

describe('HelmClient.broadcastTransaction', () => {
  function nodeError(
    status: number,
    code: string,
    details: unknown = null,
  ): Response {
    return jsonResponse(
      JSON.stringify({
        code,
        message: 'node said no',
        details,
        request_id: 'req-1',
      }),
      status,
    )
  }

  it('posts a canonical transaction and returns created on a matching 201', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(JSON.stringify(HASH_BYTES), 201))
    const client = createClient(fetchMock)

    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    ).resolves.toEqual({ hash: EXPECTED_HASH, duplicate: false })

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/transactions')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
      },
    })
    expect(initAt(fetchMock).body).toBe(stringifyTransaction(TRANSACTION))
  })

  it('treats a mismatched or malformed 201 response as submission unknown', async () => {
    const mismatched = Array.from({ length: 32 }, () => 0x11)
    for (const body of [
      JSON.stringify(mismatched),
      JSON.stringify(HASH_BYTES.slice(0, 31)),
      JSON.stringify([...HASH_BYTES.slice(0, 31), 256]),
      '{"hash":[]}',
      'not json',
      '',
    ]) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(body, 201))
      const client = createClient(fetchMock)

      await expect(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      ).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('accepts a pending duplicate only when it names the expected hash', async () => {
    const matching = vi.fn<typeof fetch>()
    matching.mockResolvedValue(
      nodeError(409, 'duplicate_transaction', { tx_hash: EXPECTED_HASH }),
    )
    await expect(
      createClient(matching).broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    ).resolves.toEqual({ hash: EXPECTED_HASH, duplicate: true })

    for (const details of [
      null,
      {},
      { tx_hash: '11'.repeat(32) },
      { tx_hash: EXPECTED_HASH.toUpperCase() },
    ]) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(
        nodeError(409, 'duplicate_transaction', details),
      )
      await expect(
        createClient(fetchMock).broadcastTransaction(
          TRANSACTION,
          EXPECTED_HASH,
        ),
      ).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
    }
  })

  it('treats a conflict as a definitive rejection naming the conflicting hash', async () => {
    const spentBy = '77'.repeat(32)
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      nodeError(409, 'conflict', { spent_by: spentBy }),
    )
    const client = createClient(fetchMock)

    const error = (await client
      .broadcastTransaction(TRANSACTION, EXPECTED_HASH)
      .catch((reason: unknown) => reason)) as HelmNodeRejectedError

    expect(error).toBeInstanceOf(HelmNodeRejectedError)
    expect(error.status).toBe(409)
    expect(error.apiCode).toBe('conflict')
    expect(error.details).toEqual({ spent_by: spentBy })
    expect(error.message).toContain(spentBy)
  })

  it('treats 422, invalid-request 400, invalid-path 400, and a reindex 503 as definitive rejections', async () => {
    for (const [status, code] of [
      [422, 'invalid_transaction'],
      [400, 'invalid_request'],
      [400, 'invalid_path'],
      [503, 'node_requires_reindex'],
    ] as const) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(nodeError(status, code))
      const client = createClient(fetchMock)

      const error = await client
        .broadcastTransaction(TRANSACTION, EXPECTED_HASH)
        .catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(HelmNodeRejectedError)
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
    ] as const) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(nodeError(status, code))
      const client = createClient(fetchMock)

      await expect(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      ).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
    }
  })

  it('stays unknown when a 500 body merely mentions duplicate or conflict', async () => {
    for (const body of [
      '{"code":"duplicate_transaction","message":"conflict"}',
      'duplicate_transaction conflict spent_by',
    ]) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(body, 500))
      const client = createClient(fetchMock)

      await expect(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
      ).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
    }
  })

  it('stays unknown when a non-201 body cannot be read', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('body failed'))
          },
        }),
        { status: 409 },
      ),
    )
    const client = createClient(fetchMock)

    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH),
    ).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
  })

  it('sanitizes and bounds rejection text', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse(
        JSON.stringify({
          code: 'invalid_request',
          message: `Rejected\n${'y'.repeat(4000)}`,
          details: null,
          request_id: '',
        }),
        400,
      ),
    )
    const client = createClient(fetchMock)

    const error = (await client
      .broadcastTransaction(TRANSACTION, EXPECTED_HASH)
      .catch((reason: unknown) => reason)) as HelmNodeRejectedError
    expect(error.message).not.toContain('\n')
    expect(error.message.length).toBeLessThan(MAX_NODE_ERROR_TEXT + 100)
  })

  it('treats busy, rate limit, 5xx, transport, and timeout as unknown', async () => {
    const scenario = async (
      mock: (fetchMock: ReturnType<typeof vi.fn<typeof fetch>>) => void,
    ) => {
      const fetchMock = vi.fn<typeof fetch>()
      mock(fetchMock)
      const client = createClient(fetchMock)
      const error = await client
        .broadcastTransaction(TRANSACTION, EXPECTED_HASH)
        .catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(HelmSubmissionUnknownError)
      expect((error as HelmSubmissionUnknownError).code).toBe(
        'SUBMISSION_UNKNOWN',
      )
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }

    await scenario((fetchMock) => {
      fetchMock.mockResolvedValue(nodeError(503, 'node_busy'))
    })
    await scenario((fetchMock) => {
      fetchMock.mockResolvedValue(
        new Response('{"code":"rate_limited","message":"slow"}', {
          status: 429,
          headers: { 'retry-after': '12' },
        }),
      )
    })
    await scenario((fetchMock) => {
      fetchMock.mockResolvedValue(jsonResponse('upstream failed', 500))
    })
    await scenario((fetchMock) => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    })
    await scenario((fetchMock) => {
      fetchMock.mockRejectedValue(
        new DOMException('The operation timed out.', 'TimeoutError'),
      )
    })
  })

  it('treats an abort after the request as submission unknown', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    })
    const client = createClient(fetchMock)
    const controller = new AbortController()

    const pending = client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, {
      signal: controller.signal,
    })
    controller.abort()

    await expect(pending).rejects.toBeInstanceOf(HelmSubmissionUnknownError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a malformed expected hash locally without broadcasting', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH.toUpperCase()),
    ).rejects.toBeInstanceOf(HelmRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('HelmClient.getTransactionSettlement', () => {
  it('gets canonical settlement from the exact route and decodes exact work', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(SETTLEMENT_BODY))
    const client = createClient(fetchMock)

    await expect(client.getTransactionSettlement(TIP_HASH)).resolves.toEqual({
      tx_hash: TIP_HASH,
      canonical: true,
      block_hash: BLOCK_HASH,
      confirmations: 6n,
      credited_work: 1n << 300n,
      included_height: 12,
    })
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/helm/transactions/${TIP_HASH}/settlement`,
    )
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
  })

  it('validates the requested hash locally before fetching', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    for (const hash of [
      TIP_HASH.toUpperCase(),
      `0x${TIP_HASH}`,
      TIP_HASH.slice(2),
    ]) {
      await expect(client.getTransactionSettlement(hash)).rejects.toBeInstanceOf(
        HelmRequestError,
      )
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a settlement response for a different transaction hash', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse(SETTLEMENT_BODY.replace(TIP_HASH, EXPECTED_HASH)),
    )
    const client = createClient(fetchMock)

    await expect(client.getTransactionSettlement(TIP_HASH)).rejects.toBeInstanceOf(
      HelmIncompatibleResponseError,
    )
  })

  it('maps an unknown hash to the typed 404 transaction_not_found error', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      jsonResponse(
        JSON.stringify({
          code: 'transaction_not_found',
          message: 'transaction not found',
          details: null,
          request_id: 'req-1',
        }),
        404,
      ),
    )
    const client = createClient(fetchMock)

    const error = (await client
      .getTransactionSettlement(TIP_HASH)
      .catch((reason: unknown) => reason)) as HelmHttpError
    expect(error).toBeInstanceOf(HelmHttpError)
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
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(body))
      const client = createClient(fetchMock)

      await expect(
        client.getTransactionSettlement(TIP_HASH),
      ).rejects.toBeInstanceOf(HelmIncompatibleResponseError)
    }
  })
})

describe('HelmClient read-route body handling', () => {
  it('maps an abort while reading a GET body to HelmAbortError', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new DOMException('Aborted', 'AbortError'))
          },
        }),
      ),
    )
    const client = createClient(fetchMock)
    const controller = new AbortController()

    await expect(
      client.getInfo({ signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' })
  })
})

describe('HelmClient.getMempool', () => {
  it('gets pending transactions and their fees from the exact path', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(MEMPOOL_BODY))
    const client = createClient(fetchMock)

    await expect(client.getMempool()).resolves.toEqual([
      { transaction: TRANSACTION, fee: 18446744073709551615n },
    ])
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/helm/mempool')
    expect(initAt(fetchMock)).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
    expect(initAt(fetchMock).body).toBeUndefined()
  })

  it('rejects a malformed mempool response as incompatible', async () => {
    for (const body of [
      'null',
      '{}',
      '[{"transaction":{"inputs":[],"outputs":[]}}]',
      `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":-1}]`,
      `[{"transaction":${stringifyTransaction(TRANSACTION)},"fee":1,"extra":true}]`,
    ]) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(body))
      const client = createClient(fetchMock)

      await expect(client.getMempool()).rejects.toBeInstanceOf(
        HelmIncompatibleResponseError,
      )
    }
  })

  it('returns a typed HTTP error for a non-2xx mempool response', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('mempool unavailable', 503))
    const client = createClient(fetchMock)

    await expect(client.getMempool()).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 503,
    })
  })
})

describe('HelmClient local request validation', () => {
  it('does not expose the retired read methods', () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    expect('searchOutputs' in client).toBe(false)
    expect('getConfirmations' in client).toBe(false)
    expect('getBlock' in client).toBe(false)
  })

  it('rejects invalid per-call node URLs before broadcasting', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)

    for (const nodeUrl of ['', 'http://node.test\nheader: value', `https://node.test/${'a'.repeat(2_040)}`]) {
      await expect(
        client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, { nodeUrl }),
      ).rejects.toBeInstanceOf(HelmRequestError)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an already-aborted broadcast before sending', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createClient(fetchMock)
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
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(INFO_BODY))
    const client = createClient(fetchMock)
    const atLimit = `http://${'a'.repeat(2_041)}`
    const overLimit = `${atLimit}a`

    expect(atLimit).toHaveLength(2_048)
    await expect(client.getInfo({ nodeUrl: atLimit })).resolves.toBeTruthy()
    await expect(
      client.broadcastTransaction(TRANSACTION, EXPECTED_HASH, {
        nodeUrl: overLimit,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not expose bidirectional formatting characters from node errors', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const invisible = '\u061c\u200b\u200e\u200f\u202e\u2066\ufeff'
    fetchMock.mockResolvedValue(jsonResponse(`plain text ${invisible} hidden`, 400))
    const client = createClient(fetchMock)

    const error = (await client
      .broadcastTransaction(TRANSACTION, EXPECTED_HASH)
      .catch((reason: unknown) => reason)) as Error
    for (const character of invisible) {
      expect(error.message).not.toContain(character)
    }
  })
})
