import {
  HelmAbortError,
  HelmHttpError,
  HelmIncompatibleResponseError,
  HelmNodeRejectedError,
  HelmNodeUnavailableError,
  HelmRateLimitedError,
  HelmRequestError,
  HelmSubmissionUnknownError,
  HelmTransportError,
  normalizeRetryAfterSeconds,
  sanitizeNodeErrorText,
} from './errors'
import { isValidUtxoCursor } from '../../../shared/helm-cursor'
import { assertWireHex } from './hex'
import {
  MAX_U64,
  parseJson,
  parseMempoolEntries,
  parseUtxoPage,
  stringifyTransaction,
} from './json'
import {
  parseFeeEstimate,
  parseNodeErrorEnvelope,
  parseNodeInfo,
  parseRevisedNodeInfo,
  parseTransactionHashBytes,
  parseTransactionSettlement,
  parseTransactionStatus,
} from './schemas'
import type {
  NodeErrorEnvelope,
  NodeInfo,
  RevisedNodeInfo,
} from './schemas'
import type {
  BroadcastOutcome,
  FeeEstimate,
  Hex32,
  MempoolEntry,
  Transaction,
  TransactionSettlement,
  TransactionStatus,
  UtxoPage,
} from './types'

export interface HelmRequestOptions {
  signal?: AbortSignal
  /** Overrides the construction-time node URL for this request only. */
  nodeUrl?: string
}

export interface HelmClientOptions {
  nodeUrl: string
  fetch?: typeof fetch
}

export interface AddressUtxosQuery {
  /** Integer 1–1000, validated before the request is built. */
  limit?: number
  /** Opaque cursor returned by the previous page. */
  cursor?: string
}

const INFO_PATH = '/api/helm/info'
const TRANSACTIONS_PATH = '/api/helm/transactions'
const MEMPOOL_PATH = '/api/helm/mempool'
const FEES_PATH = '/api/helm/fees'

function addressUtxosPath(address: Hex32): string {
  return `/api/helm/addresses/${address}/utxos`
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

function normalizeNodeUrl(value: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HelmRequestError('A Helm node URL is required')
  }
  const normalized = value.trim()
  if (normalized.length > 2_048) {
    throw new HelmRequestError('A Helm node URL must not exceed 2048 characters')
  }
  if (containsControlCharacter(normalized)) {
    throw new HelmRequestError('A Helm node URL must not contain control characters')
  }
  return normalized
}

function normalizeWireHash(value: string, label: string): Hex32 {
  try {
    return assertWireHex(value, 32, label)
  } catch (error) {
    throw new HelmRequestError(
      `${label} must be exactly 64 lowercase hexadecimal characters`,
      { cause: error },
    )
  }
}

function utxoQueryString(query: AddressUtxosQuery): string {
  const parts: string[] = []
  if (query.limit !== undefined) {
    if (
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 1000
    ) {
      throw new HelmRequestError(
        'The UTXO page limit must be an integer between 1 and 1000',
      )
    }
    parts.push(`limit=${query.limit}`)
  }
  if (query.cursor !== undefined) {
    if (typeof query.cursor !== 'string' || !isValidUtxoCursor(query.cursor)) {
      throw new HelmRequestError('The UTXO cursor is invalid')
    }
    parts.push(`cursor=${query.cursor}`)
  }
  return parts.length === 0 ? '' : `?${parts.join('&')}`
}

function detailsField(details: unknown, key: string): string | null {
  if (
    typeof details !== 'object' ||
    details === null ||
    !Object.hasOwn(details, key)
  ) {
    return null
  }
  const value = (details as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

function broadcastRejection(
  status: number,
  message: string,
  detail: NodeErrorDetail,
): HelmNodeRejectedError {
  return new HelmNodeRejectedError(status, message, {
    apiCode: detail.envelope?.code ?? null,
    details: detail.envelope?.details ?? null,
    requestId: detail.envelope?.requestId ?? null,
  })
}

function incompatibleResponse(
  label: string,
  error: unknown,
): HelmIncompatibleResponseError {
  if (error instanceof HelmIncompatibleResponseError) {
    return error
  }
  const detail = error instanceof Error ? sanitizeNodeErrorText(error.message) : ''
  return new HelmIncompatibleResponseError(
    detail ? `${label} response is incompatible: ${detail}` : `${label} response is incompatible`,
    { cause: error },
  )
}

function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) {
    return true
  }
  if (typeof error !== 'object' || error === null) {
    return false
  }
  return (error as { name?: unknown }).name === 'AbortError'
}

