/**
 * Negotiation helpers for the production static handler. Kept pure and separate
 * from `server/index.ts` so the header contract is unit-testable.
 */

export type CompressionEncoding = 'br' | 'gzip'

const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/u

/** Only hashed Vite files under `/assets/` may be cached forever. */
export function isImmutableAsset(pathname: string): boolean {
  return pathname.startsWith('/assets/') && HASHED_ASSET.test(pathname)
}

/** Picks the best advertised encoding, preferring Brotli unless rejected. */
export function selectEncoding(
  acceptEncoding: string | undefined,
): CompressionEncoding | null {
  if (acceptEncoding === undefined) return null
  const accepted = new Set<string>()
  const rejected = new Set<string>()
  for (const part of acceptEncoding.toLowerCase().split(',')) {
    const trimmed = part.trim()
    const token = trimmed.split(';')[0]?.trim() ?? ''
    if (token === '') continue
    accepted.add(token)
    if (/;\s*q=0(?:\.0+)?\s*$/u.test(trimmed)) rejected.add(token)
  }
  if (accepted.has('br') && !rejected.has('br')) return 'br'
  if (accepted.has('gzip') && !rejected.has('gzip')) return 'gzip'
  return null
}
export function cacheControlFor(pathname: string): string {
  return isImmutableAsset(pathname)
    ? 'public, max-age=31536000, immutable'
    : 'no-cache'
}
export function precompressedName(
  filePath: string,
  encoding: CompressionEncoding,
): string {
  return `${filePath}${encoding === 'br' ? '.br' : '.gz'}`
}
