import { describe, expect, it } from 'vitest'

import { formatStartupMessage } from '../../server/index.ts'

describe('server startup message', () => {
  it('names the image version and the pinned revision', () => {
    expect(
      formatStartupMessage(
        'http://127.0.0.1:8080',
        '0.3.0',
        '05f13abbc6955182d0cea0127dee2a86e77869b2',
      ),
    ).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080 - Helm v0.3.0 (05f13ab…)',
    )
  })

  it('falls back to the revision alone when the image omits a version', () => {
    expect(
      formatStartupMessage(
        'http://127.0.0.1:8080',
        undefined,
        '05f13abbc6955182d0cea0127dee2a86e77869b2',
      ),
    ).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080 - Helm 05f13ab…',
    )
  })

  it('omits build identity when both values are absent', () => {
    expect(formatStartupMessage('http://127.0.0.1:8080')).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080',
    )
    expect(formatStartupMessage('http://127.0.0.1:8080', '  ', '')).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080',
    )
  })
})
