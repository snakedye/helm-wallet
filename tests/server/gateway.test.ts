// @vitest-environment node
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  MAX_NODE_URL_LENGTH,
  MAX_REQUEST_BODY_BYTES,
  MAX_RESPONSE_BODY_BYTES,
  UPSTREAM_TIMEOUT_MS,
} from '../../server/gateway.ts'
import { startServer } from '../../server/index.ts'
import type { StartServerOptions } from '../../server/index.ts'
import type { RunningServer } from '../../server/index.ts'

const NODE_URL = 'http://node.test:3333'
const HASH = 'ab'.repeat(32)
const OUTPUTS_BODY = `{"Addresses":["${HASH}"]}`
const TRANSACTION_BODY = '{"inputs":[],"outputs":[]}'

const servers: RunningServer[] = []

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function start(
  fetchMock: FetchMock,
  options: Partial<StartServerOptions> = {},
): Promise<RunningServer> {
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    distDir: `${process.cwd()}/dist`,
    env: {},
    fetch: fetchMock,
    ...options,
  })
  servers.push(server)
  return server
}

async function request(
  server: RunningServer,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${server.url}${path}`, init)
}

/**
 * Sends the raw request target unchanged. `fetch` strips URL fragments, so a
 * raw HTTP client is required to prove the gateway rejects them.
 */
function rawRequest(
  server: RunningServer,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: server.host,
        port: server.port,
        path,
        headers,
      },
      (incoming) => {
        let body = ''
        incoming.setEncoding('utf8')
        incoming.on('data', (chunk: string) => {
          body += chunk
        })
        incoming.on('end', () => {
          resolve({ status: incoming.statusCode ?? 0, body })
        })
      },
    )
    outgoing.on('error', reject)
    outgoing.end()
  })
}

async function errorBody(response: Response): Promise<{ error: { code: string; message: string } }> {
  return (await response.json()) as { error: { code: string; message: string } }
}

function headersAt(fetchMock: FetchMock, index = 0): Headers {
  return new Headers(fetchMock.mock.calls[index]?.[1]?.headers)
}

function initAt(fetchMock: FetchMock, index = 0): RequestInit {
  const init = fetchMock.mock.calls[index]?.[1]
  if (init === undefined) {
    throw new Error('expected an upstream fetch call')
  }
  return init
}

function bodyTextAt(fetchMock: FetchMock, index = 0): string | null {
  const body = initAt(fetchMock, index).body
  if (body === undefined) {
    return null
  }
  if (typeof body === 'string') {
    return body
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString('utf8')
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body).toString('utf8')
  }
  return null
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

describe('gateway route table', () => {
  const routes = [
    {
      name: 'info',
      method: 'GET',
      path: '/api/helm/info',
      upstreamPath: '/info',
      body: undefined,
      status: 200,
      responseBody: '{"tip_height":1}',
    },
    {
      name: 'address utxos',
      method: 'GET',
      path: `/api/helm/addresses/${HASH}/utxos`,
      upstreamPath: `/addresses/${HASH}/utxos`,
      body: undefined,
      status: 200,
      responseBody: '{"items":[],"next_cursor":null}',
    },
    {
      name: 'transaction status',
      method: 'GET',
      path: `/api/helm/transactions/${HASH}/status`,
      upstreamPath: `/transactions/${HASH}/status`,
      body: undefined,
      status: 200,
      responseBody: '{"status":"pending"}',
    },
    {
      name: 'transaction settlement',
      method: 'GET',
      path: `/api/helm/transactions/${HASH}/settlement`,
      upstreamPath: `/transactions/${HASH}/settlement`,
      body: undefined,
      status: 200,
      responseBody: `{"tx_hash":"${HASH}","canonical":true}`,
    },
    {
      name: 'fees',
      method: 'GET',
      path: '/api/helm/fees',
      upstreamPath: '/fees',
      body: undefined,
      status: 200,
      responseBody: '{"suggested_fee_rate":0}',
    },
    {
      name: 'transactions',
      method: 'POST',
      path: '/api/helm/transactions',
      upstreamPath: '/transactions',
      body: TRANSACTION_BODY,
      status: 201,
      responseBody: `[${Array.from({ length: 32 }, () => 0).join(',')}]`,
    },
    {
      name: 'mempool',
      method: 'GET',
      path: '/api/helm/mempool',
      upstreamPath: '/mempool',
      body: undefined,
      status: 200,
      responseBody: '[]',
    },
  ] as const

  for (const route of routes) {
    it(`maps ${route.method} ${route.path} to the exact upstream route`, async () => {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse(route.responseBody, route.status))
      const server = await start(fetchMock)
      const headers: Record<string, string> = { 'X-Helm-Node-URL': NODE_URL }
      if (route.body !== undefined) {
        headers['Content-Type'] = 'application/json'
      }

      const response = await request(server, route.path, {
        method: route.method,
        headers,
        ...(route.body === undefined ? {} : { body: route.body }),
      })

      expect(response.status).toBe(route.status)
      expect(await response.text()).toBe(route.responseBody)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${NODE_URL}${route.upstreamPath}`)
      expect(initAt(fetchMock).method).toBe(route.method)
      expect(initAt(fetchMock).redirect).toBe('manual')

      const forwarded = headersAt(fetchMock)
      if (route.body !== undefined) {
        expect(bodyTextAt(fetchMock)).toBe(route.body)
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
    const targets = [
      ['https://example.test/helm/', 'https://example.test/helm/info'],
      ['https://example.test/helm', 'https://example.test/helm/info'],
      ['http://example.test:3333/', 'http://example.test:3333/info'],
      ['http://example.test:3333/a/b/', 'http://example.test:3333/a/b/info'],
    ] as const

    for (const [nodeUrl, expected] of targets) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse('{}'))
      const server = await start(fetchMock)

      const response = await request(server, '/api/helm/info', {
        headers: { 'X-Helm-Node-URL': nodeUrl },
      })

      expect(response.status).toBe(200)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(expected)
    }
  })

  it('allows private, loopback, localhost, and Docker service targets', async () => {
    const targets = [
      'http://10.1.2.3:3333',
      'http://192.168.1.20:3333',
      'http://172.17.0.2:3333',
      'http://127.0.0.1:3333',
      'http://localhost:3333',
      'http://helm-node:3333',
      'http://host.docker.internal:3333',
    ]

    for (const nodeUrl of targets) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse('{}'))
      const server = await start(fetchMock)

      const response = await request(server, '/api/helm/info', {
        headers: { 'X-Helm-Node-URL': nodeUrl },
      })

      expect(response.status).toBe(200)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${nodeUrl}/info`)
    }
  })

  it('requires the node URL header', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info')

    expect(response.status).toBe(400)
    expect((await errorBody(response)).error.code).toBe('MISSING_NODE_URL')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const invalidTargets = [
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

  for (const [label, nodeUrl] of invalidTargets) {
    it(`rejects an invalid target: ${label}`, async () => {
      const fetchMock = vi.fn<typeof fetch>()
      const server = await start(fetchMock)

      const response = await request(server, '/api/helm/info', {
        headers: { 'X-Helm-Node-URL': nodeUrl },
      })

      expect(response.status).toBe(400)
      expect((await errorBody(response)).error.code).toBe('INVALID_NODE_URL')
      expect(fetchMock).not.toHaveBeenCalled()
    })
  }

  it('does not echo the node URL in gateway errors', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockRejectedValue(new TypeError(`fetch failed for ${NODE_URL}`))
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })
    const text = await response.text()

    expect(response.status).toBe(502)
    expect(text).not.toContain(NODE_URL)
    expect(text).not.toContain('node.test')
  })
})

describe('gateway cross-origin protection', () => {
  it('rejects a mismatched Origin header', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        Origin: 'http://evil.test',
      },
    })

    expect(response.status).toBe(403)
    expect((await errorBody(response)).error.code).toBe('CROSS_ORIGIN_REQUEST')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects cross-site and same-site fetch metadata', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const fetchMock = vi.fn<typeof fetch>()
      const server = await start(fetchMock)

      const response = await request(server, '/api/helm/info', {
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          'Sec-Fetch-Site': site,
        },
      })

      expect(response.status).toBe(403)
      expect((await errorBody(response)).error.code).toBe('CROSS_ORIGIN_REQUEST')
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })

  it('rejects opaque origins', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        Origin: 'null',
      },
    })

    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows a same-origin request and adds no CORS headers', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('{}'))
    const server = await start(fetchMock)

    const response = await fetch(`${server.url}/api/helm/info`, {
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
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('[]'))
    const server = await start(fetchMock)

    const accepted = await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: OUTPUTS_BODY,
    })
    expect(accepted.status).toBe(200)

    for (const contentType of ['text/plain', 'application/json-patch+json', '']) {
      const rejected = await request(server, '/api/helm/transactions', {
        method: 'POST',
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          ...(contentType === '' ? {} : { 'Content-Type': contentType }),
        },
        body: OUTPUTS_BODY,
      })
      expect(rejected.status).toBe(415)
      expect((await errorBody(rejected)).error.code).toBe('UNSUPPORTED_MEDIA_TYPE')
    }

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed JSON before contacting the node', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
      },
      body: '{"Addresses":',
    })

    expect(response.status).toBe(400)
    expect((await errorBody(response)).error.code).toBe('INVALID_JSON')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects request bodies larger than the configured limit', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock, { maxRequestBodyBytes: 64 })

    const response = await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
      },
      body: `{"pad":"${'a'.repeat(80)}"}`,
    })

    expect(response.status).toBe(413)
    expect((await errorBody(response)).error.code).toBe('REQUEST_TOO_LARGE')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards only the body and JSON content type', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('[]'))
    const server = await start(fetchMock)

    await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
        Cookie: 'session=secret',
        Authorization: 'Bearer secret',
        'X-Custom-Header': 'forbidden',
      },
      body: OUTPUTS_BODY,
    })

    const forwarded = headersAt(fetchMock)
    expect([...forwarded.keys()].sort()).toEqual(['content-type'])
    expect(forwarded.get('cookie')).toBeNull()
    expect(forwarded.get('authorization')).toBeNull()
    expect(forwarded.get('x-custom-header')).toBeNull()
  })
})

describe('gateway upstream constraints', () => {
  it('forwards a legacy structured 503 info response unchanged', async () => {
    const legacyBody = JSON.stringify({
      status: 'quarantined',
      syncing: false,
      tip_hash: '00'.repeat(32),
      tip_height: 9,
      available_supply: 0,
      public_key: '00'.repeat(32),
      peers: [],
      cummulative_difficulty: '00'.repeat(32),
    })
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse(legacyBody, 503))
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(503)
    expect(await response.text()).toBe(legacyBody)
  })

  it('returns upstream status and body for client classification', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('{"error":"rejected"}', 400))
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
      },
      body: TRANSACTION_BODY,
    })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe('{"error":"rejected"}')
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('strips every unrelated upstream response header', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response('[]', {
        status: 200,
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'node_session=secret; HttpOnly',
          location: 'https://evil.test/redirect',
          'www-authenticate': 'Basic realm="node"',
          server: 'helm-node',
          'x-upstream-secret': 'hidden',
        },
      }),
    )
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/transactions', {
      method: 'POST',
      headers: {
        'X-Helm-Node-URL': NODE_URL,
        'Content-Type': 'application/json',
      },
      body: OUTPUTS_BODY,
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('[]')
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('www-authenticate')).toBeNull()
    expect(response.headers.get('server')).toBeNull()
    expect(response.headers.get('x-upstream-secret')).toBeNull()
  })

  it('treats any upstream redirect as a failure without following it', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response('', {
        status: 302,
        headers: { location: 'https://evil.test/' },
      }),
    )
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(502)
    expect((await errorBody(response)).error.code).toBe('UPSTREAM_REDIRECT')
    expect(response.headers.get('location')).toBeNull()
    expect(initAt(fetchMock).redirect).toBe('manual')
  })

  it('rejects upstream bodies larger than the configured limit', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('x'.repeat(257)))
    const server = await start(fetchMock, { maxResponseBodyBytes: 256 })

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(502)
    expect((await errorBody(response)).error.code).toBe('UPSTREAM_TOO_LARGE')
  })

  it('enforces the response limit for chunked bodies without a length header', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(200))
        controller.enqueue(new Uint8Array(200))
        controller.close()
      },
    })
    fetchMock.mockResolvedValue(new Response(stream))
    const server = await start(fetchMock, { maxResponseBodyBytes: 256 })

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(502)
    expect((await errorBody(response)).error.code).toBe('UPSTREAM_TOO_LARGE')
  })

  it('aborts a slow upstream request after the timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockImplementation((_input, init) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal
        if (signal === null || signal === undefined) {
          reject(new Error('missing abort signal'))
          return
        }
        signal.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    const server = await start(fetchMock, { timeoutMs: 25 })

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(504)
    expect((await errorBody(response)).error.code).toBe('UPSTREAM_TIMEOUT')
  })

  it('reports an unreachable node without leaking its address', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(502)
    const body = await errorBody(response)
    expect(body.error.code).toBe('UPSTREAM_UNREACHABLE')
    expect(body.error.message).not.toContain('node.test')
  })

  it('forwards only a bounded Retry-After hint on upstream 429', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response('{"code":"rate_limited"}', {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': '12',
          'set-cookie': 'secret=1',
        },
      }),
    )
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('12')
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('omits an invalid Retry-After hint', async () => {
    for (const retryAfter of ['0', '3601', 'abc', '1.5', '', '5s']) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(
        new Response('{}', {
          status: 429,
          headers: { 'retry-after': retryAfter },
        }),
      )
      const server = await start(fetchMock)

      const response = await request(server, '/api/helm/info', {
        headers: { 'X-Helm-Node-URL': NODE_URL },
      })

      expect(response.status).toBe(429)
      expect(response.headers.get('retry-after')).toBeNull()
    }
  })

  it('strips Retry-After from non-429 responses', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(
      new Response('{}', {
        status: 503,
        headers: { 'retry-after': '12' },
      }),
    )
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/info', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBeNull()
  })
})

describe('gateway route and method restrictions', () => {
  it('rejects unknown and retired routes', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    for (const path of [
      '/api/helm/unknown',
      '/api/helm/outputs',
      '/api/helm/outputs/search',
      `/api/helm/transactions/${HASH}/confirmations`,
      `/api/helm/transactions/${HASH}/settlement/extra`,
      `/api/helm/transactions/${HASH}/block`,
      '/api/helm/transactions/not-a-hash',
      `/api/helm/addresses/${HASH.slice(0, 63)}/utxos`,
    ]) {
      const response = await request(server, path, {
        method: path.endsWith('/search') ? 'POST' : 'GET',
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          ...(path.endsWith('/search')
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        ...(path.endsWith('/search') ? { body: '{}' } : {}),
      })
      expect(response.status).toBe(404)
      expect((await errorBody(response)).error.code).toBe('NOT_FOUND')
    }

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects unsupported methods on known routes', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    for (const path of [
      '/api/helm/info',
      `/api/helm/transactions/${HASH}/settlement`,
    ]) {
      const response = await request(server, path, {
        method: 'POST',
        headers: {
          'X-Helm-Node-URL': NODE_URL,
          'Content-Type': 'application/json',
        },
        body: '{}',
      })

      expect(response.status).toBe(405)
      expect((await errorBody(response)).error.code).toBe('METHOD_NOT_ALLOWED')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts only exact lowercase 64-hex transaction hashes and addresses', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const invalid = [
      HASH.toUpperCase(),
      HASH.slice(0, 63),
      `${HASH}0`,
      `0x${HASH.slice(2)}`,
      HASH.replace(/a/g, 'g'),
    ]

    for (const hash of invalid) {
      for (const path of [
        `/api/helm/transactions/${hash}/status`,
        `/api/helm/transactions/${hash}/settlement`,
        `/api/helm/addresses/${hash}/utxos`,
      ]) {
        const response = await request(server, path, {
          headers: { 'X-Helm-Node-URL': NODE_URL },
        })
        expect(response.status).toBe(404)
      }
    }

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects any query on routes without an allowlist', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    for (const path of [
      '/api/helm/info?debug=1',
      `/api/helm/transactions/${HASH}/status?x=1`,
      `/api/helm/transactions/${HASH}/settlement?x=1`,
    ]) {
      const response = await request(server, path, {
        headers: { 'X-Helm-Node-URL': NODE_URL },
      })
      expect(response.status).toBe(400)
      expect((await errorBody(response)).error.code).toBe('INVALID_QUERY')
    }

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a raw request-target fragment before contacting the node', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    const result = await rawRequest(server, '/api/helm/info#fragment', {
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
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('{"items":[],"next_cursor":null}'))
    const server = await start(fetchMock)

    const response = await request(
      server,
      `/api/helm/addresses/${HASH}/utxos?cursor=${HASH}:7&limit=50`,
      { headers: { 'X-Helm-Node-URL': NODE_URL } },
    )

    expect(response.status).toBe(200)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${NODE_URL}/addresses/${HASH}/utxos?limit=50&cursor=${HASH}:7`,
    )
  })

  it('forwards only the UTXO parameters that were provided', async () => {
    for (const [query, canonical] of [
      ['?limit=1', '?limit=1'],
      ['?limit=1000', '?limit=1000'],
      [`?cursor=${HASH}:255`, `?cursor=${HASH}:255`],
      [`?cursor=${HASH}%3A9`, `?cursor=${HASH}:9`],
    ] as const) {
      const fetchMock = vi.fn<typeof fetch>()
      fetchMock.mockResolvedValue(jsonResponse('{"items":[],"next_cursor":null}'))
      const server = await start(fetchMock)

      const response = await request(
        server,
        `/api/helm/addresses/${HASH}/utxos${query}`,
        { headers: { 'X-Helm-Node-URL': NODE_URL } },
      )

      expect(response.status).toBe(200)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        `${NODE_URL}/addresses/${HASH}/utxos${canonical}`,
      )
    }
  })

  it('forwards the fee vsize', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    fetchMock.mockResolvedValue(jsonResponse('{"suggested_fee_rate":0}'))
    const server = await start(fetchMock)

    const response = await request(server, '/api/helm/fees?tx_vsize=250', {
      headers: { 'X-Helm-Node-URL': NODE_URL },
    })

    expect(response.status).toBe(200)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${NODE_URL}/fees?tx_vsize=250`)
  })

  it('rejects invalid UTXO query parameters before contacting the node', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    for (const query of [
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
    ]) {
      const response = await request(
        server,
        `/api/helm/addresses/${HASH}/utxos${query}`,
        { headers: { 'X-Helm-Node-URL': NODE_URL } },
      )
      expect(response.status).toBe(400)
      expect((await errorBody(response)).error.code).toBe('INVALID_QUERY')
    }

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects invalid fee query parameters before contacting the node', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start(fetchMock)

    for (const query of [
      '?tx_vsize=',
      '?tx_vsize=-1',
      '?tx_vsize=1.5',
      '?tx_vsize=01',
      '?tx_vsize=18446744073709551616',
      '?tx_vsize=1&tx_vsize=2',
      '?limit=1',
      '?tx_vsize=1&extra=2',
    ]) {
      const response = await request(server, `/api/helm/fees${query}`, {
        headers: { 'X-Helm-Node-URL': NODE_URL },
      })
      expect(response.status).toBe(400)
      expect((await errorBody(response)).error.code).toBe('INVALID_QUERY')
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
