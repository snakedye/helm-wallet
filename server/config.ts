import { ConfigurationError } from './errors.ts'

export const DEFAULT_PORT = 8080
export const DEFAULT_HOST = '127.0.0.1'
export const MAX_NODE_URL_LENGTH = 2_048
export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1'] as const

export interface ServerSecurityConfig {
  allowedHosts: readonly string[]
  publicOrigin: string | null
}

const HOST_PORT_ERROR = 'HELM_ALLOWED_HOSTS entries must not include ports.'
const NODE_DOT_ERROR = 'The Helm node URL contains a dot segment.'
const NODE_CONTROL_ERROR = 'The Helm node URL contains control characters.'
const NODE_QUERY_ERROR =
  'The Helm node URL must not contain a query or fragment.'
const NODE_SCHEME_ERROR = 'The Helm node URL must use http or https.'
const PORT_ERROR = 'PORT must be an integer between 0 and 65535.'
function failConfig(message: string): never {
  throw new ConfigurationError(message)
}
function normalizeHostname(value: string): string {
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed
}
function normalizeAllowedHostEntry(value: string): string {
  const trimmed = value.trim().toLowerCase()
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/u.exec(trimmed)
  if (bracketed) {
    if (trimmed.includes(']:')) failConfig(HOST_PORT_ERROR)
    return normalizeHostname(bracketed[1] ?? '')
  }
  if ((trimmed.match(/:/gu) ?? []).length === 1) failConfig(HOST_PORT_ERROR)
  return normalizeHostname(trimmed)
}
export function loadServerSecurityConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServerSecurityConfig {
  const rawHosts = env.HELM_ALLOWED_HOSTS?.trim() ?? ''
  const explicitHosts = rawHosts.length > 0
  const allowedHosts = explicitHosts
    ? rawHosts
        .split(',')
        .map(normalizeAllowedHostEntry)
        .filter((host) => host.length > 0)
    : [...DEFAULT_ALLOWED_HOSTS]
  if (allowedHosts.length === 0) {
    failConfig('HELM_ALLOWED_HOSTS must contain at least one host.')
  }

  const rawOrigin = env.HELM_PUBLIC_ORIGIN?.trim() ?? ''
  if (rawOrigin.length === 0) return { allowedHosts, publicOrigin: null }

  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch {
    failConfig('HELM_PUBLIC_ORIGIN must be a valid origin.')
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    failConfig('HELM_PUBLIC_ORIGIN must contain only scheme, host, and port.')
  }

  const originHost = normalizeHostname(parsed.hostname)
  if (!explicitHosts) {
    if (!allowedHosts.includes(originHost)) allowedHosts.push(originHost)
  } else if (!allowedHosts.includes(originHost)) {
    failConfig('HELM_PUBLIC_ORIGIN host must appear in HELM_ALLOWED_HOSTS.')
  }
  return { allowedHosts, publicOrigin: parsed.origin }
}

export interface DedicatedNodeConfig {
  name: 'Dedicated Node'
  baseUrl: string
  networkLabel: string
}

export interface RuntimeConfig {
  dedicatedNode: DedicatedNodeConfig | null
}

const hasControlCharacters = (value: string): boolean =>
  Array.from(value, (character) => character.charCodeAt(0)).some(
    (code) => code < 0x20 || (code >= 0x7f && code <= 0x9f),
  )

/** Raw path before URL parsing resolves dot segments, keeping traversal visible. */
function rawPath(value: string): string {
  const schemeIndex = value.indexOf('://')
  if (schemeIndex === -1) return ''
  const slashIndex = value.indexOf('/', schemeIndex + 3)
  if (slashIndex === -1) return ''
  return value.slice(slashIndex).split(/[?#]/, 1)[0]!
}
function assertSafeRawPath(value: string): void {
  for (const segment of rawPath(value).split('/')) {
    if (segment === '.' || segment === '..') failConfig(NODE_DOT_ERROR)
    if (segment === '') continue
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      failConfig('The Helm node URL contains invalid escaping.')
    }
    if (decoded === '.' || decoded === '..') failConfig(NODE_DOT_ERROR)
    if (decoded.includes('/') || decoded.includes('\\')) {
      failConfig('The Helm node URL contains an encoded path separator.')
    }
    if (hasControlCharacters(decoded)) failConfig(NODE_CONTROL_ERROR)
  }
}

/** Validates and normalizes a Helm node URL, trimming trailing path slashes. */
export function normalizeNodeBaseUrl(value: string): string {
  if (typeof value !== 'string') {
    failConfig('The Helm node URL must be a string.')
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) failConfig('The Helm node URL is required.')
  if (trimmed.length > MAX_NODE_URL_LENGTH) {
    failConfig('The Helm node URL is too long.')
  }
  if (hasControlCharacters(trimmed)) failConfig(NODE_CONTROL_ERROR)
  if (!/^https?:\/\//iu.test(trimmed)) failConfig(NODE_SCHEME_ERROR)
  if (trimmed.includes('?') || trimmed.includes('#'))
    failConfig(NODE_QUERY_ERROR)
  if (trimmed.includes('\\'))
    failConfig('The Helm node URL contains a backslash.')
  assertSafeRawPath(trimmed)

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    failConfig('The Helm node URL is invalid.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    failConfig(NODE_SCHEME_ERROR)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    failConfig('The Helm node URL must not contain credentials.')
  }
  if (parsed.search !== '' || parsed.hash !== '') failConfig(NODE_QUERY_ERROR)
  const path =
    parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/u, '')
  return `${parsed.origin}${path}`
}
export function loadRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeConfig {
  const nodeUrl = env.HELM_DEDICATED_NODE_URL?.trim() ?? ''
  if (nodeUrl.length === 0) return { dedicatedNode: null }
  return {
    dedicatedNode: {
      name: 'Dedicated Node',
      baseUrl: normalizeNodeBaseUrl(nodeUrl),
      networkLabel: env.HELM_GOSSIP_NAMESPACE?.trim() || 'Helm 0.3',
    },
  }
}
export function loadHost(env: NodeJS.ProcessEnv = process.env): string {
  const host = env.HOST?.trim() ?? ''
  return host.length === 0 ? DEFAULT_HOST : host
}
export function loadPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT?.trim() ?? ''
  if (raw === '') return DEFAULT_PORT
  if (!/^\d+$/u.test(raw)) failConfig(PORT_ERROR)
  const port = Number(raw)
  if (!Number.isSafeInteger(port) || port > 65_535) failConfig(PORT_ERROR)
  return port
}
