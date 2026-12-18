// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROADCAST_REJECTION_HEADER } from '../../shared/helm-broadcast.ts'
import {
  MAX_NODE_URL_LENGTH,
  MAX_REQUEST_BODY_BYTES,
  MAX_RESPONSE_BODY_BYTES,
  UPSTREAM_TIMEOUT_MS,
} from '../../server/gateway.ts'
import {
  HASH,
  NODE_URL,
  OUTPUTS_BODY,
  TRANSACTION_BODY,
  bodyTextAt,
  errorBody,
  expectGatewayError,
  headersAt,
  initAt,
  jsonResponse,
  nodeGet,
  nodePost,
  rawRequest,
  request,
  startGateway,
  stopServers,
  urlAt,
} from '../fixtures/gatewayScenario.ts'

const INFO = '/api/helm/info'
const peerInfo = () => jsonResponse('{"peers":["connected-peer"]}')
const ROUTES = [
  ['GET', INFO, '/info', undefined, 200, '{"tip_height":1}'],
  [
    'GET',
    `/api/helm/addresses/${HASH}/utxos`,
    `/addresses/${HASH}/utxos`,
    undefined,
    200,
    '{"items":[],"next_cursor":null}',
  ],
  [
    'GET',
    `/api/helm/transactions/${HASH}/status`,
    `/transactions/${HASH}/status`,
    undefined,
    200,
    '{"status":"pending"}',
  ],
  [
    'GET',
    `/api/helm/transactions/${HASH}/settlement`,
    `/transactions/${HASH}/settlement`,
    undefined,
    200,
    `{"tx_hash":"${HASH}","canonical":true}`,
  ],
  [
    'GET',
    '/api/helm/fees',
    '/fees',
    undefined,
    200,
    '{"suggested_fee_rate":0}',
  ],
  [
    'POST',
    '/api/helm/transactions',
    '/transactions',
    TRANSACTION_BODY,
    201,
    `[${Array.from({ length: 32 }, () => 0).join(',')}]`,
  ],
  ['GET', '/api/helm/mempool', '/mempool', undefined, 200, '[]'],
] as const
const BASE_PATH_TARGETS = [
  ['https://example.test/helm/', 'https://example.test/helm/info'],
  ['https://example.test/helm', 'https://example.test/helm/info'],
  ['http://example.test:3333/', 'http://example.test:3333/info'],
  ['http://example.test:3333/a/b/', 'http://example.test:3333/a/b/info'],
] as const
const PRIVATE_TARGETS = [
  'http://10.1.2.3:3333',
  'http://192.168.1.20:3333',
  'http://172.17.0.2:3333',
  'http://127.0.0.1:3333',
  'http://localhost:3333',
  'http://helm-node:3333',
  'http://host.docker.internal:3333',
]
const INVALID_TARGETS = [
  ['empty', ''],
  ['relative', '/helm'],
  ['unsupported scheme', 'ftp://example.test'],
  ['missing scheme', 'example.test:3333'],
  ['scheme without slashes', 'http:example.test'],
  ['credentials', 'http://user:secret@example.test'],
  ['username only', 'http://user@example.test'],
  ['query', 'http://example.test/?network=test'],
  ['bare query', 'http://example.test/path?'],
  ['fragment', 'http://example.test/#fragment'],
  ['bare fragment', 'http://example.test/path#'],
  ['encoded slash', 'http://example.test/helm%2Fnode'],
  ['encoded backslash', 'http://example.test/helm%5Cnode'],
  ['encoded dot segment', 'http://example.test/%2e%2e/etc'],
  ['encoded nested dot segment', 'http://example.test/a/%2E%2E/b'],
  ['raw dot segment', 'http://example.test/a/../b'],
  ['raw current segment', 'http://example.test/a/./b'],
  ['encoded control', 'http://example.test/a%00b'],
  ['raw backslash', 'http://example.test\\a'],
  ['too long', `http://example.test/${'a'.repeat(MAX_NODE_URL_LENGTH)}`],
  ['invalid port', 'http://example.test:99999'],
] as const
const LEGACY_INFO_BODY = JSON.stringify({
  status: 'quarantined',
  syncing: false,
  tip_hash: '00'.repeat(32),
  tip_height: 9,
  available_supply: 0,
  public_key: '00'.repeat(32),
  peers: [],
  cummulative_difficulty: '00'.repeat(32),
})
const UNRELATED_HEADERS = {
  'content-type': 'text/html',
  'set-cookie': 'node_session=secret; HttpOnly',
  location: 'https://evil.test/redirect',
  'www-authenticate': 'Basic realm="node"',
  server: 'helm-node',
  'x-upstream-secret': 'hidden',
  [BROADCAST_REJECTION_HEADER]: 'NO_BROADCAST_PEERS',
}
const RETIRED_ROUTES = [
  '/api/helm/unknown',
  '/api/helm/outputs',
  '/api/helm/outputs/search',
  `/api/helm/transactions/${HASH}/confirmations`,
  `/api/helm/transactions/${HASH}/settlement/extra`,
  `/api/helm/transactions/${HASH}/block`,
  '/api/helm/transactions/not-a-hash',
  `/api/helm/addresses/${HASH.slice(0, 63)}/utxos`,
]
const INVALID_HASHES = [
  HASH.toUpperCase(),
  HASH.slice(0, 63),
  `${HASH}0`,
  `0x${HASH.slice(2)}`,
  HASH.replace(/a/g, 'g'),
]
const INVALID_QUERY_ROUTES = [
  `${INFO}?debug=1`,
  `/api/helm/transactions/${HASH}/status?x=1`,
  `/api/helm/transactions/${HASH}/settlement?x=1`,
]
const UTXO_QUERY_CASES = [
  ['?limit=1', '?limit=1'],
  ['?limit=1000', '?limit=1000'],
  [`?cursor=${HASH}:255`, `?cursor=${HASH}:255`],
  [`?cursor=${HASH}%3A9`, `?cursor=${HASH}:9`],
] as const
const INVALID_UTXO_QUERIES = [
  '?limit=0',
  '?limit=1001',
  '?limit=01',
  '?limit=1.5',
  '?limit=',
  '?limit',
  '?limit=%ZZ',
  '?cursor=',
  `?cursor=${HASH}`,
  `?cursor=${HASH}:01`,
  `?cursor=${HASH}:256`,
  `?cursor=0x${HASH.slice(2)}:1`,
  '?unknown=1',
  '?limit=1&limit=2',
  '?limit=1&',
]
const INVALID_FEE_QUERIES = [
  '?tx_vsize=',
  '?tx_vsize=-1',
  '?tx_vsize=1.5',
  '?tx_vsize=01',
  '?tx_vsize=18446744073709551616',
  '?tx_vsize=1&tx_vsize=2',
  '?limit=1',
  '?tx_vsize=1&extra=2',
]
const INVALID_RETRY_AFTER = ['0', '3601', 'abc', '1.5', '', '5s']

