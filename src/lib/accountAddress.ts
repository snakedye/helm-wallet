import { tryWireHex } from './helm/hex'
import { exactKeys, isRecord } from './isRecord'
import type { Hex32 } from './helm/types'
export interface AccountAddressRecord {
  id: string
  data: Hex32
  /** BLAKE2s(publicKey || data). */
  address: Hex32
  /** One-based derivation index when generated from the account seed. */
  index?: number
  createdAt: string
}
const keys = ['id', 'data', 'address', 'createdAt']
/** Validate structure only. The vault separately verifies ownership and derivation. */
export function readAccountAddress(
  value: unknown,
  source: 'stored' | 'input',
): AccountAddressRecord | null {
  if (!isRecord(value)) return null
  const { id, createdAt, index } = value
  const data = tryWireHex(value.data, 32)
  const address = tryWireHex(value.address, 32)
  if (
    typeof id !== 'string' ||
    !id ||
    typeof createdAt !== 'string' ||
    !data ||
    !address
  )
    return null
  const indexed =
    source === 'stored' ? Object.hasOwn(value, 'index') : index !== undefined
  if (
    source === 'stored' &&
    !exactKeys(value, indexed ? [...keys, 'index'] : keys)
  )
    return null
  if (!indexed) return { id, data, address, createdAt }
  if (
    typeof index !== 'number' ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > 0xffffffff
  )
    return null
  return { id, data, address, index, createdAt }
}
