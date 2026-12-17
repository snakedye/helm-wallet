import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import jsQR from 'jsqr'
import { describe, expect, it } from 'vitest'

import { createAddressQr, qrSvgPath } from '../../src/features/receive/qr'

const BORDER = 4,
  SCALE = 6
async function rasterize(value: string) {
  const matrix = await createAddressQr(value)
  const width = (matrix.size + BORDER * 2) * SCALE
  const data = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let row = 0; row < matrix.size; row += 1)
    for (let column = 0; column < matrix.size; column += 1) {
      if (matrix.modules[row]?.[column] !== true) continue
      for (
        let y = (row + BORDER) * SCALE;
        y < (row + BORDER + 1) * SCALE;
        y += 1
      )
        for (
          let x = (column + BORDER) * SCALE;
          x < (column + BORDER + 1) * SCALE;
          x += 1
        )
          data.set([0, 0, 0, 255], (y * width + x) * 4)
    }
  return { data, width }
}

describe('receive QR generation', () => {
  it('decodes back to the exact raw address', async () => {
    const address = '01'.repeat(32)
    const { data, width } = await rasterize(address)
    expect(jsQR(data, width, width)?.data).toBe(address)
  })
  it('does not add a prefix, checksum, or case change', async () => {
    const address = 'ab12'.repeat(16)
    const { data, width } = await rasterize(address)
    expect(jsQR(data, width, width)?.data).toBe(address)
  })
  it('builds a non-empty SVG path with a quiet-zone border', async () => {
    const matrix = await createAddressQr('cd'.repeat(32)),
      path = qrSvgPath(matrix)
    expect(matrix.size).toBeGreaterThan(0)
    expect(matrix.modules).toHaveLength(matrix.size)
    expect(path.startsWith('M4 4')).toBe(true)
  })
  it('loads the qrcode generator lazily rather than eagerly', async () => {
    const source = await readFile(
      resolve(process.cwd(), 'src/features/receive/qr.ts'),
      'utf8',
    )
    // A static top-level import would re-enter the initial chunk.
    expect(source).not.toMatch(/^import\s+QRCode\s+from\s+'qrcode'/mu)
    expect(source).toContain("await import('qrcode')")
  })
})