afterEach(stopServers)
describe('gateway route table', () => {
  for (const [
    method,
    path,
    upstreamPath,
    body,
    status,
    responseBody,
  ] of ROUTES) {
    it(`maps ${method} ${path} to the exact upstream route`, async () => {
      const upstream = vi.fn<typeof fetch>()
      if (method === 'POST') upstream.mockResolvedValueOnce(peerInfo())
      upstream.mockResolvedValueOnce(jsonResponse(responseBody, status))
      const { fetchMock, server } = await startGateway(upstream)
      const headers = {
        'X-Helm-Node-URL': NODE_URL,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      }
      const response = await request(server, path, {
        method,
        headers,
        ...(body ? { body } : {}),
      })
      expect(response.status).toBe(status)
      expect(await response.text()).toBe(responseBody)
      const forwardedIndex = method === 'POST' ? 1 : 0
      expect(fetchMock).toHaveBeenCalledTimes(forwardedIndex + 1)
      if (method === 'POST') {
        expect(urlAt(fetchMock)).toBe(`${NODE_URL}/info`)
        expect(initAt(fetchMock)).toMatchObject({
          method: 'GET',
          redirect: 'manual',
        })
        expect(initAt(fetchMock).body).toBeUndefined()
      }
      expect(urlAt(fetchMock, forwardedIndex)).toBe(
        `${NODE_URL}${upstreamPath}`,
      )
      expect(initAt(fetchMock, forwardedIndex).method).toBe(method)
      expect(initAt(fetchMock, forwardedIndex).redirect).toBe('manual')
      const forwarded = headersAt(fetchMock, forwardedIndex)
      if (body) {
        expect(bodyTextAt(fetchMock, forwardedIndex)).toBe(body)
        expect(forwarded.get('content-type')).toBe('application/json')
        expect(forwarded.get('cookie')).toBeNull()
        expect(forwarded.get('authorization')).toBeNull()
      } else {
        expect(initAt(fetchMock).body).toBeUndefined()
        expect(forwarded.get('content-type')).toBeNull()
      }
    })
  }
})
describe('gateway target validation', () => {
  it('preserves base path prefixes and removes trailing slashes', async () => {
    for (const [nodeUrl, expected] of BASE_PATH_TARGETS) {
      const { fetchMock, server } = await startGateway(jsonResponse('{}'))
      const response = await nodeGet(server, INFO, nodeUrl)
      expect(response.status).toBe(200)
      expect(urlAt(fetchMock)).toBe(expected)
    }
  })
  it('allows private, loopback, localhost, and Docker service targets', async () => {
    for (const nodeUrl of PRIVATE_TARGETS) {
      const { fetchMock, server } = await startGateway(jsonResponse('{}'))
      const response = await nodeGet(server, INFO, nodeUrl)
      expect(response.status).toBe(200)
      expect(urlAt(fetchMock)).toBe(`${nodeUrl}/info`)
    }
  })
  it('requires the node URL header', async () => {
    const { fetchMock, server } = await startGateway()
    const response = await request(server, INFO)
    await expectGatewayError(response, 400, 'MISSING_NODE_URL')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  for (const [label, nodeUrl] of INVALID_TARGETS) {
    it(`rejects an invalid target: ${label}`, async () => {
      const { fetchMock, server } = await startGateway()
      const response = await nodeGet(server, INFO, nodeUrl)
      await expectGatewayError(response, 400, 'INVALID_NODE_URL')
      expect(fetchMock).not.toHaveBeenCalled()
    })
  }
  it('does not echo the node URL in gateway errors', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError(`fetch failed for ${NODE_URL}`))
    const { server } = await startGateway(fetchMock)
    const response = await nodeGet(server, INFO)
    const text = await response.text()
    expect(response.status).toBe(502)
    expect(text).not.toContain(NODE_URL)
    expect(text).not.toContain('node.test')
  })
})
describe('gateway cross-origin protection', () => {
  it('rejects a mismatched Origin header', async () => {
    const { fetchMock, server } = await startGateway()
    const response = await request(server, INFO, {
      headers: { 'X-Helm-Node-URL': NODE_URL, Origin: 'http://evil.test' },
    })
    await expectGatewayError(response, 403, 'CROSS_ORIGIN_REQUEST')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects cross-site and same-site fetch metadata', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const { fetchMock, server } = await startGateway()
      const response = await request(server, INFO, {
        headers: { 'X-Helm-Node-URL': NODE_URL, 'Sec-Fetch-Site': site },
      })
      await expectGatewayError(response, 403, 'CROSS_ORIGIN_REQUEST')
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })
  it('rejects opaque origins', async () => {
    const { fetchMock, server } = await startGateway()
    const response = await request(server, INFO, {
      headers: { 'X-Helm-Node-URL': NODE_URL, Origin: 'null' },
    })
    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('allows a same-origin request and adds no CORS headers', async () => {
    const { fetchMock, server } = await startGateway(jsonResponse('{}'))
    const response = await fetch(`${server.url}${INFO}`, {
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        Origin: server.url,
        'Sec-Fetch-Site': 'same-origin',
      },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
describe('gateway request constraints', () => {
  it('accepts JSON content types with parameters and rejects everything else', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(peerInfo())
      .mockResolvedValueOnce(jsonResponse('[]'))
    const { fetchMock, server } = await startGateway(upstream)
    const accepted = await nodePost(
      server,
      '/api/helm/transactions',
      OUTPUTS_BODY,
      { 'Content-Type': 'application/json; charset=utf-8' },
    )
    expect(accepted.status).toBe(200)
    for (const contentType of [
      'text/plain',
      'application/json-patch+json',
      '',
    ]) {
      const rejected = await request(server, '/api/helm/transactions', {
        method: 'POST',
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          ...(contentType === '' ? {} : { 'Content-Type': contentType }),
        },
        body: OUTPUTS_BODY,
      })
      await expectGatewayError(rejected, 415, 'UNSUPPORTED_MEDIA_TYPE')
    }
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('rejects malformed JSON before contacting the node', async () => {
    const { fetchMock, server } = await startGateway()
    const response = await nodePost(
      server,
      '/api/helm/transactions',
      '{"Addresses":',
    )
    await expectGatewayError(response, 400, 'INVALID_JSON')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects request bodies larger than the configured limit', async () => {
    const { fetchMock, server } = await startGateway(undefined, {
      maxRequestBodyBytes: 64,
    })
    const response = await nodePost(
      server,
      '/api/helm/transactions',
      `{"pad":"${'a'.repeat(80)}"}`,
    )
    await expectGatewayError(response, 413, 'REQUEST_TOO_LARGE')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('forwards only the body and JSON content type', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(peerInfo())
      .mockResolvedValueOnce(jsonResponse('[]'))
    const { fetchMock, server } = await startGateway(upstream)
    await nodePost(server, '/api/helm/transactions', OUTPUTS_BODY, {
      Cookie: 'session=secret',
      Authorization: 'Bearer secret',
      'X-Custom-Header': 'forbidden',
    })
    const forwarded = headersAt(fetchMock, 1)
    expect([...forwarded.keys()].sort()).toEqual(['content-type'])
    expect(forwarded.get('cookie')).toBeNull()
    expect(forwarded.get('authorization')).toBeNull()
    expect(forwarded.get('x-custom-header')).toBeNull()
  })
  it.each([
    ['{"peers":[]}', 200, 'NO_BROADCAST_PEERS'],
    ['{"peers":[null]}', 200, 'BROADCAST_PEER_CHECK_FAILED'],
    ['{"peers":[""]}', 200, 'BROADCAST_PEER_CHECK_FAILED'],
    ['{}', 200, 'BROADCAST_PEER_CHECK_FAILED'],
    ['unreachable', 503, 'BROADCAST_PEER_CHECK_FAILED'],
  ])(
    'skips the transaction POST when /info returns %s (%i)',
    async (body, status, code) => {
      const { fetchMock, server } = await startGateway(
        jsonResponse(body, status),
      )
      const response = await nodePost(
        server,
        '/api/helm/transactions',
        TRANSACTION_BODY,
      )
      await expectGatewayError(response, 503, code)
      expect(response.headers.get(BROADCAST_REJECTION_HEADER)).toBe(code)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(urlAt(fetchMock)).toBe(`${NODE_URL}/info`)
      expect(initAt(fetchMock).body).toBeUndefined()
    },
  )
})
describe('gateway upstream constraints', () => {
  it('forwards a legacy structured 503 info response unchanged', async () => {
    const { server } = await startGateway(jsonResponse(LEGACY_INFO_BODY, 503))
    const response = await nodeGet(server, INFO)
    expect(response.status).toBe(503)
    expect(await response.text()).toBe(LEGACY_INFO_BODY)
  })
  it('returns upstream status and body for client classification', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(peerInfo())
      .mockResolvedValueOnce(jsonResponse('{"error":"rejected"}', 400))
    const { server } = await startGateway(upstream)
    const response = await nodePost(
      server,
      '/api/helm/transactions',
      TRANSACTION_BODY,
    )
    expect(response.status).toBe(400)
    expect(await response.text()).toBe('{"error":"rejected"}')
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
  it('strips every unrelated upstream response header', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(peerInfo())
      .mockResolvedValueOnce(
        new Response('[]', { status: 200, headers: UNRELATED_HEADERS }),
      )
    const { server } = await startGateway(upstream)
    const response = await nodePost(
      server,
      '/api/helm/transactions',
      OUTPUTS_BODY,
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('[]')
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('www-authenticate')).toBeNull()
    expect(response.headers.get('server')).toBeNull()
    expect(response.headers.get('x-upstream-secret')).toBeNull()
    expect(response.headers.get(BROADCAST_REJECTION_HEADER)).toBeNull()
  })
  it('treats any upstream redirect as a failure without following it', async () => {
    const { fetchMock, server } = await startGateway(
      new Response('', {
        status: 302,
        headers: { location: 'https://evil.test/' },
      }),
    )
    const response = await nodeGet(server, INFO)
    await expectGatewayError(response, 502, 'UPSTREAM_REDIRECT')
    expect(response.headers.get('location')).toBeNull()
    expect(initAt(fetchMock).redirect).toBe('manual')
  })
  it('rejects upstream bodies larger than the configured limit', async () => {
    const { server } = await startGateway(jsonResponse('x'.repeat(257)), {
      maxResponseBodyBytes: 256,
    })
    const response = await nodeGet(server, INFO)
    await expectGatewayError(response, 502, 'UPSTREAM_TOO_LARGE')
  })
  it('enforces the response limit for chunked bodies without a length header', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(200))
        controller.enqueue(new Uint8Array(200))
        controller.close()
      },
    })
    const { server } = await startGateway(new Response(stream), {
      maxResponseBodyBytes: 256,
    })
    const response = await nodeGet(server, INFO)
    await expectGatewayError(response, 502, 'UPSTREAM_TOO_LARGE')
  })
  it('aborts a slow upstream request after the timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          if (!init?.signal) {
            reject(new Error('missing abort signal'))
            return
          }
          init.signal.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
    )
    const { server } = await startGateway(fetchMock, { timeoutMs: 25 })
    const response = await nodeGet(server, INFO)
    await expectGatewayError(response, 504, 'UPSTREAM_TIMEOUT')
  })
  it('reports an unreachable node without leaking its address', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('fetch failed'))
    const { server } = await startGateway(fetchMock)
    const response = await nodeGet(server, INFO)
    expect(response.status).toBe(502)
    const body = await errorBody(response)
    expect(body.error.code).toBe('UPSTREAM_UNREACHABLE')
    expect(body.error.message).not.toContain('node.test')
  })
  it('forwards only a bounded Retry-After hint on upstream 429', async () => {
    const { server } = await startGateway(
      new Response('{"code":"rate_limited"}', {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': '12',
          'set-cookie': 'secret=1',
        },
      }),
    )
    const response = await nodeGet(server, INFO)
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('12')
    expect(response.headers.get('set-cookie')).toBeNull()
  })
  it('omits an invalid Retry-After hint', async () => {
    for (const retryAfter of INVALID_RETRY_AFTER) {
      const { server } = await startGateway(
        new Response('{}', {
          status: 429,
          headers: { 'retry-after': retryAfter },
        }),
      )
      const response = await nodeGet(server, INFO)
      expect(response.status).toBe(429)
      expect(response.headers.get('retry-after')).toBeNull()
    }
  })
  it('strips Retry-After from non-429 responses', async () => {
    const { server } = await startGateway(
      new Response('{}', { status: 503, headers: { 'retry-after': '12' } }),
    )
    const response = await nodeGet(server, INFO)
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBeNull()
  })
})
describe('gateway route and method restrictions', () => {
  it('rejects unknown and retired routes', async () => {
    const { fetchMock, server } = await startGateway()
    for (const path of RETIRED_ROUTES) {
      const search = path.endsWith('/search')
      const response = await request(server, path, {
        method: search ? 'POST' : 'GET',
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          ...(search ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(search ? { body: '{}' } : {}),
      })
      await expectGatewayError(response, 404, 'NOT_FOUND')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects unsupported methods on known routes', async () => {
    const { fetchMock, server } = await startGateway()
    for (const path of [INFO, `/api/helm/transactions/${HASH}/settlement`]) {
      const response = await nodePost(server, path, '{}')
      await expectGatewayError(response, 405, 'METHOD_NOT_ALLOWED')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('accepts only exact lowercase 64-hex transaction hashes and addresses', async () => {
    const { fetchMock, server } = await startGateway()
    for (const hash of INVALID_HASHES) {
      for (const path of [
        `/api/helm/transactions/${hash}/status`,
        `/api/helm/transactions/${hash}/settlement`,
        `/api/helm/addresses/${hash}/utxos`,
      ]) {
        const response = await nodeGet(server, path)
        expect(response.status).toBe(404)
      }
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects any query on routes without an allowlist', async () => {
    const { fetchMock, server } = await startGateway()
    for (const path of INVALID_QUERY_ROUTES) {
      const response = await nodeGet(server, path)
      await expectGatewayError(response, 400, 'INVALID_QUERY')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects a raw request-target fragment before contacting the node', async () => {
    const { fetchMock, server } = await startGateway()
    const result = await rawRequest(server, `${INFO}#fragment`, {
      'X-Helm-Node-URL': NODE_URL,
    })
    expect(result.status).toBe(400)
    expect(JSON.parse(result.body)).toMatchObject({
      error: { code: 'INVALID_QUERY' },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
describe('gateway query allowlist', () => {
  it('forwards UTXO limit and cursor in canonical order', async () => {
    const { fetchMock, server } = await startGateway(
      jsonResponse('{"items":[],"next_cursor":null}'),
    )
    const response = await nodeGet(
      server,
      `/api/helm/addresses/${HASH}/utxos?cursor=${HASH}:7&limit=50`,
    )
    expect(response.status).toBe(200)
    expect(urlAt(fetchMock)).toBe(
      `${NODE_URL}/addresses/${HASH}/utxos?limit=50&cursor=${HASH}:7`,
    )
  })
  it('forwards only the UTXO parameters that were provided', async () => {
    for (const [query, canonical] of UTXO_QUERY_CASES) {
      const { fetchMock, server } = await startGateway(
        jsonResponse('{"items":[],"next_cursor":null}'),
      )
      const response = await nodeGet(
        server,
        `/api/helm/addresses/${HASH}/utxos${query}`,
      )
      expect(response.status).toBe(200)
      expect(urlAt(fetchMock)).toBe(
        `${NODE_URL}/addresses/${HASH}/utxos${canonical}`,
      )
    }
  })
  it('forwards the fee vsize', async () => {
    const { fetchMock, server } = await startGateway(
      jsonResponse('{"suggested_fee_rate":0}'),
    )
    const response = await nodeGet(server, '/api/helm/fees?tx_vsize=250')
    expect(response.status).toBe(200)
    expect(urlAt(fetchMock)).toBe(`${NODE_URL}/fees?tx_vsize=250`)
  })
  it('rejects invalid UTXO query parameters before contacting the node', async () => {
    const { fetchMock, server } = await startGateway()
    for (const query of INVALID_UTXO_QUERIES) {
      const response = await nodeGet(
        server,
        `/api/helm/addresses/${HASH}/utxos${query}`,
      )
      await expectGatewayError(response, 400, 'INVALID_QUERY')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('rejects invalid fee query parameters before contacting the node', async () => {
    const { fetchMock, server } = await startGateway()
    for (const query of INVALID_FEE_QUERIES) {
      const response = await nodeGet(server, `/api/helm/fees${query}`)
      await expectGatewayError(response, 400, 'INVALID_QUERY')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
describe('gateway defaults', () => {
  it('uses the specification limits', () => {
    expect(MAX_NODE_URL_LENGTH).toBe(2_048)
    expect(MAX_REQUEST_BODY_BYTES).toBe(1024 * 1024)
    expect(MAX_RESPONSE_BODY_BYTES).toBe(10 * 1024 * 1024)
    expect(UPSTREAM_TIMEOUT_MS).toBe(10_000)
  })
})
