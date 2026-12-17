import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  DEFAULT_ALLOWED_HOSTS,
  MAX_NODE_URL_LENGTH,
  normalizeNodeBaseUrl,
} from './config.ts'
import { errorPayload, GatewayError } from './errors.ts'
import { isValidUtxoCursor } from '../shared/helm-cursor.ts'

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
  upstreamPath: (match: RegExpExecArray) => string
  query?: 'utxos' | 'fees'
}

const ROUTES: readonly RouteDefinition[] = [
  {
    method: 'GET',
    pattern: /^\/api\/helm\/info$/u,
    upstreamPath: () => '/info',
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/addresses\/([0-9a-f]{64})\/utxos$/u,
    upstreamPath: (match) => `/addresses/${match[1] ?? ''}/utxos`,
    query: 'utxos',
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/transactions\/([0-9a-f]{64})\/status$/u,
    upstreamPath: (match) => `/transactions/${match[1] ?? ''}/status`,
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/transactions\/([0-9a-f]{64})\/settlement$/u,
    upstreamPath: (match) => `/transactions/${match[1] ?? ''}/settlement`,
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/fees$/u,
    upstreamPath: () => '/fees',
    query: 'fees',
  },
  {
    method: 'POST',
    pattern: /^\/api\/helm\/transactions$/u,
    upstreamPath: () => '/transactions',
  },
  {
    method: 'GET',
    pattern: /^\/api\/helm\/mempool$/u,
    upstreamPath: () => '/mempool',
  },
]

export function isGatewayPath(pathname: string): boolean {
  return pathname === GATEWAY_PREFIX || pathname.startsWith(`${GATEWAY_PREFIX}/`)
}

const LIMIT_PATTERN = /^(?:[1-9][0-9]{0,2}|1000)$/u
const UNSIGNED_DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/u
const MAX_U64 = 18446744073709551615n

function invalidQuery(): GatewayError {
  return new GatewayError(
    'INVALID_QUERY',
    400,
    'The Helm gateway query parameters are invalid.',
  )
}

function splitRequestUrl(rawUrl: string): {
  pathname: string
  query: string | null
} {
  if (rawUrl.includes('#')) {
    throw invalidQuery()
  }
  const queryIndex = rawUrl.indexOf('?')
  if (queryIndex === -1) {
    return { pathname: rawUrl, query: null }
  }
  return {
    pathname: rawUrl.slice(0, queryIndex),
    query: rawUrl.slice(queryIndex + 1),
  }
}

function parseAllowedQuery(rawQuery: string | null): Map<string, string> {
  if (rawQuery === null) {
    return new Map()
  }
  if (rawQuery === '') {
    throw invalidQuery()
  }

  const parameters = new Map<string, string>()
  for (const segment of rawQuery.split('&')) {
    const separator = segment.indexOf('=')
    if (separator <= 0 || separator === segment.length - 1) {
      throw invalidQuery()
    }
    const name = segment.slice(0, separator)
    if (name.includes('%') || parameters.has(name)) {
      throw invalidQuery()
    }
    let value: string
    try {
      value = decodeURIComponent(segment.slice(separator + 1))
    } catch {
      throw invalidQuery()
    }
    parameters.set(name, value)
  }
  return parameters
}

function canonicalCursor(value: string): string {
  if (!isValidUtxoCursor(value)) {
    throw invalidQuery()
  }
  return value
}

function canonicalUtxoQuery(parameters: Map<string, string>): string {
  const parts: string[] = []
  for (const name of parameters.keys()) {
    if (name !== 'limit' && name !== 'cursor') {
      throw invalidQuery()
    }
  }

  const limit = parameters.get('limit')
  if (limit !== undefined) {
    if (!LIMIT_PATTERN.test(limit)) {
      throw invalidQuery()
    }
    parts.push(`limit=${limit}`)
  }

  const cursor = parameters.get('cursor')
  if (cursor !== undefined) {
    parts.push(`cursor=${canonicalCursor(cursor)}`)
  }
  return parts.length === 0 ? '' : `?${parts.join('&')}`
}

