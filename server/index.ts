import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  loadHost,
  loadPort,
  loadRuntimeConfig,
  loadServerSecurityConfig,
} from './config.ts'
import type { RuntimeConfig } from './config.ts'
import { GatewayError, errorPayload } from './errors.ts'
import { handleGatewayRequest, isGatewayPath } from './gateway.ts'
import type { GatewayDependencies } from './gateway.ts'
import {
  cacheControlFor,
  precompressedName,
  selectEncoding,
} from './static-assets.ts'
import type { CompressionEncoding } from './static-assets.ts'

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

export interface StartServerOptions {
  port?: number
  host?: string
  distDir?: string
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  timeoutMs?: number
  maxRequestBodyBytes?: number
  maxResponseBodyBytes?: number
  allowedHosts?: readonly string[]
  publicOrigin?: string | null
}

export interface RunningServer {
  url: string
  host: string
  port: number
  close: () => Promise<void>
}

interface ServerContext {
  distDir: string
  env: NodeJS.ProcessEnv
  gateway: GatewayDependencies
}
function requestPathname(rawUrl: string): string {
  const pathname = rawUrl.split('#', 1)[0]!.split('?', 1)[0]!
  return pathname === '' ? '/' : pathname
}
function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  includeBody = true,
): void {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('content-length', String(body.byteLength))
  res.end(includeBody ? body : undefined)
}
function sendApiError(
  res: ServerResponse,
  code: string,
  status: number,
  message: string,
): void {
  sendJson(res, status, { error: { code, message } })
}
function sendMethodNotAllowed(
  res: ServerResponse,
  allowed: readonly string[],
): void {
  res.setHeader('allow', allowed.join(', '))
  sendApiError(
    res,
    'METHOD_NOT_ALLOWED',
    405,
    'This method is not allowed on this route.',
  )
}
function sendTextNotFound(res: ServerResponse): void {
  const body = Buffer.from('Not found', 'utf8')
  res.statusCode = 404
  res.setHeader('content-type', 'text/plain; charset=utf-8')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('content-length', String(body.byteLength))
  res.end(body)
}
function mimeTypeFor(filePath: string): string {
  return (
    MIME_TYPES[filePath.slice(filePath.lastIndexOf('.')).toLowerCase()] ??
    'application/octet-stream'
  )
}
function hasFileExtension(pathname: string): boolean {
  return (pathname.split('/').pop() ?? '').includes('.')
}
async function statOrNull(filePath: string): Promise<Stats | null> {
  try {
    return await stat(filePath)
  } catch {
    return null
  }
}
async function handleStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  distDir: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendMethodNotAllowed(res, ['GET', 'HEAD'])
    return
  }
  const notFound = (): void => sendTextNotFound(res)

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return notFound()
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return notFound()

  const relative = decoded.replace(/^\/+/u, '')
  const invalidSegment = relative
    .split('/')
    .some(
      (segment) =>
        segment === '..' ||
        (segment.startsWith('.') && segment !== '.well-known'),
    )
  if (invalidSegment) return notFound()

  const root = resolve(distDir)
  const candidate = resolve(root, relative)
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`))
    return notFound()

  let filePath = candidate
  const candidateStat = await statOrNull(candidate)
  if (candidateStat?.isDirectory() === true)
    filePath = resolve(candidate, 'index.html')
  let fileStat = await statOrNull(filePath)
  if (fileStat?.isFile() !== true) {
    if (hasFileExtension(decoded)) return notFound()
    filePath = resolve(root, 'index.html')
    fileStat = await statOrNull(filePath)
    if (fileStat?.isFile() !== true) return notFound()
  }

  let realFile: string
  let body: Buffer
  try {
    const realRoot = await realpath(root)
    realFile = await realpath(filePath)
    if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${sep}`)) {
      return notFound()
    }
    body = await readFile(realFile)
  } catch {
    return notFound()
  }

  // Prefer a precompressed sibling; a missing artifact falls back to raw bytes.
  const encoding = selectEncoding(req.headers['accept-encoding'])
  let contentEncoding: CompressionEncoding | null = null
  if (encoding !== null) {
    try {
      body = await readFile(precompressedName(realFile, encoding))
      contentEncoding = encoding
    } catch {
      contentEncoding = null
    }
  }

  const headers: Record<string, string> = {
    'content-type': mimeTypeFor(filePath),
    'content-length': String(body.byteLength),
    'cache-control': cacheControlFor(decoded),
    // The variant depends on the request header, so caches must key on it.
    vary: 'accept-encoding',
    ...(contentEncoding === null
      ? {}
      : { 'content-encoding': contentEncoding }),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy':
      'camera=(self), microphone=(), geolocation=(), payment=()',
    'content-security-policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  }
  res.statusCode = 200
  for (const [name, value] of Object.entries(headers))
    res.setHeader(name, value)
  res.end(req.method === 'HEAD' ? undefined : body)
}
function handleRuntimeConfig(
  req: IncomingMessage,
  res: ServerResponse,
  env: NodeJS.ProcessEnv,
): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendMethodNotAllowed(res, ['GET', 'HEAD'])
    return
  }
  let config: RuntimeConfig
  try {
    config = loadRuntimeConfig(env)
  } catch {
    sendApiError(
      res,
      'CONFIG_ERROR',
      500,
      'The runtime configuration is invalid.',
    )
    return
  }
  sendJson(res, 200, config, req.method !== 'HEAD')
}
function handleHealth(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendMethodNotAllowed(res, ['GET', 'HEAD'])
    return
  }
  sendJson(res, 200, { status: 'ok' }, req.method !== 'HEAD')
}
async function routeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: ServerContext,
): Promise<void> {
  const rawUrl = req.url ?? '/'
  if (!rawUrl.startsWith('/')) {
    sendApiError(res, 'INVALID_REQUEST', 400, 'The request target is invalid.')
    return
  }
  const pathname = requestPathname(rawUrl)
  if (isGatewayPath(pathname)) {
    await handleGatewayRequest(req, res, context.gateway)
  } else if (pathname === '/api/config') {
    handleRuntimeConfig(req, res, context.env)
  } else if (pathname === '/healthz') {
    handleHealth(req, res)
  } else if (pathname === '/api' || pathname.startsWith('/api/')) {
    sendApiError(res, 'NOT_FOUND', 404, 'Unknown API route.')
  } else {
    await handleStatic(req, res, pathname, context.distDir)
  }
}
function displayHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1'
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/**
 * Starts the same-origin frontend server. All dependencies are injectable so
 * tests can exercise the gateway without a real Helm node.
 */
