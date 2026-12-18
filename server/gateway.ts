import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  DEFAULT_ALLOWED_HOSTS,
  MAX_NODE_URL_LENGTH,
  normalizeNodeBaseUrl,
} from './config.ts'
import { errorPayload, GatewayError } from './errors.ts'
import type { GatewayErrorCode } from './errors.ts'
import { isValidUtxoCursor } from '../shared/helm-cursor.ts'
import {
  BROADCAST_PEER_CHECK_FAILED,
  BROADCAST_REJECTION_HEADER,
  NO_BROADCAST_PEERS,
} from '../shared/helm-broadcast.ts'

export { MAX_NODE_URL_LENGTH }
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024
export const MAX_RESPONSE_BODY_BYTES = 10 * 1024 * 1024
export const UPSTREAM_TIMEOUT_MS = 10_000
export const GATEWAY_PREFIX = '/api/helm'

export interface GatewayDependencies {
  fetch: typeof fetch
  timeoutMs?: number
  maxRequestBodyBytes?: number
  maxResponseBodyBytes?: number
  allowedHosts?: readonly string[]
  publicOrigin?: string | null
}

interface RouteDefinition {
  method: 'GET' | 'POST'
  pattern: RegExp
  query?: 'utxos' | 'fees'
}

// Only exact, canonical paths from this allowlist can be forwarded.
const ROUTES: readonly RouteDefinition[] = [
  { method: 'GET', pattern: /^\/api\/helm\/info$/u },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/addresses\/[0-9a-f]{64}\/utxos$/u,
    query: 'utxos',
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/transactions\/[0-9a-f]{64}\/status$/u,
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/transactions\/[0-9a-f]{64}\/settlement$/u,
  },
  { method: 'GET', pattern: /^\/api\/helm\/fees$/u, query: 'fees' },
  { method: 'POST', pattern: /^\/api\/helm\/transactions$/u },
  { method: 'GET', pattern: /^\/api\/helm\/mempool$/u },
]
export function isGatewayPath(pathname: string): boolean {
  return (
    pathname === GATEWAY_PREFIX || pathname.startsWith(`${GATEWAY_PREFIX}/`)
  )
}

const LIMIT_PATTERN = /^(?:[1-9][0-9]{0,2}|1000)$/u
const UNSIGNED_DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/u
const MAX_U64 = 18446744073709551615n

const ERROR_SPECS = {
  invalidQuery: [
    'INVALID_QUERY',
    400,
    'The Helm gateway query parameters are invalid.',
  ],
  crossOrigin: [
    'CROSS_ORIGIN_REQUEST',
    403,
    'Cross-origin requests are not allowed.',
  ],
  missingNodeUrl: [
    'MISSING_NODE_URL',
    400,
    'The X-Helm-Node-URL header is required.',
  ],
  invalidNodeUrl: [
    'INVALID_NODE_URL',
    400,
    'The X-Helm-Node-URL header is invalid.',
  ],
  unsupportedMediaType: [
    'UNSUPPORTED_MEDIA_TYPE',
    415,
    'POST requests must use the application/json content type.',
  ],
  requestTooLarge: [
    'REQUEST_TOO_LARGE',
    413,
    'The request body exceeds the 1 MiB limit.',
  ],
  invalidRequest: [
    'INVALID_REQUEST',
    400,
    'The request body could not be read.',
  ],
  invalidJson: ['INVALID_JSON', 400, 'The request body must be valid JSON.'],
  upstreamTooLarge: [
    'UPSTREAM_TOO_LARGE',
    502,
    'The Helm node response exceeds the 10 MiB limit.',
  ],
  timeout: [
    'UPSTREAM_TIMEOUT',
    504,
    'The Helm node did not respond within 10 seconds.',
  ],
  unreachable: [
    'UPSTREAM_UNREACHABLE',
    502,
    'The Helm node could not be reached.',
  ],
  redirect: [
    'UPSTREAM_REDIRECT',
    502,
    'The Helm node attempted a redirect, which is not allowed.',
  ],
  upstreamError: [
    'UPSTREAM_ERROR',
    502,
    'The Helm node response could not be read.',
  ],
  noBroadcastPeers: [
    NO_BROADCAST_PEERS,
    503,
    'Your Helm node has no connected peers. Wait for it to connect, then try again.',
  ],
  broadcastPeerCheckFailed: [
    BROADCAST_PEER_CHECK_FAILED,
    503,
    'The wallet could not check for connected peers. Check your node connection, then try again.',
  ],
  notFound: ['NOT_FOUND', 404, 'Unknown Helm gateway route.'],
  methodNotAllowed: [
    'METHOD_NOT_ALLOWED',
    405,
    'This method is not allowed on the Helm gateway route.',
  ],
  internal: [
    'INTERNAL_ERROR',
    500,
    'The gateway could not complete the request.',
  ],
} as const satisfies Record<string, readonly [GatewayErrorCode, number, string]>

