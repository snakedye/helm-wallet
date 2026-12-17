import { describe, expect, it } from 'vitest'

import {
  HelmHttpError,
  HelmNodeRejectedError,
  HelmNodeUnavailableError,
  HelmRateLimitedError,
  isHelmNodeRejectedError,
  isNodeUnavailable,
  isRateLimited,
} from '../../src/lib/helm/errors'

describe('node error classes', () => {
  it('carries the flat error envelope fields on read errors', () => {
    const error = new HelmHttpError(422, 'node said no', {
      apiCode: 'invalid_transaction',
      details: { output_id: 'ab:1' },
      requestId: 'req-1',
      retryAfterSeconds: 30,
    })

    expect(error.status).toBe(422)
    expect(error.apiCode).toBe('invalid_transaction')
    expect(error.details).toEqual({ output_id: 'ab:1' })
    expect(error.requestId).toBe('req-1')
    expect(error.retryAfterSeconds).toBe(30)
  })

  it('defaults missing envelope fields to null', () => {
    const error = new HelmHttpError(500, 'boom')

    expect(error.apiCode).toBeNull()
    expect(error.details).toBeNull()
    expect(error.requestId).toBeNull()
    expect(error.retryAfterSeconds).toBeNull()
  })

  it('bounds Retry-After hints to the documented window', () => {
    expect(new HelmHttpError(429, 'slow down', { retryAfterSeconds: 0 }).retryAfterSeconds).toBeNull()
    expect(new HelmHttpError(429, 'slow down', { retryAfterSeconds: 3601 }).retryAfterSeconds).toBeNull()
    expect(new HelmHttpError(429, 'slow down', { retryAfterSeconds: 12 }).retryAfterSeconds).toBe(12)
  })

  it('guarantees a retry hint on rate limits', () => {
    expect(new HelmRateLimitedError('slow down', 12).retryAfterSeconds).toBe(12)
    expect(new HelmRateLimitedError('slow down', 0).retryAfterSeconds).toBe(60)
    expect(new HelmRateLimitedError('slow down', 99_999).retryAfterSeconds).toBe(60)
    expect(new HelmRateLimitedError('slow down', 12).status).toBe(429)
  })

  it('classifies transient node unavailability without calling it a rejection', () => {
    const error = new HelmNodeUnavailableError('node is busy', {
      apiCode: 'node_busy',
    })

    expect(error.status).toBe(503)
    expect(error.apiCode).toBe('node_busy')
    expect(isNodeUnavailable(error)).toBe(true)
    expect(isHelmNodeRejectedError(error)).toBe(false)
  })

  it('covers every definitive broadcast rejection', () => {
    for (const [status, apiCode] of [
      [400, 'invalid_request'],
      [409, 'conflict'],
      [422, 'invalid_transaction'],
    ] as const) {
      const error = new HelmNodeRejectedError(status, 'rejected', { apiCode })
      expect(isHelmNodeRejectedError(error)).toBe(true)
      expect(error.status).toBe(status)
      expect(error.apiCode).toBe(apiCode)
    }
  })

  it('detects rate limits without message text', () => {
    expect(isRateLimited(new HelmRateLimitedError('slow', 5))).toBe(true)
    expect(isRateLimited(new HelmHttpError(429, 'slow'))).toBe(false)
  })
})