export async function startServer(
  options: StartServerOptions = {},
): Promise<RunningServer> {
  const env = options.env ?? process.env
  const host = options.host ?? loadHost(env)
  const port = options.port ?? loadPort(env)
  const distDir = resolve(options.distDir ?? resolve(process.cwd(), 'dist'))

  // Fail fast on invalid runtime configuration.
  loadRuntimeConfig(env)
  const security = loadServerSecurityConfig(env)

  const gateway: GatewayDependencies = {
    fetch: options.fetch ?? globalThis.fetch,
    allowedHosts: options.allowedHosts ?? security.allowedHosts,
    publicOrigin:
      options.publicOrigin === undefined
        ? security.publicOrigin
        : options.publicOrigin,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.maxRequestBodyBytes === undefined
      ? {}
      : { maxRequestBodyBytes: options.maxRequestBodyBytes }),
    ...(options.maxResponseBodyBytes === undefined
      ? {}
      : { maxResponseBodyBytes: options.maxResponseBodyBytes }),
  }

  const context: ServerContext = { distDir, env, gateway }
  const server = createServer((req, res) => {
    void routeRequest(req, res, context).catch((error: unknown) => {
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
              'The server could not complete the request.',
            )
      sendJson(res, gatewayError.status, errorPayload(gatewayError))
    })
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000
  server.keepAliveTimeout = 5_000

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      rejectListen(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolveListen()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })

  const address = server.address()
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    )
    throw new Error('The server did not bind to a TCP address.')
  }

  let closing: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closing !== null) return closing
    closing = (async () => {
      if (!server.listening) return
      const finished = new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) =>
          error === undefined ? resolveClose() : rejectClose(error),
        )
      })
      server.closeAllConnections()
      await finished
    })()
    return closing
  }

  return {
    url: `http://${displayHost(host)}:${address.port}`,
    host,
    port: address.port,
    close,
  }
}
export function formatStartupMessage(
  url: string,
  version?: string,
  revision?: string,
): string {
  const trimmedVersion = version?.trim()
  const trimmedRevision = revision?.trim()
  const identity = trimmedVersion
    ? `Helm v${trimmedVersion}${trimmedRevision ? ` (${trimmedRevision.slice(0, 7)}…)` : ''}`
    : trimmedRevision
      ? `Helm ${trimmedRevision.slice(0, 7)}…`
      : ''
  return `helm-wallet server listening at ${url}${identity ? ` - ${identity}` : ''}`
}

const entrypoint = process.argv[1]
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entrypoint)).href
) {
  const server = await startServer()
  console.log(
    formatStartupMessage(
      server.url,
      process.env.HELM_VERSION,
      process.env.HELM_COMMIT,
    ),
  )
}