function canonicalFeeQuery(parameters: Map<string, string>): string {
  for (const name of parameters.keys()) {
    if (name !== 'tx_vsize') {
      throw invalidQuery()
    }
  }
  const txVsize = parameters.get('tx_vsize')
  if (txVsize === undefined) {
    return ''
  }
  if (
    !UNSIGNED_DECIMAL_PATTERN.test(txVsize) ||
    txVsize.length > 20 ||
    BigInt(txVsize) > MAX_U64
  ) {
    throw invalidQuery()
  }
  return `?tx_vsize=${txVsize}`
}

function upstreamQuery(
  kind: RouteDefinition['query'],
  rawQuery: string | null,
): string {
  if (kind === undefined) {
    if (rawQuery !== null) {
      throw invalidQuery()
    }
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
    if (key?.toLowerCase() === normalized && value !== undefined) {
      values.push(value)
    }
  }
  return values
}

function crossOriginError(): GatewayError {
  return new GatewayError(
    'CROSS_ORIGIN_REQUEST',
    403,
    'Cross-origin requests are not allowed.',
  )
}

function normalizeAllowedHostname(value: string): string {
  const normalized = value.trim().toLowerCase()
  return normalized.startsWith('[') && normalized.endsWith(']')
    ? normalized.slice(1, -1)
    : normalized
}

function trustedRequestHost(
  req: IncomingMessage,
  deps: GatewayDependencies,
): string {
  const hosts = rawHeaderValues(req, 'host')
  if (hosts.length !== 1) {
    throw crossOriginError()
  }
  const host = hosts[0]?.trim() ?? ''
  if (host.length === 0 || /[,\s/@\\]/u.test(host)) {
    throw crossOriginError()
  }

  let parsed: URL
  try {
    parsed = new URL(`http://${host}`)
  } catch {
    throw crossOriginError()
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw crossOriginError()
  }

  const allowed = deps.allowedHosts ?? DEFAULT_ALLOWED_HOSTS
  const hostname = normalizeAllowedHostname(parsed.hostname)
  if (!allowed.some((candidate) => normalizeAllowedHostname(candidate) === hostname)) {
    throw crossOriginError()
  }
  return host
}

function assertSameOrigin(
  req: IncomingMessage,
  deps: GatewayDependencies,
): void {
  const fetchSites = rawHeaderValues(req, 'sec-fetch-site')
  if (fetchSites.length > 1) {
    throw crossOriginError()
  }
  const fetchSite = fetchSites[0]
  if (fetchSite !== undefined) {
    const normalized = fetchSite.trim().toLowerCase()
    if (normalized !== 'same-origin' && normalized !== 'none') {
      throw crossOriginError()
    }
  }

  const host = trustedRequestHost(req, deps)
  const scheme =
    (req.socket as { encrypted?: boolean }).encrypted === true ? 'https' : 'http'
  const expectedOrigin =
    deps.publicOrigin ?? `${scheme}://${host}`.toLowerCase()

  const origins = rawHeaderValues(req, 'origin')
  if (origins.length > 1) {
    throw crossOriginError()
  }
  const origin = origins[0]
  if (origin === undefined) {
    return
  }

  const trimmed = origin.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'null') {
    throw crossOriginError()
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw crossOriginError()
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw crossOriginError()
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw crossOriginError()
  }

  if (parsed.origin.toLowerCase() !== expectedOrigin.toLowerCase()) {
    throw crossOriginError()
  }
}

function resolveNodeBaseUrl(req: IncomingMessage): string {
  const values = rawHeaderValues(req, 'x-helm-node-url')
  if (values.length === 0) {
    throw new GatewayError(
      'MISSING_NODE_URL',
      400,
      'The X-Helm-Node-URL header is required.',
    )
  }
  if (values.length > 1) {
    throw new GatewayError(
      'INVALID_NODE_URL',
      400,
      'The X-Helm-Node-URL header is invalid.',
    )
  }

  const value = values[0]?.trim() ?? ''
  if (value.length === 0) {
    throw new GatewayError(
      'INVALID_NODE_URL',
      400,
      'The X-Helm-Node-URL header is invalid.',
    )
  }

  try {
    return normalizeNodeBaseUrl(value)
  } catch {
    throw new GatewayError(
      'INVALID_NODE_URL',
      400,
      'The X-Helm-Node-URL header is invalid.',
    )
  }
}

