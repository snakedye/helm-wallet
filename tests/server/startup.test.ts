import { describe, expect, it } from 'vitest'
import { formatStartupMessage } from '../../server/index.ts'

const URL = 'http://127.0.0.1:8080'
const REV = '05f13abbc6955182d0cea0127dee2a86e77869b2'
const PREFIX = 'helm-wallet server listening at http://127.0.0.1:8080'

describe('server startup message', () => {
  it('names the image version and the pinned revision', () => {
    expect(formatStartupMessage(URL, '0.3.0', REV)).toBe(
      `${PREFIX} - Helm v0.3.0 (05f13ab…)`,
    )
  })
  it('falls back to the revision alone when the image omits a version', () => {
    expect(formatStartupMessage(URL, undefined, REV)).toBe(
      `${PREFIX} - Helm 05f13ab…`,
    )
  })
  it('omits build identity when both values are absent', () => {
    expect(formatStartupMessage(URL)).toBe(PREFIX)
    expect(formatStartupMessage(URL, '  ', '')).toBe(PREFIX)
  })
})