function extractNodeErrorText(text: string): string {
  let parsed: unknown
  try {
    parsed = parseJson(text)
  } catch {
    return sanitizeNodeErrorText(text)
  }

  if (!isRecord(parsed)) {
    return typeof parsed === 'string' ? sanitizeNodeErrorText(parsed) : ''
  }

  if (isRecord(parsed.error)) {
    if (typeof parsed.error.message === 'string') {
      return sanitizeNodeErrorText(parsed.error.message)
    }
    if (typeof parsed.error.code === 'string') {
      return sanitizeNodeErrorText(parsed.error.code)
    }
  }
  if (typeof parsed.error === 'string') {
    return sanitizeNodeErrorText(parsed.error)
  }
  if (typeof parsed.message === 'string') {
    return sanitizeNodeErrorText(parsed.message)
  }
  return ''
}

async function readText(
  response: Response,
  signal?: AbortSignal,
): Promise<string> {
  try {
    return await response.text()
  } catch (error) {
    if (isAbortFailure(error, signal)) {
      throw new HelmAbortError('The Helm node request was aborted', { cause: error })
    }
    throw new HelmTransportError('The Helm node response could not be read', {
      cause: error,
    })
  }
}

interface NodeErrorDetail {
  envelope: NodeErrorEnvelope | null
  text: string
}

async function readNodeError(response: Response): Promise<NodeErrorDetail> {
  let raw: string
  try {
    raw = await response.text()
  } catch {
    return { envelope: null, text: '' }
  }
  return nodeErrorFromText(raw)
}

function nodeErrorFromText(raw: string): NodeErrorDetail {
  try {
    const envelope = parseNodeErrorEnvelope(raw)
    return { envelope, text: envelope.message }
  } catch {
    return { envelope: null, text: extractNodeErrorText(raw) }
  }
}

function errorFromDetail(
  status: number,
  detail: NodeErrorDetail,
  retryAfterSeconds: number | null,
): HelmHttpError {
  const message = `Helm node returned HTTP ${status}${
    detail.text ? `: ${detail.text}` : ''
  }`
  const options = {
    apiCode: detail.envelope?.code ?? null,
    details: detail.envelope?.details ?? null,
    requestId: detail.envelope?.requestId ?? null,
    retryAfterSeconds,
  }
  if (status === 429) {
    return new HelmRateLimitedError(message, retryAfterSeconds ?? 60, options)
  }
  if (
    status === 503 &&
    options.apiCode !== 'node_requires_reindex'
  ) {
    return new HelmNodeUnavailableError(message, options)
  }
  return new HelmHttpError(status, message, options)
}

function retryAfterFrom(response: Response): number | null {
  const value = response.headers.get('retry-after')
  if (value === null || !/^[0-9]+$/u.test(value.trim())) {
    return null
  }
  return normalizeRetryAfterSeconds(Number(value.trim()))
}

async function httpError(response: Response): Promise<HelmHttpError> {
  return errorFromDetail(
    response.status,
    await readNodeError(response),
    retryAfterFrom(response),
  )
}

async function decodeResponse<T>(
  response: Response,
  decoder: (text: string) => T,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  const text = await readText(response, signal)
  try {
    return decoder(text)
  } catch (error) {
    throw incompatibleResponse(label, error)
  }
}

export class HelmClient {
  private readonly nodeUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(options: HelmClientOptions) {
    this.nodeUrl = normalizeNodeUrl(options.nodeUrl)
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
  }

  private async request(
    path: string,
    method: 'GET' | 'POST',
    options: HelmRequestOptions,
    body?: string,
  ): Promise<Response> {
    const nodeUrl = normalizeNodeUrl(options.nodeUrl ?? this.nodeUrl)
    const headers: Record<string, string> = {
      'X-Helm-Node-URL': nodeUrl,
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }

    const init: RequestInit = {
      method,
      headers,
      credentials: 'omit',
      redirect: 'error',
    }
    if (body !== undefined) {
      init.body = body
    }
    if (options.signal !== undefined) {
      init.signal = options.signal
    }

    try {
      return await this.fetchImpl(path, init)
    } catch (error) {
      if (isAbortFailure(error, options.signal)) {
        throw new HelmAbortError('The Helm node request was aborted', { cause: error })
      }
      throw new HelmTransportError('The Helm node could not be reached', {
        cause: error,
      })
    }
  }

