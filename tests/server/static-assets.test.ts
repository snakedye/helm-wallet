import { describe, expect, it } from 'vitest'
import {
  cacheControlFor,
  isImmutableAsset,
  precompressedName,
  selectEncoding,
} from '../../server/static-assets'

describe('static asset negotiation', () => {
  it.each([
    '/assets/index-B5BhPH-9.js',
    '/assets/jsQR-BRlzZw5R.js',
    '/assets/index-CL0t65G8.css',
  ])('treats hashed %s as immutable', (path) => {
    expect(isImmutableAsset(path)).toBe(true)
    expect(cacheControlFor(path)).toBe('public, max-age=31536000, immutable')
  })
  it.each(['/', '/index.html', '/favicon.svg', '/assets/plain.js'])(
    'does not treat unhashed %s as immutable',
    (path) => {
      expect(isImmutableAsset(path)).toBe(false)
      expect(cacheControlFor(path)).toBe('no-cache')
    },
  )
  it.each([
    ['gzip, deflate, br', 'br'],
    ['gzip', 'gzip'],
    ['br;q=0, gzip', 'gzip'],
    ['identity', null],
    [undefined, null],
  ] as const)('selects encoding for %s', (header, expected) => {
    expect(selectEncoding(header)).toBe(expected)
  })
  it('builds the precompressed sibling name', () => {
    expect(precompressedName('/dist/assets/index-abc12345.js', 'br')).toBe(
      '/dist/assets/index-abc12345.js.br',
    )
    expect(precompressedName('/dist/assets/index-abc12345.js', 'gzip')).toBe(
      '/dist/assets/index-abc12345.js.gz',
    )
  })
})