function assertJsonContentType(req: IncomingMessage): void {
  const values = rawHeaderValues(req, 'content-type')
  if (values.length !== 1) {
    throw new GatewayError(
      'UNSUPPORTED_MEDIA_TYPE',
      415,
      'POST requests must use the application/json content type.',
    )
  }

  const mediaType = values[0]?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mediaType !== 'application/json') {
    throw new GatewayError(
      'UNSUPPORTED_MEDIA_TYPE',
      415,
      'POST requests must use the application/json content type.',
    )
  }
}

function readRequestBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declaredLength = req.headers['content-length']
  if (
    declaredLength !== undefined &&
    !Array.isArray(declaredLength) &&
    /^\d+$/u.test(declaredLength) &&
    Number(declaredLength) > limit
  ) {
    req.resume()
    return Promise.reject(
      new GatewayError(
        'REQUEST_TOO_LARGE',
        413,
        'The request body exceeds the 1 MiB limit.',
      ),
    )
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false

    const cleanup = (): void => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }

    const settle = (action: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      action()
    }

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return
      }
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.byteLength
      if (total > limit) {
        settle(() => {
          req.resume()
          reject(
            new GatewayError(
              'REQUEST_TOO_LARGE',
              413,
              'The request body exceeds the 1 MiB limit.',
            ),
          )
        })
        return
      }
      chunks.push(buffer)
    }

    const onEnd = (): void => {
      settle(() => resolve(Buffer.concat(chunks, total)))
    }

    const onError = (): void => {
      settle(() =>
        reject(
          new GatewayError(
            'INVALID_REQUEST',
            400,
            'The request body could not be read.',
          ),
        ),
      )
    }

    const onAborted = (): void => {
      settle(() =>
        reject(
          new GatewayError(
            'INVALID_REQUEST',
            400,
            'The request body could not be read.',
          ),
        ),
      )
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

function decodeJsonBody(body: Buffer): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    throw new GatewayError(
      'INVALID_JSON',
      400,
      'The request body must be valid JSON.',
    )
  }

  try {
    JSON.parse(text)
  } catch {
    throw new GatewayError(
      'INVALID_JSON',
      400,
      'The request body must be valid JSON.',
    )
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
  if (response.body !== null) {
    void response.body.cancel().catch(() => undefined)
  }
}

