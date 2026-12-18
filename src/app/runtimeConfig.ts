import { CodedError } from '../lib/CodedError'
import { isRecord } from '../lib/isRecord'
export interface DedicatedNodeConfig {
  name: string
  baseUrl: string
  networkLabel: string
}
export interface RuntimeConfig {
  dedicatedNode: DedicatedNodeConfig | null
}
export type RuntimeConfigErrorCode = 'CONFIG_REQUEST_FAILED' | 'CONFIG_INVALID'
export class RuntimeConfigError extends CodedError<RuntimeConfigErrorCode> {
  override name = 'RuntimeConfigError'
}
const invalid = (message: string, cause?: unknown) =>
  new RuntimeConfigError(
    message,
    'CONFIG_INVALID',
    cause === undefined ? undefined : { cause },
  )
const failed = (message: string, cause?: unknown) =>
  new RuntimeConfigError(
    message,
    'CONFIG_REQUEST_FAILED',
    cause === undefined ? undefined : { cause },
  )
function requiredString(value: Record<string, unknown>, field: string): string {
  const candidate = value[field]
  if (typeof candidate !== 'string')
    throw invalid(`Runtime configuration field ${field} must be a string.`)
  const trimmed = candidate.trim()
  if (trimmed.length === 0)
    throw invalid(`Runtime configuration field ${field} must not be empty.`)
  if (trimmed.length > 2_048)
    throw invalid(`Runtime configuration field ${field} is too long.`)
  return trimmed
}
export function parseRuntimeConfig(value: unknown): RuntimeConfig {
  if (!isRecord(value))
    throw invalid('The runtime configuration response is not an object.')
  const dedicated = value.dedicatedNode
  if (dedicated === null) return { dedicatedNode: null }
  if (!isRecord(dedicated))
    throw invalid('The dedicated node configuration is invalid.')
  return {
    dedicatedNode: {
      name: requiredString(dedicated, 'name'),
      baseUrl: requiredString(dedicated, 'baseUrl').replace(/\/+$/u, ''),
      networkLabel: requiredString(dedicated, 'networkLabel'),
    },
  }
}
export interface LoadRuntimeConfigOptions {
  fetch?: typeof fetch
  signal?: AbortSignal
}
function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'AbortError')
  )
}
export async function loadRuntimeConfig(
  options: LoadRuntimeConfigOptions = {},
): Promise<RuntimeConfig> {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
  let response: Response
  try {
    response = await fetchImpl('/api/config', {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: options.signal,
    })
  } catch (error) {
    throw failed(
      isAbortFailure(error, options.signal)
        ? 'The runtime configuration request was cancelled.'
        : 'The runtime configuration could not be loaded.',
      error,
    )
  }
  if (!response.ok)
    throw failed(
      `The runtime configuration request failed with HTTP ${response.status}.`,
    )
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    throw invalid(
      'The runtime configuration response was not valid JSON.',
      error,
    )
  }
  return parseRuntimeConfig(body)
}
export function runtimeConfigErrorMessage(error: unknown): string {
  return error instanceof RuntimeConfigError
    ? error.message
    : 'The runtime configuration could not be loaded.'
}