type ErrorKind = keyof typeof ERROR_SPECS
function makeError(kind: ErrorKind): GatewayError {
  const [code, status, message] = ERROR_SPECS[kind]
  return new GatewayError(code, status, message)
}
function fail(kind: ErrorKind): never {
  throw makeError(kind)
}
function splitRequestUrl(rawUrl: string): {
  pathname: string
  query: string | null
} {
  if (rawUrl.includes('#')) fail('invalidQuery')
  const queryIndex = rawUrl.indexOf('?')
  if (queryIndex === -1) return { pathname: rawUrl, query: null }
  return {
    pathname: rawUrl.slice(0, queryIndex),
    query: rawUrl.slice(queryIndex + 1),
  }
}
function parseAllowedQuery(rawQuery: string | null): Map<string, string> {
  if (rawQuery === null) return new Map()
  if (rawQuery === '') fail('invalidQuery')
  const parameters = new Map<string, string>()
  for (const segment of rawQuery.split('&')) {
    const separator = segment.indexOf('=')
    if (separator <= 0 || separator === segment.length - 1) fail('invalidQuery')
    const name = segment.slice(0, separator)
    if (name.includes('%') || parameters.has(name)) fail('invalidQuery')
    let value: string
    try {
      value = decodeURIComponent(segment.slice(separator + 1))
    } catch {
      fail('invalidQuery')
    }
    parameters.set(name, value)
  }
  return parameters
}
function canonicalUtxoQuery(parameters: Map<string, string>): string {
  for (const name of parameters.keys()) {
    if (name !== 'limit' && name !== 'cursor') fail('invalidQuery')
  }
  const parts: string[] = []
  const limit = parameters.get('limit')
  if (limit !== undefined) {
    if (!LIMIT_PATTERN.test(limit)) fail('invalidQuery')
    parts.push(`limit=${limit}`)
  }
  const cursor = parameters.get('cursor')
  if (cursor !== undefined) {
    if (!isValidUtxoCursor(cursor)) fail('invalidQuery')
    parts.push(`cursor=${cursor}`)
  }
  return parts.length === 0 ? '' : `?${parts.join('&')}`
}
function canonicalFeeQuery(parameters: Map<string, string>): string {
  for (const name of parameters.keys()) {
    if (name !== 'tx_vsize') fail('invalidQuery')
  }
  const txVsize = parameters.get('tx_vsize')
  if (txVsize === undefined) return ''
  if (
    !UNSIGNED_DECIMAL_PATTERN.test(txVsize) ||
    txVsize.length > 20 ||
    BigInt(txVsize) > MAX_U64
  ) {
    fail('invalidQuery')
  }
  return `?tx_vsize=${txVsize}`
}
function upstreamQuery(
  kind: RouteDefinition['query'],
  rawQuery: string | null,
): string {
  if (kind === undefined) {
    if (rawQuery !== null) fail('invalidQuery')
    return ''
  }
  const parameters = parseAllowedQuery(rawQuery)
  return kind === 'utxos'
    ? canonicalUtxoQuery(parameters)
    : canonicalFeeQuery(parameters)
}

