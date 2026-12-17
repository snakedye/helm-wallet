const HEX_REGEX = /^[0-9a-fA-F]+$/
const WIRE_HEX_REGEX = /^[0-9a-f]*$/
export const MAX_U64 = 18446744073709551615n
export class HexError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HexError'
  }
}
export const strip0x = (value: string): string =>
  value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value

export function assertHex(
  value: string,
  sizeBytes?: number,
  label = 'value',
): string {
  if (typeof value !== 'string')
    throw new HexError(`${label} must be a hexadecimal string`)
  const normalized = strip0x(value.trim())
  if (normalized.length === 0) throw new HexError(`${label} must not be empty`)
  if (!HEX_REGEX.test(normalized))
    throw new HexError(`${label} must contain hexadecimal digits`)
  if (sizeBytes !== undefined && normalized.length !== sizeBytes * 2) {
    throw new HexError(
      `${label} must be exactly ${sizeBytes * 2} hexadecimal characters`,
    )
  }
  return normalized.toLowerCase()
}

function assertWire(
  value: string,
  allowEmpty: boolean,
  sizeBytes?: number,
  label = 'value',
): string {
  if (
    typeof value !== 'string' ||
    (!allowEmpty && value.length === 0) ||
    value.length % 2 !== 0 ||
    !WIRE_HEX_REGEX.test(value)
  ) {
    throw new HexError(
      `${label} must use canonical even-length lowercase hexadecimal`,
    )
  }
  if (sizeBytes !== undefined && value.length !== sizeBytes * 2) {
    throw new HexError(
      `${label} must be exactly ${sizeBytes * 2} hexadecimal characters`,
    )
  }
  return value
}

export const assertWireHex = (
  value: string,
  sizeBytes?: number,
  label = 'value',
): string => assertWire(value, false, sizeBytes, label)
export const assertWireBytes = (value: string, label = 'value'): string =>
  assertWire(value, true, undefined, label)

/** Returns a canonical wire hex value, or undefined when it is invalid. */
export function tryWireHex(
  value: unknown,
  sizeBytes?: number,
  label = 'value',
): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    return assertWireHex(value, sizeBytes, label)
  } catch {
    return undefined
  }
}

export function toBytes(
  value: string,
  sizeBytes?: number,
  label = 'value',
): Uint8Array {
  if (typeof value !== 'string')
    throw new HexError(`${label} must be a hexadecimal string`)
  const normalized = strip0x(value.trim())
  if (normalized.length === 0) {
    if (sizeBytes === undefined) return new Uint8Array(0)
    throw new HexError(`${label} must not be empty`)
  }
  if (!HEX_REGEX.test(normalized) || normalized.length % 2 !== 0) {
    throw new HexError(`${label} must be valid even-length hexadecimal`)
  }
  if (sizeBytes !== undefined && normalized.length !== sizeBytes * 2) {
    throw new HexError(
      `${label} must be exactly ${sizeBytes * 2} hexadecimal characters`,
    )
  }
  const output = new Uint8Array(normalized.length / 2)
  for (let index = 0; index < output.length; index += 1) {
    output[index] = Number.parseInt(
      normalized.slice(index * 2, index * 2 + 2),
      16,
    )
  }
  return output
}

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export function u64be(value: bigint): Uint8Array {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw new HexError('u64 value must be an unsigned 64-bit integer')
  }
  const output = new Uint8Array(8)
  let remaining = value
  for (let index = 7; index >= 0; index -= 1) {
    output[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return output
}
