import { describe, expect, it } from 'vitest'

import {
  isInsecureNodeUrl,
  validateNodeUrl,
} from '../../src/features/settings/urlValidation'

describe('node URL validation', () => {
  it('accepts http, https, base paths, and IPv6', () => {
    for (const [input, baseUrl] of [
      ['http://127.0.0.1:3333', 'http://127.0.0.1:3333'],
      [' https://node.example/helm/ ', 'https://node.example/helm'],
      ['http://[::1]:3333/base', 'http://[::1]:3333/base'],
      ['http://helm-node:3333/', 'http://helm-node:3333'],
    ] as const)
      expect(validateNodeUrl(input)).toEqual({ ok: true, baseUrl })
  })
  it('rejects missing schemes, credentials, queries, and fragments', () => {
    for (const url of [
      'node.example:3333',
      'ftp://node.example',
      'http://user:pass@node.example',
      'http://node.example?x=1',
      'http://node.example#frag',
      '',
    ])
      expect(validateNodeUrl(url).ok).toBe(false)
  })
  it('rejects encoded separators, dot segments, and control characters', () => {
    for (const url of [
      'http://node.example/a%2fb',
      'http://node.example/a%5cb',
      'http://node.example/../admin',
      'http://node.example/%2e%2e/admin',
      'http://node.example/\u0000',
    ])
      expect(validateNodeUrl(url).ok).toBe(false)
  })
  it('rejects overlong URLs with a bounded message', () => {
    const result = validateNodeUrl(`http://node.example/${'a'.repeat(2_100)}`)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('2048')
  })
  it('flags insecure HTTP for the UI warning', () => {
    expect(isInsecureNodeUrl('http://127.0.0.1:3333')).toBe(true)
    expect(isInsecureNodeUrl('https://node.example')).toBe(false)
    expect(isInsecureNodeUrl('not a url')).toBe(false)
  })
})