  /**
   * Reads revised `/info`, which carries the node's reported profile, network
   * identity, work, supply, sync state, and tip. Only the exact revised shape
   * is accepted; legacy and structured non-2xx responses fail typed.
   */
  async getNodeInfo(options: HelmRequestOptions = {}): Promise<RevisedNodeInfo> {
    const response = await this.request(INFO_PATH, 'GET', options)
    if (!response.ok) {
      throw await httpError(response)
    }
    return decodeResponse(
      response,
      parseRevisedNodeInfo,
      'NodeInfo',
      options.signal,
    )
  }

  /**
   * Temporary compatibility method for unmigrated consumers. New network
   * binding code uses getNodeInfo; AW-013 removes this legacy path. A
   * quarantined legacy node answers `503` with the old structured body, so
   * that case still resolves to a legacy `NodeInfo` here.
   */
  async getInfo(options: HelmRequestOptions = {}): Promise<NodeInfo> {
    const response = await this.request(INFO_PATH, 'GET', options)
    if (response.ok) {
      return decodeResponse(response, parseNodeInfo, 'NodeInfo', options.signal)
    }

    if (response.status === 503) {
      const text = await readText(response, options.signal)
      let info: NodeInfo | undefined
      try {
        info = parseNodeInfo(text)
      } catch {
        info = undefined
      }
      if (info !== undefined && info.status === 'quarantined') {
        return info
      }
      throw errorFromDetail(
        response.status,
        await nodeErrorFromText(text),
        retryAfterFrom(response),
      )
    }
    throw await httpError(response)
  }

  async getAddressUtxos(
    address: Hex32,
    query: AddressUtxosQuery = {},
    options: HelmRequestOptions = {},
  ): Promise<UtxoPage> {
    const normalizedAddress = normalizeWireHash(address, 'address')
    const search = utxoQueryString(query)
    const response = await this.request(
      `${addressUtxosPath(normalizedAddress)}${search}`,
      'GET',
      options,
    )
    if (!response.ok) {
      throw await httpError(response)
    }
    return decodeResponse(
      response,
      parseUtxoPage,
      'UTXO page',
      options.signal,
    )
  }

  async getTransactionStatus(
    hash: Hex32,
    options: HelmRequestOptions = {},
  ): Promise<TransactionStatus> {
    const normalizedHash = normalizeWireHash(hash, 'transaction hash')
    const response = await this.request(
      `${TRANSACTIONS_PATH}/${normalizedHash}/status`,
      'GET',
      options,
    )
    if (!response.ok) {
      throw await httpError(response)
    }
    return decodeResponse(
      response,
      parseTransactionStatus,
      'transaction status',
      options.signal,
    )
  }

  async getTransactionSettlement(
    hash: Hex32,
    options: HelmRequestOptions = {},
  ): Promise<TransactionSettlement> {
    const normalizedHash = normalizeWireHash(hash, 'transaction hash')
    const response = await this.request(
      `${TRANSACTIONS_PATH}/${normalizedHash}/settlement`,
      'GET',
      options,
    )
    if (!response.ok) {
      throw await httpError(response)
    }
    const settlement = await decodeResponse(
      response,
      parseTransactionSettlement,
      'transaction settlement',
      options.signal,
    )
    if (settlement.tx_hash !== normalizedHash) {
      throw new HelmIncompatibleResponseError(
        'transaction settlement response does not match the requested transaction hash',
      )
    }
    return settlement
  }

  async getFeeEstimate(
    txVsize?: bigint,
    options: HelmRequestOptions = {},
  ): Promise<FeeEstimate> {
    let path = FEES_PATH
    if (txVsize !== undefined) {
      if (typeof txVsize !== 'bigint' || txVsize < 0n || txVsize > MAX_U64) {
        throw new HelmRequestError(
          'The transaction virtual size must be an unsigned 64-bit integer',
        )
      }
      path = `${FEES_PATH}?tx_vsize=${txVsize.toString()}`
    }
    const response = await this.request(path, 'GET', options)
    if (!response.ok) {
      throw await httpError(response)
    }
    return decodeResponse(
      response,
      parseFeeEstimate,
      'fee estimate',
      options.signal,
    )
  }