function rawHeaderValues(req: IncomingMessage, name: string): string[] {
  const normalized = name.toLowerCase()
  const values: string[] = []
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const key = req.rawHeaders[index]
    const value = req.rawHeaders[index + 1]
    if (key?.toLowerCase() === normalized && value !== undefined)
      values.push(value)
  }
  return values
}
function normalizeAllowedHostname(value: string): string {
  const normalized = value.trim().toLowerCase()
  return normalized.startsWith('[') && normalized.endsWith(']')
    ? normalized.slice(1, -1)
    : normalized
}
function parseRootUrl(value: string): URL {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    fail('crossOrigin')
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    fail('crossOrigin')
  }
  return parsed
}
function trustedRequestHost(
  req: IncomingMessage,
  deps: GatewayDependencies,
): string {
  const hosts = rawHeaderValues(req, 'host')
  if (hosts.length !== 1) fail('crossOrigin')
  const host = hosts[0]?.trim() ?? ''
  if (host.length === 0 || /[,\s/@\\]/u.test(host)) fail('crossOrigin')

  const parsed = parseRootUrl(`http://${host}`)
  const allowed = deps.allowedHosts ?? DEFAULT_ALLOWED_HOSTS
  const hostname = normalizeAllowedHostname(parsed.hostname)
  if (
    !allowed.some(
      (candidate) => normalizeAllowedHostname(candidate) === hostname,
    )
  ) {
    fail('crossOrigin')
  }
  return host
}
function assertSameOrigin(
  req: IncomingMessage,
  deps: GatewayDependencies,
): void {
  const fetchSites = rawHeaderValues(req, 'sec-fetch-site')
  if (fetchSites.length > 1) fail('crossOrigin')
  const fetchSite = fetchSites[0]
  if (fetchSite !== undefined) {
    const normalized = fetchSite.trim().toLowerCase()
    if (normalized !== 'same-origin' && normalized !== 'none')
      fail('crossOrigin')
  }

  const host = trustedRequestHost(req, deps)
  const scheme =
    (req.socket as { encrypted?: boolean }).encrypted === true
      ? 'https'
      : 'http'
  const expectedOrigin =
    deps.publicOrigin ?? `${scheme}://${host}`.toLowerCase()

  const origins = rawHeaderValues(req, 'origin')
  if (origins.length > 1) fail('crossOrigin')
  const origin = origins[0]
  if (origin === undefined) return

  const trimmed = origin.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'null')
    fail('crossOrigin')
  const parsed = parseRootUrl(trimmed)
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.origin.toLowerCase() !== expectedOrigin.toLowerCase()
  ) {
    fail('crossOrigin')
  }
}
function resolveNodeBaseUrl(req: IncomingMessage): string {
  const values = rawHeaderValues(req, 'x-helm-node-url')
  if (values.length === 0) fail('missingNodeUrl')
  if (values.length > 1) fail('invalidNodeUrl')
  try {
    return normalizeNodeBaseUrl(values[0]?.trim() ?? '')
  } catch {
    fail('invalidNodeUrl')
  }
}
function assertJsonContentType(req: IncomingMessage): void {
  const values = rawHeaderValues(req, 'content-type')
  const mediaType = values[0]?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (values.length !== 1 || mediaType !== 'application/json')
    fail('unsupportedMediaType')
}
function declaredLengthExceeds(value: unknown, limit: number): boolean {
  return (
    typeof value === 'string' && /^\d+$/u.test(value) && Number(value) > limit
  )
}
function readRequestBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (declaredLengthExceeds(req.headers['content-length'], limit)) {
    req.resume()
    return Promise.reject(makeError('requestTooLarge'))
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      req
        .off('data', onData)
        .off('end', onEnd)
        .off('error', onError)
        .off('aborted', onError)
      action()
    }
    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.byteLength
      if (total > limit) {
        finish(() => {
          req.resume()
          reject(makeError('requestTooLarge'))
        })
        return
      }
      chunks.push(buffer)
    }
    const onEnd = (): void =>
      finish(() => resolve(Buffer.concat(chunks, total)))
    const onError = (): void =>
      finish(() => reject(makeError('invalidRequest')))
    req
      .on('data', onData)
      .on('end', onEnd)
      .on('error', onError)
      .on('aborted', onError)
  })
}
function decodeJsonBody(body: Buffer): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    JSON.parse(text)
  } catch {
    fail('invalidJson')
  }
  return text
}
function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}
function cancelResponseBody(response: Response): void {
  if (response.body !== null) void response.body.cancel().catch(() => undefined)
}
async function readBoundedResponse(
  response: Response,
  limit: number,
): Promise<Buffer> {
  if (declaredLengthExceeds(response.headers.get('content-length'), limit)) {
    cancelResponseBody(response)
    fail('upstreamTooLarge')
  }
  if (response.body === null) return Buffer.alloc(0)

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        try {
          await reader.cancel()
        } catch {
          // The response is already being discarded.
        }
        fail('upstreamTooLarge')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    total,
  )
}
function sendJsonBuffer(
  res: ServerResponse,
  status: number,
  body: Buffer,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('content-length', String(body.byteLength))
  for (const [name, value] of Object.entries(extraHeaders))
    res.setHeader(name, value)
  res.end(body)
}

// Only a bounded Retry-After on 429 ever crosses the gateway; all other node headers are stripped.
function forwardedResponseHeaders(response: Response): Record<string, string> {
  if (response.status !== 429) return {}
  const value = response.headers.get('retry-after')?.trim() ?? ''
  if (!UNSIGNED_DECIMAL_PATTERN.test(value)) return {}
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) return {}
  return { 'retry-after': String(seconds) }
}

