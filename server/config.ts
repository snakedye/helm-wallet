import { ConfigurationError } from './errors.ts'

export const DEFAULT_PORT = 8080
export const DEFAULT_HOST = '127.0.0.1'
export const MAX_NODE_URL_LENGTH = 2_048
export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1'] as const

export interface ServerSecurityConfig {
  allowedHosts: readonly string[]
  publicOrigin: string | null
}

function normalizeHostname(value: string): string {
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed
}

function normalizeAllowedHostEntry(value: string): string {
  const trimmed = value.trim().toLowerCase()
  const bracketed = trimmed.match(/^\[([^\]]+)\](?::\d+)?$/u)
  if (bracketed) {
    if (trimmed.includes(']:')) {
      throw new ConfigurationError(
        'HELM_ALLOWED_HOSTS entries must not include ports.',
      )
    }
    return normalizeHostname(bracketed[1] ?? '')
  }
  if ((trimmed.match(/:/gu) ?? []).length === 1) {
    throw new ConfigurationError(
      'HELM_ALLOWED_HOSTS entries must not include ports.',
    )
  }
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
    throw new ConfigurationError('HELM_ALLOWED_HOSTS must contain at least one host.')
  }

  const rawOrigin = env.HELM_PUBLIC_ORIGIN?.trim() ?? ''
  if (rawOrigin.length === 0) {
    return { allowedHosts, publicOrigin: null }
  }

  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch {
    throw new ConfigurationError('HELM_PUBLIC_ORIGIN must be a valid origin.')
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new ConfigurationError('HELM_PUBLIC_ORIGIN must contain only scheme, host, and port.')
  }

  const originHost = normalizeHostname(parsed.hostname)
  if (!explicitHosts) {
    if (!allowedHosts.includes(originHost)) {
      allowedHosts.push(originHost)
    }
  } else if (!allowedHosts.includes(originHost)) {
    throw new ConfigurationError(
      'HELM_PUBLIC_ORIGIN host must appear in HELM_ALLOWED_HOSTS.',
    )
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

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

/**
 * Extracts the raw path portion before URL parsing can resolve `.` or `..`
 * segments. This keeps traversal attempts visible to validation.
 */
function rawPath(value: string): string {
  const schemeIndex = value.indexOf('://')
  if (schemeIndex === -1) {
    return ''
  }
  const rest = value.slice(schemeIndex + 3)
  const slashIndex = rest.indexOf('/')
  if (slashIndex === -1) {
    return ''
  }
  const afterAuthority = rest.slice(slashIndex)
  const queryIndex = afterAuthority.indexOf('?')
  const fragmentIndex = afterAuthority.indexOf('#')
  let end = afterAuthority.length
  if (queryIndex !== -1) {
    end = Math.min(end, queryIndex)
  }
  if (fragmentIndex !== -1) {
    end = Math.min(end, fragmentIndex)
  }
  return afterAuthority.slice(0, end)
}

function assertSafeRawPath(value: string): void {
  const path = rawPath(value)
  if (path === '') {
    return
  }

  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..') {
      throw new ConfigurationError('The Helm node URL contains a dot segment.')
    }
    if (segment === '') {
      continue
    }

    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      throw new ConfigurationError('The Helm node URL contains invalid escaping.')
    }

    if (decoded === '.' || decoded === '..') {
      throw new ConfigurationError('The Helm node URL contains a dot segment.')
    }
    if (decoded.includes('/') || decoded.includes('\\')) {
      throw new ConfigurationError('The Helm node URL contains an encoded path separator.')
    }
    if (hasControlCharacters(decoded)) {
      throw new ConfigurationError('The Helm node URL contains control characters.')
    }
  }
}

/**
 * Validates and normalizes a Helm node base URL. Trailing slashes are removed
 * so fixed routes can be appended without resolving away a path prefix.
 */
export function normalizeNodeBaseUrl(value: string): string {
  if (typeof value !== 'string') {
    throw new ConfigurationError('The Helm node URL must be a string.')
  }

  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new ConfigurationError('The Helm node URL is required.')
  }
  if (trimmed.length > MAX_NODE_URL_LENGTH) {
    throw new ConfigurationError('The Helm node URL is too long.')
  }
  if (hasControlCharacters(trimmed)) {
    throw new ConfigurationError('The Helm node URL contains control characters.')
  }
  if (!/^https?:\/\//iu.test(trimmed)) {
    throw new ConfigurationError('The Helm node URL must use http or https.')
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new ConfigurationError('The Helm node URL must not contain a query or fragment.')
  }
  if (trimmed.includes('\\')) {
    throw new ConfigurationError('The Helm node URL contains a backslash.')
  }

  assertSafeRawPath(trimmed)

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ConfigurationError('The Helm node URL is invalid.')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigurationError('The Helm node URL must use http or https.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConfigurationError('The Helm node URL must not contain credentials.')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new ConfigurationError('The Helm node URL must not contain a query or fragment.')
  }

  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/u, '')
  return `${parsed.origin}${path}`
}

export function loadRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeConfig {
  const nodeUrl = env.HELM_DEDICATED_NODE_URL?.trim() ?? ''
  if (nodeUrl.length === 0) {
    return { dedicatedNode: null }
  }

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
  if (raw === '') {
    return DEFAULT_PORT
  }
  if (!/^\d+$/u.test(raw)) {
    throw new ConfigurationError('PORT must be an integer between 0 and 65535.')
  }

  const port = Number(raw)
  if (!Number.isSafeInteger(port) || port > 65_535) {
    throw new ConfigurationError('PORT must be an integer between 0 and 65535.')
  }
  return port
}
