import { describe, expect, it } from 'vitest'

import { formatStartupMessage } from '../../server/index.ts'

describe('server startup message', () => {
  it('names the image version and the pinned revision', () => {
    expect(
      formatStartupMessage(
        'http://127.0.0.1:8080',
        '0.2.3',
        '05a11642ef1e509bcdb920bfae75e18c26c4f15e',
      ),
    ).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080 - Helm v0.2.3 (05a1164…)',
    )
  })

  it('falls back to the revision alone when the image omits a version', () => {
    expect(
      formatStartupMessage(
        'http://127.0.0.1:8080',
        undefined,
        '05a11642ef1e509bcdb920bfae75e18c26c4f15e',
      ),
    ).toBe(
      'helm-wallet server listening at http://127.0.0.1:8080 - Helm 05a1164…',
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