async function requireBroadcastPeers(
  deps: GatewayDependencies,
  baseUrl: string,
  signal: AbortSignal,
): Promise<void> {
  let peers: unknown
  try {
    const response = await deps.fetch(`${baseUrl}/info`, {
      method: 'GET',
      redirect: 'manual',
      signal,
    })
    if (!response.ok) {
      cancelResponseBody(response)
      fail('broadcastPeerCheckFailed')
    }
    const body = await readBoundedResponse(
      response,
      deps.maxResponseBodyBytes ?? MAX_RESPONSE_BODY_BYTES,
    )
    const info: unknown = JSON.parse(body.toString('utf8'))
    if (info !== null && typeof info === 'object' && 'peers' in info)
      peers = info.peers
  } catch {
    fail('broadcastPeerCheckFailed')
  }
  if (
    signal.aborted ||
    !Array.isArray(peers) ||
    !peers.every(
      (peer: unknown) => typeof peer === 'string' && peer.trim() !== '',
    )
  )
    fail('broadcastPeerCheckFailed')
  if (peers.length === 0) fail('noBroadcastPeers')
}

async function forwardRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GatewayDependencies,
  method: 'GET' | 'POST',
  baseUrl: string,
  upstreamPath: string,
  body: string | undefined,
): Promise<void> {
  const controller = new AbortController()
  let timedOut = false
  const abortForClient = (): void => controller.abort()
  req.once('close', abortForClient)
  res.once('close', abortForClient)
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS)

  try {
    if (method === 'POST') {
      await requireBroadcastPeers(deps, baseUrl, controller.signal)
    }
    const init: RequestInit = {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      redirect: 'manual',
      signal: controller.signal,
      ...(body === undefined ? {} : { body }),
    }
    let response: Response
    try {
      response = await deps.fetch(`${baseUrl}${upstreamPath}`, init)
    } catch (error) {
      if (timedOut || isAbortError(error)) fail('timeout')
      fail('unreachable')
    }
    if (response.status >= 300 && response.status < 400) {
      cancelResponseBody(response)
      fail('redirect')
    }

    let responseBody: Buffer
    try {
      responseBody = await readBoundedResponse(
        response,
        deps.maxResponseBodyBytes ?? MAX_RESPONSE_BODY_BYTES,
      )
    } catch (error) {
      if (error instanceof GatewayError) throw error
      if (timedOut || isAbortError(error)) fail('timeout')
      fail('upstreamError')
    }
    sendJsonBuffer(
      res,
      response.status,
      responseBody,
      forwardedResponseHeaders(response),
    )
  } finally {
    clearTimeout(timer)
    req.off('close', abortForClient)
    res.off('close', abortForClient)
  }
}
async function dispatchGateway(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GatewayDependencies,
): Promise<void> {
  const { pathname, query } = splitRequestUrl(req.url ?? '')
  const matches = ROUTES.filter((route) => route.pattern.test(pathname))
  if (matches.length === 0) fail('notFound')
  const selected = matches.find((candidate) => candidate.method === req.method)
  if (selected === undefined) {
    res.setHeader(
      'allow',
      matches.map((candidate) => candidate.method).join(', '),
    )
    fail('methodNotAllowed')
  }

  assertSameOrigin(req, deps)
  const queryString = upstreamQuery(selected.query, query)
  const baseUrl = resolveNodeBaseUrl(req)
  let body: string | undefined
  if (selected.method === 'POST') {
    assertJsonContentType(req)
    body = decodeJsonBody(
      await readRequestBody(
        req,
        deps.maxRequestBodyBytes ?? MAX_REQUEST_BODY_BYTES,
      ),
    )
  }
  const upstreamPath = `${pathname.slice(GATEWAY_PREFIX.length)}${queryString}`
  await forwardRequest(
    req,
    res,
    deps,
    selected.method,
    baseUrl,
    upstreamPath,
    body,
  )
}

// Returns a sanitized JSON error for any failure; upstream bodies only cross with gateway-owned headers.
export async function handleGatewayRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: GatewayDependencies,
): Promise<void> {
  req.on('error', () => undefined)
  try {
    await dispatchGateway(req, res, deps)
  } catch (error) {
    if (res.headersSent) {
      res.destroy()
      return
    }
    const gatewayError =
      error instanceof GatewayError ? error : makeError('internal')
    if (!req.readableEnded) req.resume()
    const body = Buffer.from(JSON.stringify(errorPayload(gatewayError)), 'utf8')
    const extraHeaders: Record<string, string> =
      gatewayError.code === NO_BROADCAST_PEERS ||
      gatewayError.code === BROADCAST_PEER_CHECK_FAILED
        ? { [BROADCAST_REJECTION_HEADER]: gatewayError.code }
        : {}
    sendJsonBuffer(res, gatewayError.status, body, extraHeaders)
  }
}