async function readBoundedResponse(
  response: Response,
  limit: number,
): Promise<Buffer> {
  const declaredLength = response.headers.get('content-length')
  if (
    declaredLength !== null &&
    /^\d+$/u.test(declaredLength) &&
    Number(declaredLength) > limit
  ) {
    cancelResponseBody(response)
    throw new GatewayError(
      'UPSTREAM_TOO_LARGE',
      502,
      'The Helm node response exceeds the 10 MiB limit.',
    )
  }

  if (response.body === null) {
    return Buffer.alloc(0)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      total += value.byteLength
      if (total > limit) {
        try {
          await reader.cancel()
        } catch {
          // The response is already being discarded.
        }
        throw new GatewayError(
          'UPSTREAM_TOO_LARGE',
          502,
          'The Helm node response exceeds the 10 MiB limit.',
        )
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
  for (const [name, value] of Object.entries(extraHeaders)) {
    res.setHeader(name, value)
  }
  res.end(body)
}

function sendGatewayError(res: ServerResponse, error: GatewayError): void {
  const body = Buffer.from(JSON.stringify(errorPayload(error)), 'utf8')
  sendJsonBuffer(res, error.status, body)
}

function timeoutError(): GatewayError {
  return new GatewayError(
    'UPSTREAM_TIMEOUT',
    504,
    'The Helm node did not respond within 10 seconds.',
  )
}

function unreachableError(): GatewayError {
  return new GatewayError(
    'UPSTREAM_UNREACHABLE',
    502,
    'The Helm node could not be reached.',
  )
}

/**
 * Only one upstream header ever crosses the gateway: a bounded Retry-After on
 * 429. Everything else stays stripped so node headers cannot influence the
 * browser.
 */
function forwardedResponseHeaders(
  response: Response,
): Record<string, string> {
  if (response.status !== 429) {
    return {}
  }
  const value = response.headers.get('retry-after')?.trim() ?? ''
  if (!UNSIGNED_DECIMAL_PATTERN.test(value)) {
    return {}
  }
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    return {}
  }
  return { 'retry-after': String(seconds) }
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
  const abortForClient = (): void => {
    controller.abort()
  }
  req.once('close', abortForClient)
  res.once('close', abortForClient)
  const timeoutMs = deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const headers: Record<string, string> = {}
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
    }

    const init: RequestInit = {
      method,
      headers,
      redirect: 'manual',
      signal: controller.signal,
    }
    if (body !== undefined) {
      init.body = body
    }

    let response: Response
    try {
      response = await deps.fetch(`${baseUrl}${upstreamPath}`, init)
    } catch (error) {
      if (timedOut || isAbortError(error)) {
        throw timeoutError()
      }
      throw unreachableError()
    }

    if (response.status >= 300 && response.status < 400) {
      cancelResponseBody(response)
      throw new GatewayError(
        'UPSTREAM_REDIRECT',
        502,
        'The Helm node attempted a redirect, which is not allowed.',
      )
    }

    let responseBody: Buffer
    try {
      responseBody = await readBoundedResponse(
        response,
        deps.maxResponseBodyBytes ?? MAX_RESPONSE_BODY_BYTES,
      )
    } catch (error) {
      if (error instanceof GatewayError) {
        throw error
      }
      if (timedOut || isAbortError(error)) {
        throw timeoutError()
      }
      throw new GatewayError(
        'UPSTREAM_ERROR',
        502,
        'The Helm node response could not be read.',
      )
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

  const matches: Array<{ route: RouteDefinition; match: RegExpExecArray }> = []
  for (const route of ROUTES) {
    const match = route.pattern.exec(pathname)
    if (match !== null) {
      matches.push({ route, match })
    }
  }

  if (matches.length === 0) {
    throw new GatewayError('NOT_FOUND', 404, 'Unknown Helm gateway route.')
  }

  const selected = matches.find(
    (candidate) => candidate.route.method === req.method,
  )
  if (selected === undefined) {
    res.setHeader(
      'allow',
      matches.map((candidate) => candidate.route.method).join(', '),
    )
    throw new GatewayError(
      'METHOD_NOT_ALLOWED',
      405,
      'This method is not allowed on the Helm gateway route.',
    )
  }

  assertSameOrigin(req, deps)
  const queryString = upstreamQuery(selected.route.query, query)
  const baseUrl = resolveNodeBaseUrl(req)
  let body: string | undefined
  if (selected.route.method === 'POST') {
    assertJsonContentType(req)
    body = decodeJsonBody(
      await readRequestBody(
        req,
        deps.maxRequestBodyBytes ?? MAX_REQUEST_BODY_BYTES,
      ),
    )
  }

  await forwardRequest(
    req,
    res,
    deps,
    selected.route.method,
    baseUrl,
    `${selected.route.upstreamPath(selected.match)}${queryString}`,
    body,
  )
}

/**
 * Handles a request under `/api/helm`. Returns a sanitized JSON error for any
 * failure; upstream bodies are forwarded only with gateway-owned headers.
 */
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
      error instanceof GatewayError
        ? error
        : new GatewayError(
            'INTERNAL_ERROR',
            500,
            'The gateway could not complete the request.',
          )

    if (!req.readableEnded) {
      req.resume()
    }
    sendGatewayError(res, gatewayError)
  }
}
