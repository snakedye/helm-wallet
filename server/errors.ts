import type {
  BROADCAST_PEER_CHECK_FAILED,
  NO_BROADCAST_PEERS,
} from '../shared/helm-broadcast.ts'

export type GatewayErrorCode =
  | typeof NO_BROADCAST_PEERS
  | typeof BROADCAST_PEER_CHECK_FAILED
  | 'MISSING_NODE_URL'
  | 'INVALID_NODE_URL'
  | 'CROSS_ORIGIN_REQUEST'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'INVALID_JSON'
  | 'INVALID_QUERY'
  | 'INVALID_REQUEST'
  | 'REQUEST_TOO_LARGE'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'UPSTREAM_REDIRECT'
  | 'UPSTREAM_TOO_LARGE'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNREACHABLE'
  | 'UPSTREAM_ERROR'
  | 'CONFIG_ERROR'
  | 'INTERNAL_ERROR'

/** Maximum size of any error text exposed to the browser. */
export const MAX_ERROR_TEXT_BYTES = 2 * 1024

export interface GatewayErrorPayload {
  error: {
    code: GatewayErrorCode
    message: string
  }
}

/**
 * A bounded, sanitized failure that can be returned to the browser. Messages
 * are fixed strings and must never contain the node URL or request material.
 */
export class GatewayError extends Error {
  readonly code: GatewayErrorCode
  readonly status: number

  constructor(code: GatewayErrorCode, status: number, message: string) {
    super(message)
    this.name = 'GatewayError'
    this.code = code
    this.status = status
  }
}

/** Startup configuration failures are reported locally, never to a client. */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigurationError'
  }
}

const isInvisibleCharacter = (code: number): boolean =>
  code < 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x061c ||
  code === 0x200b ||
  code === 0x200e ||
  code === 0x200f ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069) ||
  code === 0xfeff

/**
 * Removes control characters, collapses whitespace, and bounds the result so
 * neither log output nor the browser can be flooded with attacker text.
 */
export function sanitizeErrorText(value: string): string {
  const visible = Array.from(value, (character) =>
    isInvisibleCharacter(character.codePointAt(0) ?? 0) ? ' ' : character,
  ).join('')
  const normalized = visible.replace(/\s+/g, ' ').trim()
  if (Buffer.byteLength(normalized, 'utf8') <= MAX_ERROR_TEXT_BYTES) {
    return normalized
  }
  return Buffer.from(normalized, 'utf8')
    .subarray(0, MAX_ERROR_TEXT_BYTES)
    .toString('utf8')
    .replace(/\uFFFD+$/u, '')
    .trim()
}
export function errorPayload(error: GatewayError): GatewayErrorPayload {
  return {
    error: {
      code: error.code,
      message: sanitizeErrorText(error.message),
    },
  }
}
