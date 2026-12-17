export type HelmErrorCode =
  | 'SCHEMA_INCOMPATIBLE'
  | 'TRANSPORT_ERROR'
  | 'HTTP_ERROR'
  | 'NODE_REJECTED'
  | 'SUBMISSION_UNKNOWN'
  | 'ABORTED'
  | 'INVALID_REQUEST'
export interface HelmErrorOptions {
  cause?: unknown
}

/** Maximum number of characters of upstream text exposed in any client error. */
export const MAX_NODE_ERROR_TEXT = 512

/**
 * Removes control characters, collapses whitespace, and bounds upstream text so
 * node responses cannot flood logs or the UI. The client never includes request
 * bodies, node secrets, or vault material in an error message.
 */
export function sanitizeNodeErrorText(value: unknown): string {
  if (typeof value !== 'string') return ''
  let visible = ''
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    const invisible =
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200b ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    visible += invisible ? ' ' : character
  }
  return visible.replace(/\s+/g, ' ').trim().slice(0, MAX_NODE_ERROR_TEXT)
}

/** Base class for every typed failure produced by the Helm API client. */
export class HelmError extends Error {
  readonly code: HelmErrorCode
  constructor(
    code: HelmErrorCode,
    message: string,
    options?: HelmErrorOptions,
  ) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}
/** The node responded, but its payload did not match the pinned API contract. */
export class HelmIncompatibleResponseError extends HelmError {
  constructor(message: string, options?: HelmErrorOptions) {
    super('SCHEMA_INCOMPATIBLE', message, options)
  }
}
/** The node could not be reached, or the response could not be read. */
export class HelmTransportError extends HelmError {
  constructor(message: string, options?: HelmErrorOptions) {
    super('TRANSPORT_ERROR', message, options)
  }
}
/** Bounds a Retry-After hint to the window the gateway forwards (1–3600s). */
export const normalizeRetryAfterSeconds = (value: unknown): number | null =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 3600
    ? value
    : null

export interface HelmNodeErrorOptions extends HelmErrorOptions {
  apiCode?: string | null
  details?: unknown
  requestId?: string | null
  retryAfterSeconds?: number | null
}

class HelmStatusError extends HelmError {
  readonly status: number
  readonly apiCode: string | null
  readonly details: unknown
  readonly requestId: string | null
  constructor(
    code: HelmErrorCode,
    message: string,
    status: number,
    options: HelmNodeErrorOptions,
  ) {
    super(code, message, options)
    this.status = status
    this.apiCode = options.apiCode ?? null
    this.details = options.details ?? null
    this.requestId = options.requestId ?? null
  }
}
/** A non-2xx response from a read-only node route. */
export class HelmHttpError extends HelmStatusError {
  readonly retryAfterSeconds: number | null
  constructor(
    status: number,
    message: string,
    options: HelmNodeErrorOptions = {},
  ) {
    super('HTTP_ERROR', message, status, options)
    this.retryAfterSeconds = normalizeRetryAfterSeconds(
      options.retryAfterSeconds,
    )
  }
}
/** A definitive transaction-broadcast rejection from the node. */
export class HelmNodeRejectedError extends HelmStatusError {
  constructor(
    status: number,
    message: string,
    options: Omit<HelmNodeErrorOptions, 'retryAfterSeconds'> = {},
  ) {
    super('NODE_REJECTED', sanitizeNodeErrorText(message), status, options)
  }
}
/** A transient 503 (`node_busy`, `node_unavailable`, or similar). */
export class HelmNodeUnavailableError extends HelmHttpError {
  constructor(message: string, options: HelmNodeErrorOptions = {}) {
    super(503, message, options)
  }
}
/** HTTP 429 with a guaranteed Retry-After hint. */
export class HelmRateLimitedError extends HelmHttpError {
  declare readonly retryAfterSeconds: number
  constructor(
    message: string,
    retryAfterSeconds: number,
    options: HelmNodeErrorOptions = {},
  ) {
    super(429, message, {
      ...options,
      retryAfterSeconds: normalizeRetryAfterSeconds(retryAfterSeconds) ?? 60,
    })
  }
}
/**
 * The submission may or may not have reached the node. Callers must persist
 * `submission_unknown` and must never retry the signed payload automatically.
 */
export class HelmSubmissionUnknownError extends HelmError {
  constructor(message: string, options?: HelmErrorOptions) {
    super('SUBMISSION_UNKNOWN', message, options)
  }
}
/** The request was aborted before a read-only response was obtained. */
export class HelmAbortError extends HelmError {
  constructor(message: string, options?: HelmErrorOptions) {
    super('ABORTED', message, options)
  }
}
/** A local request could not be formed; no node request was sent. */
export class HelmRequestError extends HelmError {
  constructor(message: string, options?: HelmErrorOptions) {
    super('INVALID_REQUEST', message, options)
  }
}

export const isHelmNodeRejectedError = (
  e: unknown,
): e is HelmNodeRejectedError => e instanceof HelmNodeRejectedError
export const isHelmSubmissionUnknownError = (
  e: unknown,
): e is HelmSubmissionUnknownError => e instanceof HelmSubmissionUnknownError
export const isHelmIncompatibleResponseError = (
  e: unknown,
): e is HelmIncompatibleResponseError =>
  e instanceof HelmIncompatibleResponseError
export const isHelmHttpError = (e: unknown): e is HelmHttpError =>
  e instanceof HelmHttpError
export const isHelmTransportError = (e: unknown): e is HelmTransportError =>
  e instanceof HelmTransportError
export const isHelmAbortError = (e: unknown): e is HelmAbortError =>
  e instanceof HelmAbortError
export const isHelmRequestError = (e: unknown): e is HelmRequestError =>
  e instanceof HelmRequestError
export const isRateLimited = (e: unknown): e is HelmRateLimitedError =>
  e instanceof HelmRateLimitedError
export const isNodeUnavailable = (e: unknown): e is HelmNodeUnavailableError =>
  e instanceof HelmNodeUnavailableError
