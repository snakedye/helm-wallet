export interface QrMatrix {
  size: number
  modules: boolean[][]
}

/**
 * Builds the QR matrix locally. The payload is always the exact raw address;
 * no prefix, checksum, or remote rendering is added.
 *
 * `qrcode` is imported lazily so the generator never lands in the initial
 * chunk; only opening Receive pays for it.
 */
export async function createAddressQr(value: string): Promise<QrMatrix> {
  const { default: QRCode } = await import('qrcode')
  const qr = QRCode.create(value, { errorCorrectionLevel: 'M' })
  const size = qr.modules.size
  const modules = Array.from({ length: size }, (_, row) =>
    Array.from(
      { length: size },
      (_, column) => qr.modules.get(row, column) === 1,
    ),
  )
  return { size, modules }
}

export function qrSvgPath(matrix: QrMatrix, border = 4): string {
  let path = ''
  for (let row = 0; row < matrix.size; row += 1) {
    for (let column = 0; column < matrix.size; column += 1) {
      if (matrix.modules[row]?.[column] === true)
        path += `M${column + border} ${row + border}h1v1h-1z`
    }
  }
  return path
}
