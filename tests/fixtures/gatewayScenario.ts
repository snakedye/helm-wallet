import { request as httpRequest } from 'node:http'
import { expect, vi } from 'vitest'
import type { Mock } from 'vitest'
import { startServer } from '../../server/index.ts'
import type { RunningServer, StartServerOptions } from '../../server/index.ts'

export const NODE_URL = 'http://node.test:3333'
export const HASH = 'ab'.repeat(32)
export const OUTPUTS_BODY = `{"Addresses":["${HASH}"]}`
export const TRANSACTION_BODY = '{"inputs":[],"outputs":[]}'
export type FetchMock = Mock<typeof fetch>

const servers: RunningServer[] = []

export function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export async function startGateway(
  upstream?: Response | FetchMock,
  options: Partial<StartServerOptions> = {},
): Promise<{ fetchMock: FetchMock; server: RunningServer }> {
  const fetchMock =
    typeof upstream === 'function' ? upstream : vi.fn<typeof fetch>()
  if (upstream instanceof Response) fetchMock.mockResolvedValue(upstream)
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    distDir: `${process.cwd()}/dist`,
    env: {},
    fetch: fetchMock,
    ...options,
  })
  servers.push(server)
  return { fetchMock, server }
}

export async function stopServers(): Promise<void> {
  await Promise.all(servers.splice(0).map((server) => server.close()))
}

export function request(
  server: RunningServer,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${server.url}${path}`, init)
}

export function nodeGet(
  server: RunningServer,
  path: string,
  nodeUrl = NODE_URL,
): Promise<Response> {
  return request(server, path, { headers: { 'X-Helm-Node-URL': nodeUrl } })
}

export function nodePost(
  server: RunningServer,
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return request(server, path, {
    method: 'POST',
    headers: {
      'X-Helm-Node-URL': NODE_URL,
      'Content-Type': 'application/json',
      ...headers,
    },
    body,
  })
}

/** Raw HTTP client so fragments are not stripped by `fetch`. */
export function rawRequest(
  server: RunningServer,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: server.host, port: server.port, path, headers },
      (incoming) => {
        let body = ''
        incoming.setEncoding('utf8')
        incoming.on('data', (chunk: string) => {
          body += chunk
        })
        incoming.on('end', () =>
          resolve({ status: incoming.statusCode ?? 0, body }),
        )
      },
    )
    outgoing.on('error', reject)
    outgoing.end()
  })
}

export async function errorBody(
  response: Response,
): Promise<{ error: { code: string; message: string } }> {
  return (await response.json()) as { error: { code: string; message: string } }
}

export async function expectGatewayError(
  response: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(response.status).toBe(status)
  expect((await errorBody(response)).error.code).toBe(code)
}

export function headersAt(fetchMock: FetchMock, index = 0): Headers {
  return new Headers(fetchMock.mock.calls[index]?.[1]?.headers)
}

export function initAt(fetchMock: FetchMock, index = 0): RequestInit {
  const init = fetchMock.mock.calls[index]?.[1]
  if (init === undefined) throw new Error('expected an upstream fetch call')
  return init
}

export function urlAt(fetchMock: FetchMock, index = 0): string {
  return String(fetchMock.mock.calls[index]?.[0])
}

export function bodyTextAt(fetchMock: FetchMock, index = 0): string | null {
  const body = initAt(fetchMock, index).body
  if (body === undefined) return null
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array || body instanceof ArrayBuffer)
    return new TextDecoder().decode(body)
  return null
}
