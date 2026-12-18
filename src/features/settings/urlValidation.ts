export type NodeUrlValidation =
  { ok: true; baseUrl: string } | { ok: false; message: string }

const MAX_NODE_URL_LENGTH = 2_048
const fail = (message: string): NodeUrlValidation => ({ ok: false, message })

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

/**
 * Mirrors the gateway's early target checks so the form can explain a problem
 * before a request. The gateway remains authoritative.
 */
export function validateNodeUrl(input: string): NodeUrlValidation {
  const value = input.trim()
  if (value.length === 0) return fail('Enter a node URL.')
  if (value.length > MAX_NODE_URL_LENGTH)
    return fail(`A node URL must not exceed ${MAX_NODE_URL_LENGTH} characters.`)
  if (hasControlCharacter(value))
    return fail('A node URL must not contain control characters.')
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/iu.test(value))
    return fail('A node URL must not contain dot segments.')
  if (/%2f|%5c/iu.test(value))
    return fail('A node URL must not contain encoded path separators.')
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return fail('Use a full URL including http:// or https://.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return fail('Only http:// and https:// node URLs are supported.')
  if (parsed.username !== '' || parsed.password !== '')
    return fail('A node URL must not contain credentials.')
  if (parsed.search !== '')
    return fail('A node URL must not contain a query string.')
  if (parsed.hash !== '') return fail('A node URL must not contain a fragment.')
  if (parsed.hostname === '') return fail('A node URL must include a host.')
  const path = parsed.pathname.replace(/\/+$/u, '')
  return { ok: true, baseUrl: `${parsed.origin}${path}` }
}

export function isInsecureNodeUrl(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).protocol === 'http:'
  } catch {
    return false
  }
}