  /**
   * Submits exactly one signed transaction and classifies the pinned node's
   * broadcast responses. Only a matching 201 or a matching pending duplicate
   * is success. Conflict, invalid, bad request, and reindex are definitive
   * rejections; every other failure is ambiguous and must be persisted as
   * submission_unknown.
   */
  async broadcastTransaction(
    transaction: Transaction,
    expectedHash: Hex32,
    options: HelmRequestOptions = {},
  ): Promise<BroadcastOutcome> {
    const localHash = normalizeWireHash(expectedHash, 'expected transaction hash')
    let body: string
    try {
      body = stringifyTransaction(transaction)
    } catch (error) {
      throw new HelmRequestError('The transaction could not be encoded for submission', {
        cause: error,
      })
    }

    if (options.signal?.aborted === true) {
      throw new HelmAbortError('The Helm node request was aborted')
    }

    let response: Response
    try {
      response = await this.request(
        TRANSACTIONS_PATH,
        'POST',
        options,
        body,
      )
    } catch (error) {
      if (error instanceof HelmRequestError) {
        throw error
      }
      throw new HelmSubmissionUnknownError(
        'The transaction submission outcome is unknown because no definitive response was received',
        { cause: error },
      )
    }

    if (response.status === 201) {
      let text: string
      try {
        text = await response.text()
      } catch (error) {
        throw new HelmSubmissionUnknownError(
          'The transaction submission outcome is unknown because the success response could not be read',
          { cause: error },
        )
      }

      let returnedHash: Hex32
      try {
        returnedHash = parseTransactionHashBytes(text)
      } catch (error) {
        throw new HelmSubmissionUnknownError(
          'The transaction submission outcome is unknown because the success response was malformed',
          { cause: error },
        )
      }

      if (returnedHash !== localHash) {
        throw new HelmSubmissionUnknownError(
          'The transaction submission outcome is unknown because the node returned a different hash',
        )
      }
      return { hash: returnedHash, duplicate: false }
    }

    const detail = await readNodeError(response)
    const code = detail.envelope?.code ?? null
    const status = response.status

    if (status === 409 && code === 'duplicate_transaction') {
      const returnedHash = detailsField(detail.envelope?.details ?? null, 'tx_hash')
      if (returnedHash === localHash) {
        return { hash: localHash, duplicate: true }
      }
      throw new HelmSubmissionUnknownError(
        'The transaction submission outcome is unknown because the duplicate response did not identify the expected transaction',
      )
    }

    if (status === 409 && code === 'conflict') {
      const spentBy = detailsField(detail.envelope?.details ?? null, 'spent_by')
      throw broadcastRejection(
        409,
        `The node rejected this transaction because it conflicts with ${
          spentBy ?? 'another pending transaction'
        }. Review Sent payments before retrying.`,
        detail,
      )
    }

    if (status === 422 && code === 'invalid_transaction') {
      throw broadcastRejection(
        422,
        `The node rejected this transaction as invalid. An input may already be spent. Refresh the balance and review the payment again.${
          detail.text ? ` (${detail.text})` : ''
        }`,
        detail,
      )
    }

    if (
      status === 400 &&
      (code === 'invalid_request' || code === 'invalid_path')
    ) {
      throw broadcastRejection(
        400,
        `The node rejected the request as invalid.${
          detail.text ? ` (${detail.text})` : ''
        }`,
        detail,
      )
    }

    if (status === 503 && code === 'node_requires_reindex') {
      throw broadcastRejection(
        503,
        'The node requires a reindex. The payment was not sent.',
        detail,
      )
    }

    throw new HelmSubmissionUnknownError(
      `The transaction submission outcome is unknown because the node returned HTTP ${status}`,
    )
  }

  /**
   * Lists transactions waiting in the node mempool. Entries are unordered and
   * include the transaction payload plus the fee it pays.
   */
  async getMempool(options: HelmRequestOptions = {}): Promise<MempoolEntry[]> {
    const response = await this.request(MEMPOOL_PATH, 'GET', options)
    if (!response.ok) {
      throw await httpError(response)
    }
    return decodeResponse(
      response,
      parseMempoolEntries,
      'mempool',
      options.signal,
    )
  }
}
