import { describe, expect, it } from 'vitest'

import {
  HexError,
  assertHex,
  assertWireHex,
  toBytes,
  toHex,
  u64be,
} from '../../src/lib/helm/hex'

const HASH_UPPER = `0X${'AB'.repeat(32)}`
const HASH_LOWER = 'ab'.repeat(32)

describe('Helm hexadecimal values', () => {
  it('normalizes an optional prefix and uppercase digits to lowercase', () => {
    expect(assertHex(HASH_UPPER, 32, 'address')).toBe(HASH_LOWER)
    expect(assertHex(HASH_LOWER.toUpperCase(), 32)).toBe(HASH_LOWER)
  })

  it('requires canonical lowercase, unprefixed hex on the wire', () => {
    expect(assertWireHex(HASH_LOWER, 32, 'hash')).toBe(HASH_LOWER)
    expect(() => assertWireHex(HASH_LOWER.toUpperCase(), 32, 'hash')).toThrow(HexError)
    expect(() => assertWireHex(`0x${HASH_LOWER}`, 32, 'hash')).toThrow(HexError)
    expect(() => assertWireHex(` ${HASH_LOWER}`, 32, 'hash')).toThrow(HexError)
    expect(() => assertWireHex('')).toThrow(HexError)
    expect(() => assertWireHex('abc')).toThrow(HexError)
  })

  it('rejects empty, malformed, odd-length, and incorrectly sized values', () => {
    for (const value of ['', '0x', '0x0', 'xyz1', '0x0g', HASH_LOWER.slice(2), `${HASH_LOWER}00`]) {
      expect(() => assertHex(value, 32, 'hash')).toThrow(HexError)
    }

    expect(() => toBytes('abc', undefined, 'witness')).toThrow(HexError)
    expect(() => toBytes('', 32, 'hash')).toThrow(HexError)
  })

  it('converts between bytes and normalized hex', () => {
    expect(toBytes('0x00Ff80', undefined, 'bytes')).toEqual(new Uint8Array([0, 255, 128]))
    expect(toHex(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff')
  })

  it('allows an empty byte string for the standard empty witness', () => {
    expect(toBytes('', undefined, 'witness')).toEqual(new Uint8Array())
    expect(toHex(new Uint8Array())).toBe('')
  })
})

describe('big-endian protocol integers', () => {
  it('encodes zero and the maximum u64 as exactly eight bytes', () => {
    expect(u64be(0n)).toEqual(new Uint8Array(8))
    expect(u64be(18446744073709551615n)).toEqual(new Uint8Array(8).fill(255))
    expect(u64be(9007199254740993n)).toEqual(
      new Uint8Array([0, 32, 0, 0, 0, 0, 0, 1]),
    )
  })

  it('rejects u64 values outside the unsigned 64-bit range', () => {
    expect(() => u64be(-1n)).toThrow(HexError)
    expect(() => u64be(18446744073709551616n)).toThrow(HexError)
  })

  it('encodes fixed-width count vectors without a host-width helper', () => {
    expect(u64be(1n)).toEqual(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]))
    expect(toHex(u64be(256n))).toBe('0000000000000100')
  })
})
